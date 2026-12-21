import test from 'node:test';
import assert from 'node:assert/strict';
import { gapFor, mergeGap, planGaps, unpackDaily } from '../docs/js/history-plan.mjs';
import { addDays, datesBetween } from '../docs/js/weather-data.mjs';
import { readFile } from 'node:fs/promises';
import { LOCAIS } from '../docs/js/locais.mjs';

const at = date => Date.parse(`${date}T12:00:00Z`);
const rows = (start, end, mean = 20) => datesBetween(start, end).map(date => ({ date, mean, precip: 1 }));
const record = (start, end, savedAt) => ({ rows: rows(start, end), savedAt: at(savedAt) });
const LATEST = '2026-12-16', NOW = at('2026-12-21');

test('ano fechado guardado depois da janela provisória nunca mais é pedido', () => {
  const old = record('2020-01-01', '2020-12-31', '2021-06-01');
  assert.equal(gapFor(old, 2020, LATEST, NOW), null);
  assert.equal(gapFor(old, 2020, '2040-12-16', at('2040-12-21')), null); // Sem prazo de validade.
});
test('ano corrente pede só da parte ainda provisória até o último dia publicado', () => {
  const current = record('2026-01-01', '2026-12-10', '2026-12-15');
  assert.deepEqual(gapFor(current, 2026, LATEST, NOW), { start: '2026-08-18', end: LATEST });
  assert.equal(gapFor(record('2026-01-01', LATEST, '2026-12-21'), 2026, LATEST, NOW), null); // Já em dia.
});
test('dia ainda não publicado pela fonte não gera consulta repetida em seguida', () => {
  const saved = record('2026-01-01', '2026-12-14', '2026-12-21');
  assert.equal(gapFor(saved, 2026, LATEST, NOW + 3600000), null);
  assert.deepEqual(gapFor(saved, 2026, LATEST, NOW + 7 * 3600000), { start: '2026-08-24', end: LATEST });
});
test('ano que terminou guardado como provisório é conferido uma única vez, quando fecha', () => {
  const saved = record('2026-01-01', '2026-12-31', '2027-01-10');
  assert.equal(gapFor(saved, 2026, '2027-02-01', at('2027-02-06')), null);
  const gap = gapFor(saved, 2026, '2027-05-10', at('2027-05-15'));
  assert.deepEqual(gap, { start: '2026-09-13', end: '2026-12-31' });
  const records = new Map([[2026, saved]]);
  mergeGap(records, gap, rows(gap.start, gap.end, 21), at('2027-05-15'));
  assert.equal(gapFor(records.get(2026), 2026, '2030-01-01', at('2030-01-06')), null);
  assert.equal(records.get(2026).rows.length, 365);
  assert.deepEqual([records.get(2026).rows[254].mean, records.get(2026).rows[255].mean], [20, 21]);
});
test('ano com buraco no meio é refeito, mas não a cada visita', () => {
  const holed = record('1999-01-01', '1999-12-31', '2026-12-20');
  holed.rows[40] = { date: holed.rows[40].date, mean: null, precip: null };
  assert.equal(gapFor(holed, 1999, LATEST, NOW), null);
  holed.savedAt = at('2026-10-01');
  assert.deepEqual(gapFor(holed, 1999, LATEST, NOW), { start: '1999-01-01', end: '1999-12-31' });
});
test('anos vizinhos viram uma consulta de até dez anos, e a cauda atravessa a virada do ano', () => {
  assert.deepEqual(planGaps(new Map(), 1995, 2026, LATEST, NOW), [{ start: '1995-01-01', end: '2004-12-31' },
    { start: '2005-01-01', end: '2014-12-31' }, { start: '2015-01-01', end: '2024-12-31' }, { start: '2025-01-01', end: LATEST }]);
  const records = new Map([[2025, record('2025-01-01', '2025-12-31', '2026-06-01')], [2026, record('2026-01-01', '2026-12-05', '2026-12-10')]]);
  assert.deepEqual(planGaps(records, 2025, 2027, '2027-01-08', at('2027-01-13')), [{ start: '2026-08-13', end: '2027-01-08' }]);
});
test('a série publicada volta às unidades do app, ano a ano, com falhas como nulo', () => {
  const file = { inicio: '2025-12-31', fim: '2026-01-02', gerado_em: '2026-12-19T14:00:00Z', precip: [14, 0, null], mean: [203, 199, 201],
    max: [279, 280, 281], min: [-12, 100, 101], sun: [800, 1234, 0] };
  const years = unpackDaily(file);
  assert.deepEqual([...years.keys()], [2025, 2026]);
  assert.deepEqual(years.get(2025).rows, [{ date: '2025-12-31', precip: 1.4, mean: 20.3, max: 27.9, min: -1.2, sun: 8 }]);
  assert.deepEqual(years.get(2026).rows.map(row => [row.date, row.precip, row.sun]), [['2026-01-01', 0, 12.34], ['2026-01-02', null, 0]]);
  assert.equal(years.get(2026).savedAt, Date.parse('2026-12-19T14:00:00Z'));
  assert.throws(() => unpackDaily({ ...file, sun: undefined }), /formato/);
  assert.equal(addDays('2026-01-02', 1), '2026-01-03');
});
test('os arquivos publicados de cada local são contínuos desde 1940 e deixam só a cauda para a fonte', async () => {
  for (const { slug, dados } of LOCAIS) {
    const [closed, open] = await Promise.all(['fechado', 'recente'].map(async name =>
      JSON.parse(await readFile(new URL(`../docs/${dados}/diario/${name}.json`, import.meta.url), 'utf8'))));
    assert.equal(closed.inicio, '1940-01-01', slug);
    assert.equal(addDays(closed.fim, 1), open.inicio, slug);
    for (const file of [closed, open]) assert.equal(file.mean.length, datesBetween(file.inicio, file.fim).length, slug);
    const records = new Map([...unpackDaily(closed), ...unpackDaily(open)]);
    const last = Number(open.fim.slice(0, 4));
    const plan = planGaps(records, 1940, last, addDays(open.fim, 1), Date.parse(open.gerado_em) + 86400000);
    assert.equal(plan.length, 1, slug);
    assert.ok(plan[0].start >= addDays(open.fim, -140), `${slug}: ${plan[0].start}`);
  }
});
