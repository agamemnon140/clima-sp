import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, datesBetween, todayIn } from '../docs/js/weather-data.mjs';
import { history } from '../docs/js/weather-api.mjs';

// Sem IndexedDB no Node: o app usa o cache em memória.
const local = latitude => ({ name: 'Teste', latitude, longitude: 10, timezone: 'America/Sao_Paulo' });
function daily(url) {
  const query = new URL(url).searchParams;
  const time = datesBetween(query.get('start_date'), query.get('end_date'));
  const fill = value => time.map(() => value);
  return { daily: { time, precipitation_sum: fill(1), temperature_2m_mean: fill(20), temperature_2m_max: fill(25), temperature_2m_min: fill(15), sunshine_duration: fill(3600) } };
}
const respond = (status, body) => ({ ok: status === 200, status, json: async () => body });

test('teto por minuto da fonte: espera um minuto e continua do bloco em que parou', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = [], messages = [];
  t.mock.method(globalThis, 'fetch', async url => {
    asked.push(new URL(url).searchParams.get('start_date'));
    return asked.length === 2 ? respond(429) : respond(200, daily(url));
  });
  const pending = history(local(1), '1980-01-01', '1999-12-31', undefined, { progress: text => {
    messages.push(text);
    if (text.includes('Continuo sozinho')) setImmediate(() => t.mock.timers.tick(61000));
  } });
  const { rows, failure } = await pending;
  assert.deepEqual(asked, ['1980-01-01', '1990-01-01', '1990-01-01']);
  assert.equal(failure, null); assert.equal(rows.length, 7305);
  assert.equal(messages.filter(text => text.includes('Continuo sozinho')).length, 1);
  asked.length = 0;
  assert.equal((await history(local(1), '1985-01-01', '1995-12-31')).rows.length, 4017);
  assert.deepEqual(asked, []); // Tudo guardado: nenhuma consulta.
});
test('falha no meio de um período longo guarda os blocos que vieram; falha só na cauda não esconde o histórico', async t => {
  const today = todayIn('America/Sao_Paulo'), year = Number(today.slice(0, 4));
  let broken = '1990-01-01'; const asked = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const start = new URL(url).searchParams.get('start_date'); asked.push(start);
    return start >= broken ? respond(503) : respond(200, daily(url));
  });
  await assert.rejects(history(local(2), '1980-01-01', '1999-12-31'), /HTTP 503/);
  broken = '9999'; asked.length = 0;
  await history(local(2), '1980-01-01', '1999-12-31');
  assert.deepEqual(asked, ['1990-01-01']);
  await history(local(2), `${year - 1}-01-01`, `${year - 1}-12-31`);
  broken = '1900'; const shown = [];
  const partial = await history(local(2), `${year - 1}-01-01`, today, undefined, { onLocal: rows => shown.push(rows.length) });
  if (addDays(today, -5) >= `${year}-01-01`) {
    assert.match(partial.failure.message, /HTTP 503/);
    assert.ok(partial.rows.length >= 365); assert.equal(shown.length, 1);
  }
});
