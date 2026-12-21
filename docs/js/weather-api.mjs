import { addDays, normalizeDaily, todayIn } from './weather-data.mjs';
import { mergeGap, planGaps, unpackDaily } from './history-plan.mjs';
import { LOCAIS, mesmoPonto } from './locais.mjs';

export { SAO_PAULO } from './locais.mjs';
const VARIABLES = 'temperature_2m_mean,temperature_2m_max,temperature_2m_min,precipitation_sum,sunshine_duration';
const memory = new Map();
let database;
function openCache() {
  if (!database) database = new Promise(resolve => {
    try {
      try { indexedDB.deleteDatabase('clima-history-v1'); } catch { /* cache antigo sem horas de sol */ }
      const request = indexedDB.open('clima-history-v2', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('years');
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return database;
}
// Lê ou grava vários anos numa transação só: "Todos" são 87 registros.
async function readYears(keys) {
  const found = new Map(keys.filter(key => memory.has(key)).map(key => [key, memory.get(key)]));
  const wanted = keys.filter(key => !found.has(key));
  const db = wanted.length ? await openCache() : null;
  if (!db) return found;
  return new Promise(resolve => {
    try {
      const transaction = db.transaction('years', 'readonly');
      for (const key of wanted) {
        const request = transaction.objectStore('years').get(key);
        request.onsuccess = () => { if (request.result) { found.set(key, request.result); memory.set(key, request.result); } };
      }
      transaction.oncomplete = transaction.onerror = transaction.onabort = () => resolve(found);
    } catch { resolve(found); }
  });
}
async function writeYears(entries) {
  for (const [key, value] of entries) memory.set(key, value);
  const db = await openCache();
  if (!db) return;
  await new Promise(resolve => {
    try {
      const transaction = db.transaction('years', 'readwrite');
      for (const [key, value] of entries) transaction.objectStore('years').put(value, key);
      transaction.oncomplete = transaction.onerror = transaction.onabort = () => resolve();
    } catch { resolve(); }
  });
}
export async function getJSON(url, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('A consulta demorou demais. Tente novamente.')), 45000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw Object.assign(new Error(response.status === 429 ? 'A fonte está recebendo muitas consultas. Aguarde um pouco e tente novamente.' : `Não foi possível consultar a fonte (HTTP ${response.status}).`), { status: response.status });
    return await response.json();
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
function params(location) {
  return new URLSearchParams({ latitude: location.latitude, longitude: location.longitude,
    timezone: location.timezone, daily: VARIABLES });
}
export async function resolveLocation(location, signal) {
  if (location.timezone !== 'auto') return location;
  // Metadados do arquivo histórico resolvem o fuso sem depender da previsão ao vivo.
  const query = params(location);
  query.set('models', 'era5');
  query.set('start_date', '2000-01-01');
  query.set('end_date', '2000-01-01');
  const result = await getJSON(`https://archive-api.open-meteo.com/v1/archive?${query}`, signal);
  if (!result.timezone || result.timezone === 'auto') throw new Error('Não foi possível identificar o fuso. Busque uma cidade pelo nome.');
  todayIn(result.timezone); // Valida antes de persistir.
  return { ...location, timezone: result.timezone };
}
export async function forecast(location, signal) {
  const query = params(location);
  query.set('forecast_days', '16');
  const result = await getJSON(`https://api.open-meteo.com/v1/forecast?${query}`, signal);
  return { rows: normalizeDaily(result.daily), timezone: result.timezone };
}
// Séries diárias prontas dos pontos modelados: um arquivo com os anos fechados e outro com os abertos.
const published = new Map();
function publishedSeries(location) {
  const point = LOCAIS.find(item => mesmoPonto(item.local, location));
  if (!point || point.local.timezone !== location.timezone) return null;
  if (!published.has(point.slug)) {
    const load = async () => new Map((await Promise.all(['fechado', 'recente'].map(name => getJSON(`${point.dados}/diario/${name}.json`))))
      .flatMap(file => [...unpackDaily(file)]));
    published.set(point.slug, load().catch(error => { published.delete(point.slug); throw error; }));
  }
  return published.get(point.slug);
}
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
// Consultas longas batem no teto por minuto da fonte: espera e continua, sem perder o que já veio.
const RATE_PAUSE = 61000;
async function archiveBlock(location, gap, signal, progress) {
  const query = params(location);
  query.set('models', 'era5');
  query.set('start_date', gap.start);
  query.set('end_date', gap.end);
  for (let attempt = 1; ; attempt++) {
    try {
      return normalizeDaily((await getJSON(`https://archive-api.open-meteo.com/v1/archive?${query}`, signal)).daily);
    } catch (error) {
      if (error.status !== 429 || attempt === 4) throw error;
      progress('A fonte limita consultas longas por minuto. Continuo sozinho em um minuto; o que já veio está guardado.');
      await pause(RATE_PAUSE, signal);
    }
  }
}
// Devolve { rows, failure }. O que está no aparelho (ou publicado com o site) nunca é pedido de novo:
// só os dias que faltam vão à rede. onLocal recebe as linhas já disponíveis enquanto eles não chegam,
// e failure traz o erro quando a busca dos dias novos falha mas há histórico para mostrar.
export async function history(location, start, end, signal, { progress = () => {}, onLocal = () => {} } = {}) {
  const latest = addDays(todayIn(location.timezone), -5);
  const cappedEnd = end < latest ? end : latest;
  if (start > cappedEnd) return { rows: [], failure: null };
  const first = Number(start.slice(0, 4));
  const last = Number(cappedEnd.slice(0, 4));
  const prefix = `era5v2:${location.latitude}:${location.longitude}:${location.timezone}:`;
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const saved = await readYears(years.map(year => prefix + year));
  if (signal?.aborted) throw signal.reason;
  const records = new Map(years.filter(year => saved.has(prefix + year)).map(year => [year, saved.get(prefix + year)]));
  if (records.size < years.length) {
    try {
      const series = await publishedSeries(location);
      if (series) {
        // Guarda a série inteira de uma vez: as próximas consultas, de qualquer período, já partem dela.
        const known = await readYears([...series.keys()].map(year => prefix + year));
        await writeYears([...series].filter(([year]) => !known.has(prefix + year)).map(([year, record]) => [prefix + year, record]));
        for (const year of years) if (!records.has(year) && series.has(year)) records.set(year, series.get(year));
      }
    } catch { /* Sem a série publicada, a consulta à fonte cobre o que falta. */ }
    if (signal?.aborted) throw signal.reason;
  }
  const rows = () => [...records.keys()].sort((a, b) => a - b).flatMap(year => records.get(year).rows)
    .filter(row => row.date >= start && row.date <= cappedEnd);
  // Só o ano corrente pode faltar: aí já há o que mostrar.
  const usable = () => records.size > 0 && years.slice(0, -1).every(year => records.has(year));
  const gaps = planGaps(records, first, last, latest);
  if (gaps.length && usable()) onLocal(rows());
  try {
    for (const gap of gaps) {
      const [from, to] = [gap.start.slice(0, 4), gap.end.slice(0, 4)];
      progress(`Consultando ${from}${to === from ? '' : `–${to}`}…`);
      const fresh = await archiveBlock(location, gap, signal, progress);
      const changed = mergeGap(records, gap, fresh);
      await writeYears(changed.map(year => [prefix + year, records.get(year)]));
    }
  } catch (error) {
    if (signal?.aborted || !usable()) throw error;
    return { rows: rows(), failure: error };
  }
  return { rows: rows(), failure: null };
}
export async function searchCities(name, signal) {
  const query = new URLSearchParams({ name, count: '6', language: 'pt', format: 'json' });
  const result = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?${query}`, signal);
  return (result.results || []).map(item => ({ name: item.name, region: item.admin1 || '',
    country: item.country || '', latitude: item.latitude, longitude: item.longitude, timezone: item.timezone || 'auto' }));
}
