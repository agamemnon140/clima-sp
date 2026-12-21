import test from 'node:test';
import assert from 'node:assert/strict';
import { analisar, ANO, classificar, faixaDoAcaso, mapaDecadas, mediaMovel, porMes, tendencia } from '../docs/js/mudanca.mjs';
import { datesBetween } from '../docs/js/weather-data.mjs';

const perto = (a, b, tolerancia = 1e-6) => assert.ok(Math.abs(a - b) <= tolerancia, `${a} ≠ ${b}`);
const linhas = (de, ate, valor) => datesBetween(de, ate).map(date => {
  const v = valor(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8)));
  return { date, mean: v, min: v - 5, max: v + 5, precip: 2, sun: 6 };
});

test('valores mensais: temperatura é média, chuva é soma, e mês incompleto fica de fora', () => {
  const rows = linhas('2024-01-01', '2026-02-27', (ano, mes) => ano - 2000 + mes);
  const m = porMes(rows);
  assert.deepEqual([...m.mean.get(1)], [[2024, 25], [2025, 26], [2026, 27]]);
  assert.deepEqual([...m.precip.get(2)], [[2024, 58], [2025, 56]]); // Fevereiro de 2026 ainda sem o dia 28.
  assert.deepEqual([...m.precip.get(ANO).entries()], [[2024, 732], [2025, 730]]);
  perto(m.max.get(1).get(2024), 30);
  rows[3].mean = null;
  assert.equal(porMes(rows).mean.get(1).has(2024), false);
  assert.equal(porMes(rows).mean.get(ANO).has(2024), false);
  assert.equal(porMes(rows).min.get(1).has(2024), true);
});
test('média móvel cobre os N anos até o ano do ponto e não atravessa buracos', () => {
  const serie = new Map([[2000, 1], [2001, 2], [2002, 3], [2004, 5], [2005, 6], [2006, 7]]);
  assert.deepEqual([...mediaMovel(serie, 3)], [[2002, 2], [2006, 6]]);
});
test('faixa do acaso alarga com a janela curta e exige referência suficiente', () => {
  const serie = new Map(Array.from({ length: 86 }, (_, i) => [1940 + i, i % 2 ? 11 : 9]));
  const cinco = faixaDoAcaso(serie, 5), trinta = faixaDoAcaso(serie, 30);
  perto(cinco.media, 10); perto(cinco.desvio, Math.sqrt(30 / 29));
  perto(cinco.folga, 1.96 * Math.sqrt(30 / 29) * Math.sqrt(1 / 5 + 1 / 30));
  assert.ok(cinco.folga > trinta.folga);
  assert.equal(faixaDoAcaso(new Map([[1961, 1], [1962, 2]]), 5), null);
});
test('tendência: reta perfeita, série sem tendência e valores conferidos com o scipy', () => {
  const reta = tendencia(new Map(Array.from({ length: 40 }, (_, i) => [1980 + i, 15 + 0.03 * i])));
  perto(reta.porDecada, 0.3); assert.ok(reta.p < 1e-6);
  // scipy.stats.theilslopes e Mann–Kendall com correção de empates e de continuidade
  const s = tendencia(new Map([3, 1, 4, 1, 5, 9, 2, 6, 5, 3, 5, 8, 9, 7, 9, 3, 2, 3, 8, 4, 6, 2, 6, 4].map((v, i) => [2000 + i, v])));
  perto(s.porDecada, 0.69047619, 1e-6); perto(s.p, 0.36757076, 1e-6);
  assert.equal(tendencia(new Map([[2000, 1], [2001, 2]])), null);
  const a = analisar(new Map(Array.from({ length: 86 }, (_, i) => [1940 + i, 15 + 0.02 * i])), 10);
  assert.equal(a.ultimo, 2025); perto(a.agora.media, 15 + 0.02 * 80.5);
  assert.equal(a.veredito.nivel, 'claro'); assert.equal(a.veredito.recente.de, 1979);
});
test('veredito: só é claro quando série inteira, 1979 em diante e últimos dez anos concordam', () => {
  const serie = valor => new Map(Array.from({ length: 86 }, (_, i) => [1940 + i, valor(1940 + i) + (i % 2 ? 0.3 : -0.3)]));
  assert.equal(classificar(serie(() => 20)).nivel, 'nenhum');
  assert.equal(classificar(serie(ano => 0.02 * ano)).nivel, 'claro');
  // Esquentou até 1979 e parou, com volta abaixo da referência no fim: tendência inteira sem confirmação.
  assert.equal(classificar(serie(ano => ano < 1979 ? 0.05 * (ano - 1979) : -0.005 * (ano - 1979))).nivel, 'indicio');
  // Esfriou até 1979 e esquentou depois: claro só no período recente.
  assert.equal(classificar(serie(ano => 0.03 * Math.abs(ano - 1979))).nivel, 'recente');
  assert.equal(classificar(new Map([[2000, 1], [2001, 2]])).curta, true);
});
test('mapa: diferença para 1961–1990 em °C, chuva em %, e década com menos de três anos em branco', () => {
  const m = porMes(linhas('1940-01-01', '2021-12-31', ano => ano >= 2000 ? 22 : 20));
  const temp = mapaDecadas(m, 'mean');
  assert.deepEqual(temp.decadas, [1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]);
  assert.equal(temp.linhas.length, 13);
  assert.deepEqual(temp.linhas[0].celulas.map(c => c && c.valor), [0, 0, 0, 0, 0, 0, 2, 2, null]);
  assert.equal(temp.extremo, 2);
  perto(mapaDecadas(m, 'precip').linhas[6].celulas[0].valor, 0);
});
