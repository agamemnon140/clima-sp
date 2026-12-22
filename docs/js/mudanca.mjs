// Mudança de longo prazo: cálculo puro (sem DOM) da média móvel de um mês ao longo dos anos.
export const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto',
  'setembro', 'outubro', 'novembro', 'dezembro'];
export const ANO = 13; // "Ano inteiro" ocupa a posição depois de dezembro.
export const JANELAS = [3, 5, 10, 20, 30]; // Atalhos; "Outra" aceita qualquer valor entre os limites.
export const JANELA_MIN = 2, JANELA_MAX = 50; // Acima disso sobram poucos pontos numa série desde 1940.
export const janelaValida = valor => Number.isInteger(valor) && valor >= JANELA_MIN && valor <= JANELA_MAX;
// Aqui mínima e máxima são a média das mínimas e das máximas de cada dia, não o extremo do mês:
// um único dia fora da curva não pode decidir se o clima mudou.
export const VARIAVEIS = {
  mean: { nome: 'temperatura média', unidade: '°C', casas: 1, escala: 'temp', mais: 'mais quente', menos: 'mais frio', como: 'média do mês' },
  min: { nome: 'média das mínimas', unidade: '°C', casas: 1, escala: 'temp', mais: 'com noites mais quentes', menos: 'com noites mais frias', como: 'média das mínimas de cada dia' },
  max: { nome: 'média das máximas', unidade: '°C', casas: 1, escala: 'temp', mais: 'com tardes mais quentes', menos: 'com tardes mais frias', como: 'média das máximas de cada dia' },
  precip: { nome: 'chuva', unidade: 'mm', casas: 0, escala: 'chuva', mais: 'mais chuvoso', menos: 'mais seco', como: 'soma do mês' },
  sun: { nome: 'horas de sol', unidade: 'h/dia', casas: 1, escala: 'sol', mais: 'com mais sol', menos: 'com menos sol', como: 'média por dia' },
};
// Referência das comparações de longo prazo (a que a OMM manteve para medir mudança do clima).
export const REFERENCIA = { de: 1961, ate: 1990 };

// Somar décimos em ponto flutuante deixa ruído na 14ª casa, que desfaria empates no teste de tendência.
const limpo = valor => Math.round(valor * 1e6) / 1e6;
const diasNoMes = (ano, mes) => new Date(Date.UTC(ano, mes, 0)).getUTCDate();

