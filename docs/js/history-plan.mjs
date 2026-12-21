// O que ainda falta buscar do histórico: cálculo puro (sem rede nem DOM).
// Um registro por ano civil: { rows, savedAt }. Regra: dia que já é definitivo nunca é pedido de novo.
import { addDays } from './weather-data.mjs';

// O ERA5 sai em versão preliminar e é substituído pela definitiva em dois a três meses.
export const DIAS_PROVISORIOS = 120;
const TENTAR_DE_NOVO = 6 * 3600000; // Dia ainda não publicado: não insistir antes disso.
const REFAZER_FALHO = 30 * 86400000; // Ano com buracos no meio: vale outra tentativa de vez em quando.
const MAX_ANOS_POR_CONSULTA = 10;
const dayOf = time => new Date(time).toISOString().slice(0, 10);
const hasData = row => Number.isFinite(row.mean) || Number.isFinite(row.precip);

// Intervalo a buscar para um ano, ou null se o que está guardado basta.
export function gapFor(record, year, latest, now = Date.now()) {
  const start = `${year}-01-01`;
  const end = `${year}-12-31` < latest ? `${year}-12-31` : latest;
  if (start > end) return null;
  if (!record) return { start, end };
  const filled = record.rows.filter(hasData);
  const known = filled.at(-1)?.date;
  if (!known) return now - record.savedAt < TENTAR_DE_NOVO ? null : { start, end };
  const daysToKnown = Math.round((Date.parse(known) - Date.parse(start)) / 86400000) + 1;
  if (filled.length < daysToKnown) return now - record.savedAt < REFAZER_FALHO ? null : { start, end };
  // Dias que já eram definitivos quando foram guardados.
  const settledWhenSaved = addDays(dayOf(record.savedAt), -DIAS_PROVISORIOS);
  const settled = known < settledWhenSaved ? known : settledWhenSaved;
  if (settled >= end) return null;
  const from = settled < start ? start : addDays(settled, 1);
  if (known < end) return now - record.savedAt < TENTAR_DE_NOVO ? null : { start: from, end };
  // Tudo publicado, mas parte foi guardada ainda preliminar: uma única conferência quando fechar.
  return addDays(dayOf(now), -DIAS_PROVISORIOS) >= end ? { start: from, end } : null;
}
// Junta os intervalos vizinhos em consultas de até dez anos.
export function planGaps(records, first, last, latest, now = Date.now()) {
  const plan = [];
  for (let year = first; year <= last; year++) {
    const gap = gapFor(records.get(year), year, latest, now);
    if (!gap) continue;
    const previous = plan.at(-1);
    if (previous && addDays(previous.end, 1) === gap.start && year - Number(previous.start.slice(0, 4)) < MAX_ANOS_POR_CONSULTA) previous.end = gap.end;
    else plan.push({ ...gap });
  }
  return plan;
}
// Coloca as linhas buscadas nos registros dos anos, preservando os dias fora do intervalo.
export function mergeGap(records, gap, rows, now = Date.now()) {
  const changed = [];
  for (let year = Number(gap.start.slice(0, 4)); year <= Number(gap.end.slice(0, 4)); year++) {
    const kept = (records.get(year)?.rows || []).filter(row => row.date < gap.start || row.date > gap.end);
    const fresh = rows.filter(row => Number(row.date.slice(0, 4)) === year);
    records.set(year, { rows: [...kept, ...fresh].sort((a, b) => a.date < b.date ? -1 : 1), savedAt: now });
    changed.push(year);
  }
  return changed;
}
// Série publicada com o site (src/fetch_diario.py): inteiros por coluna → linhas por ano.
const ESCALA = { precip: 10, mean: 10, max: 10, min: 10, sun: 100 };
export function unpackDaily(file) {
  const columns = Object.entries(ESCALA).map(([field, divisor]) => {
    if (!Array.isArray(file?.[field])) throw new Error('Série publicada em formato inesperado.');
    return [field, divisor, file[field]];
  });
  const savedAt = Date.parse(file.gerado_em);
  if (!Number.isFinite(savedAt)) throw new Error('Série publicada sem data de geração.');
  const byYear = new Map();
  const length = columns[0][2].length;
  for (let i = 0, date = file.inicio; i < length; i++, date = addDays(date, 1)) {
    const year = Number(date.slice(0, 4));
    if (!byYear.has(year)) byYear.set(year, { rows: [], savedAt });
    const row = { date };
    for (const [field, divisor, values] of columns) row[field] = Number.isFinite(values[i]) ? values[i] / divisor : null;
    byYear.get(year).rows.push(row);
  }
  return byYear;
}