// Linhas diárias → { mean: Map(mes → Map(ano → valor)), … }, só com meses e anos completos.
export function porMes(rows) {
  const somas = new Map();
  for (const row of rows) {
    const chave = row.date.slice(0, 7);
    let mes = somas.get(chave);
    if (!mes) somas.set(chave, mes = { mean: [0, 0], min: [0, 0], max: [0, 0], precip: [0, 0], sun: [0, 0] });
    for (const campo in mes) if (Number.isFinite(row[campo])) { mes[campo][0] += row[campo]; mes[campo][1]++; }
  }
  const saida = Object.fromEntries(Object.keys(VARIAVEIS).map(campo =>
    [campo, new Map(Array.from({ length: 13 }, (_, i) => [i + 1, new Map()]))]));
  const anos = new Map();
  for (const [chave, mes] of [...somas].sort(([a], [b]) => a < b ? -1 : 1)) {
    const ano = Number(chave.slice(0, 4)), numero = Number(chave.slice(5, 7));
    for (const campo in mes) {
      const [soma, dias] = mes[campo];
      if (dias < diasNoMes(ano, numero)) continue;
      saida[campo].get(numero).set(ano, limpo(campo === 'precip' ? soma : soma / dias));
      const id = `${campo}:${ano}`;
      const total = anos.get(id) || { soma: 0, dias: 0, meses: 0 };
      anos.set(id, { soma: total.soma + soma, dias: total.dias + dias, meses: total.meses + 1 });
    }
  }
  for (const [id, total] of anos) {
    const [campo, ano] = id.split(':');
    if (total.meses === 12) saida[campo].get(ANO).set(Number(ano), limpo(campo === 'precip' ? total.soma : total.soma / total.dias));
  }
  return saida;
}
const media = valores => valores.reduce((a, b) => a + b, 0) / valores.length;
function desvio(valores) {
  const m = media(valores);
  return Math.sqrt(valores.reduce((a, v) => a + (v - m) ** 2, 0) / (valores.length - 1));
}
export function mediaDe(serie, de, ate) {
  const valores = [];
  for (let ano = de; ano <= ate; ano++) if (serie.has(ano)) valores.push(serie.get(ano));
  return valores.length ? { media: media(valores), n: valores.length, desvio: valores.length > 1 ? desvio(valores) : null } : null;
}
// Média dos últimos N anos até cada ano; só existe com os N anos presentes.
export function mediaMovel(serie, janela) {
  const saida = new Map();
  for (const ano of serie.keys()) {
    const trecho = mediaDe(serie, ano - janela + 1, ano);
    if (trecho.n === janela) saida.set(ano, trecho.media);
  }
  return saida;
}
// Até onde a média de N anos oscilaria só por acaso (95%), se o clima ainda fosse o da referência.
// Leva em conta que a própria referência é uma média de poucos anos.
export function faixaDoAcaso(serie, janela, referencia = REFERENCIA) {
  const base = mediaDe(serie, referencia.de, referencia.ate);
  if (!base || base.n < 20) return null;
  const folga = 1.96 * base.desvio * Math.sqrt(1 / janela + 1 / base.n);
  return { media: base.media, desvio: base.desvio, folga, de: base.media - folga, ate: base.media + folga };
}
function normalAcumulada(z) { // Abramowitz & Stegun 7.1.26, erro < 1,5e-7
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}
// Tendência robusta: inclinação de Theil–Sen e teste de Mann–Kendall sobre os valores de cada ano
// (não sobre a média móvel, que repete os mesmos anos e exageraria a certeza).
export function tendencia(serie, desde = -Infinity) {
  const pontos = [...serie].filter(([ano]) => ano >= desde);
  const n = pontos.length;
  if (n < 20) return null;
  const inclinacoes = [];
  const empates = new Map();
  let s = 0;
  for (let i = 0; i < n; i++) {
    empates.set(pontos[i][1], (empates.get(pontos[i][1]) || 0) + 1);
    for (let j = i + 1; j < n; j++) {
      s += Math.sign(pontos[j][1] - pontos[i][1]);
      inclinacoes.push((pontos[j][1] - pontos[i][1]) / (pontos[j][0] - pontos[i][0]));
    }
  }
  inclinacoes.sort((a, b) => a - b);
  const meio = inclinacoes.length >> 1;
  const mediana = inclinacoes.length % 2 ? inclinacoes[meio] : (inclinacoes[meio - 1] + inclinacoes[meio]) / 2;
  let variancia = n * (n - 1) * (2 * n + 5);
  for (const t of empates.values()) variancia -= t * (t - 1) * (2 * t + 5);
  const z = s === 0 ? 0 : (s - Math.sign(s)) / Math.sqrt(variancia / 18);
  return { porDecada: mediana * 10, p: 2 * (1 - normalAcumulada(Math.abs(z))), n, de: pontos[0][0], ate: pontos.at(-1)[0] };
}
// O veredito cruza três leituras, para uma delas sozinha não decidir: a tendência da série inteira,
// a de 1979 em diante (dados com satélite, mais confiáveis) e os últimos dez anos contra a referência.
// claro: a série inteira tem p < 1%, a direção desde 1979 é a mesma e a média dos últimos dez anos já
// saiu da faixa do acaso. recente: só de 1979 para cá é claro. indicio: há sinal (p < 5%), mas as
// leituras não fecham. Não depende da janela escolhida.
export function classificar(serie) {
  const inteira = tendencia(serie);
  const recente = tendencia(serie, 1979);
  const base = mediaDe(serie, REFERENCIA.de, REFERENCIA.ate);
  if (!inteira || !recente || !base || base.n < 20) return { nivel: 'nenhum', inteira, recente, diferenca: null, curta: true };
  const ultimo = [...serie.keys()].at(-1);
  const diferenca = mediaDe(serie, ultimo - 9, ultimo).media - base.media;
  const [a, b, c] = [inteira.porDecada, recente.porDecada, diferenca].map(Math.sign);
  const fora = Math.abs(diferenca) > faixaDoAcaso(serie, 10).folga;
  const nivel = inteira.p < 0.01 && a === b && b === c && fora ? 'claro'
    : recente.p < 0.01 && b === c ? 'recente'
      : inteira.p < 0.05 || recente.p < 0.05 ? 'indicio' : 'nenhum';
  return { nivel, inteira, recente, diferenca, fora, curta: false };
}
// Tudo o que a aba precisa para um mês e uma variável.
export function analisar(serie, janela) {
  const anos = [...serie.keys()];
  if (!anos.length) return null;
  const ultimo = anos.at(-1);
  const movel = mediaMovel(serie, janela);
  return { anos, ultimo, movel, faixa: faixaDoAcaso(serie, janela), agora: mediaDe(serie, ultimo - janela + 1, ultimo),
    veredito: classificar(serie) };
}
// Mês × década: diferença para a referência. Chuva em %, porque 20 mm são muito em julho e pouco em janeiro.
export function mapaDecadas(meses, campo) {
  const linhas = [];
  const primeiros = [], ultimos = [];
  for (const serie of meses[campo].values()) if (serie.size) { const anos = [...serie.keys()]; primeiros.push(anos[0]); ultimos.push(anos.at(-1)); }
  if (!primeiros.length) return { decadas: [], linhas, extremo: 0 };
  const decadas = [];
  for (let d = Math.floor(Math.min(...primeiros) / 10) * 10; d <= Math.max(...ultimos); d += 10) decadas.push(d);
  let extremo = 0;
  for (const [mes, serie] of meses[campo]) {
    const base = mediaDe(serie, REFERENCIA.de, REFERENCIA.ate);
    const celulas = decadas.map(decada => {
      const trecho = mediaDe(serie, decada, decada + 9);
      if (!trecho || trecho.n < 3 || !base) return null; // Uma década de um ou dois anos não diz nada.
      const diferenca = trecho.media - base.media;
      const valor = campo === 'precip' ? 100 * diferenca / base.media : diferenca;
      extremo = Math.max(extremo, Math.abs(valor));
      return { decada, valor, media: trecho.media, n: trecho.n };
    });
    linhas.push({ mes, celulas, base: base?.media ?? null, sinal: classificar(serie).nivel });
  }
  return { decadas, linhas, extremo };
}
