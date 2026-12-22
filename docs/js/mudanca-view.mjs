// Aba Mudança: a média móvel de um mês ao longo dos anos, com a faixa do acaso e o mapa mês × década.
import { addDays, todayIn } from './weather-data.mjs';
import { history, resolveLocation } from './weather-api.mjs';
import { cellStyle, gradientCSS } from './matrix.mjs';
import { ANO, analisar, JANELA_MAX, JANELA_MIN, JANELAS, janelaValida, mapaDecadas, MESES, porMes, REFERENCIA, VARIAVEIS } from './mudanca.mjs';

const $ = id => document.getElementById(id);
const CHAVE = 'clima-mudanca';
const COR = '#b34528', COR_CHUVA = '#1c5d99', COR_SOL = '#995400';
const corDe = campo => campo === 'precip' ? COR_CHUVA : campo === 'sun' ? COR_SOL : COR;
const periodo = (de, ate) => `${de}–\u2060${ate}`; // Sem quebra de linha no meio do intervalo.
const REF = periodo(REFERENCIA.de, REFERENCIA.ate);
const numero = (valor, casas) => valor.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
const comUnidade = (valor, campo, extra = 0) => `${numero(valor, VARIAVEIS[campo].casas + extra)} ${VARIAVEIS[campo].unidade}`;
// −0,0 e +0,0 viram 0,0: arredondar não pode inventar direção.
function comSinal(valor, casas) {
  const texto = numero(Math.abs(valor), casas);
  return Number(Math.abs(valor).toFixed(casas)) === 0 ? texto : `${valor > 0 ? '+' : '−'}${texto}`;
}
const nomeDoMes = mes => mes === ANO ? 'O ano' : MESES[mes - 1][0].toUpperCase() + MESES[mes - 1].slice(1);
const emMes = mes => mes === ANO ? 'no ano' : `em ${MESES[mes - 1]}`;

// location() devolve a cidade em uso; read e save são o armazenamento de preferências do app.
export function criarMudanca({ location, label, read, save }) {
  const salvo = read(CHAVE, {});
  const hoje = todayIn(location().timezone);
  // Sem escolha salva, abre no último mês que já terminou.
  const mesPadrao = Number(addDays(`${hoje.slice(0, 7)}-01`, -1).slice(5, 7));
  const estado = {
    mes: Number.isInteger(salvo.mes) && salvo.mes >= 1 && salvo.mes <= ANO ? salvo.mes : mesPadrao,
    campo: VARIAVEIS[salvo.campo] ? salvo.campo : 'mean',
    janela: janelaValida(salvo.janela) ? salvo.janela : 10,
    outra: salvo.outra === true, // Campo de janela livre aberto.
  };
  if (!JANELAS.includes(estado.janela)) estado.outra = true;
  let meses = null;
  let grafico = null;
  let controle = null;
  let carregada = false;

  $('change-month').replaceChildren(...[...MESES, 'ano inteiro'].map((nome, i) =>
    new Option(nome[0].toUpperCase() + nome.slice(1), String(i + 1))));

  function mudar(parcial) {
    Object.assign(estado, parcial);
    save(CHAVE, estado);
    sincronizar();
    if (meses) desenhar();
  }
  function sincronizar() {
    $('change-month').value = String(estado.mes);
    document.querySelectorAll('[data-change-metric]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.changeMetric === estado.campo)));
    document.querySelectorAll('[data-change-window]').forEach(b => b.setAttribute('aria-pressed', String(!estado.outra && Number(b.dataset.changeWindow) === estado.janela)));
    $('change-window-other').setAttribute('aria-pressed', String(estado.outra));
    $('change-window-other').setAttribute('aria-expanded', String(estado.outra));
    $('change-window-custom').hidden = !estado.outra;
    // Não reescreve o campo enquanto o valor digitado já é o que está em uso.
    if ($('change-window-years').valueAsNumber !== estado.janela) $('change-window-years').value = String(estado.janela);
    $('change-window-minus').disabled = estado.janela <= JANELA_MIN;
    $('change-window-plus').disabled = estado.janela >= JANELA_MAX;
  }
  // Ao sair do campo: arredonda, traz para dentro dos limites e, se estiver vazio, volta ao valor em uso.
  function confirmarJanela() {
    const valor = $('change-window-years').valueAsNumber;
    const janela = Number.isFinite(valor) ? Math.min(JANELA_MAX, Math.max(JANELA_MIN, Math.round(valor))) : estado.janela;
    if (janela !== estado.janela) mudar({ janela });
    $('change-window-years').value = String(janela);
  }
  $('change-form').addEventListener('submit', event => event.preventDefault());
  $('change-month').addEventListener('change', event => mudar({ mes: Number(event.target.value) }));
  $('change-prev').addEventListener('click', () => mudar({ mes: estado.mes === 1 ? ANO : estado.mes - 1 }));
  $('change-next').addEventListener('click', () => mudar({ mes: estado.mes === ANO ? 1 : estado.mes + 1 }));
  document.querySelectorAll('[data-change-metric]').forEach(b => b.addEventListener('click', () => mudar({ campo: b.dataset.changeMetric })));
  document.querySelectorAll('[data-change-window]').forEach(b => b.addEventListener('click', () => mudar({ janela: Number(b.dataset.changeWindow), outra: false })));
  $('change-window-other').addEventListener('click', () => mudar({ outra: true }));
  $('change-window-minus').addEventListener('click', () => mudar({ janela: Math.max(JANELA_MIN, estado.janela - 1) }));
  $('change-window-plus').addEventListener('click', () => mudar({ janela: Math.min(JANELA_MAX, estado.janela + 1) }));
  $('change-window-years').min = String(JANELA_MIN); $('change-window-years').max = String(JANELA_MAX);
  // O gráfico acompanha a digitação; um valor ainda incompleto (o "1" de "15") só espera.
  $('change-window-years').addEventListener('input', event => {
    const janela = event.target.valueAsNumber;
    if (janelaValida(janela) && janela !== estado.janela) mudar({ janela });
  });
  $('change-window-years').addEventListener('change', confirmarJanela);
  $('change-window-years').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); confirmarJanela(); } });
  $('change-retry').addEventListener('click', () => carregar());

  async function carregar() {
    controle?.abort();
    const meu = controle = new AbortController();
    let onde = location();
    carregada = true;
    meses = null;
    $('change-content').hidden = true; $('change-retry').hidden = true;
    $('change-status').textContent = 'Carregando a série desde 1940…';
    const mostrar = rows => { meses = porMes(rows); $('change-content').hidden = false; desenhar(); };
    try {
      if (onde.timezone === 'auto') onde = await resolveLocation(onde, meu.signal);
      const { rows, failure } = await history(onde, '1940-01-01', todayIn(onde.timezone), meu.signal, {
        progress: texto => { if (!meu.signal.aborted && !meses) $('change-status').textContent = `${texto} A série desde 1940 só é baixada uma vez por cidade.`; },
        onLocal: guardadas => {
          if (meu.signal.aborted) return;
          mostrar(guardadas);
          $('change-status').textContent = `ERA5 · ${label(onde)} · Buscando só os dias novos…`;
        },
      });
      if (meu.signal.aborted) return;
      if (!rows.length) throw new Error('A fonte não retornou a série deste local.');
      mostrar(rows);
      $('change-retry').hidden = !failure;
      $('change-status').textContent = `ERA5 · ${label(onde)}${failure ? ' · Não consegui buscar os dias mais novos agora; o que está na tela é o que já estava guardado.' : ''}`;
    } catch (error) {
      if (meu.signal.aborted) return;
      carregada = false;
      $('change-status').textContent = error.message;
      $('change-retry').hidden = false;
    }
  }

  function veredito(a) {
    const { mes, campo } = estado;
    const v = VARIAVEIS[campo];
    const caixa = $('change-verdict');
    const titulo = document.createElement('strong');
    const texto = document.createElement('span');
    const { nivel, inteira, recente, diferenca, fora, curta } = a.veredito;
    caixa.dataset.sinal = nivel;
    if (curta) {
      titulo.textContent = 'Ainda não há anos suficientes para dizer.';
      caixa.replaceChildren(titulo);
      return;
    }
    const nome = nomeDoMes(mes);
    const casas = v.casas + 1;
    const rumo = valor => valor > 0 ? v.mais : v.menos;
    const ritmo = t => `${comSinal(t.porDecada, casas)} ${v.unidade} por década`;
    const ritmos = `Ritmo: ${ritmo(inteira)} desde ${inteira.de} e ${ritmo(recente)} desde 1979.`;
    if (nivel === 'claro') {
      titulo.textContent = `${nome} ficou ${rumo(diferenca)}: é mudança, não acaso.`;
      texto.textContent = `${ritmos} Sem mudança no clima, uma sequência assim apareceria menos de 1 vez em 100.${recente.p >= 0.05
        ? ' Boa parte da mudança vem de antes de 1979: de lá para cá, o ritmo sozinho ainda se confunde com o acaso.' : ''}`;
    } else if (nivel === 'recente') {
      titulo.textContent = `${nome} ficou ${rumo(diferenca)} de 1979 para cá.`;
      texto.textContent = `${ritmos} O movimento recente é claro; a série inteira, desde 1940, não o confirma com a mesma firmeza.`;
    } else if (nivel === 'indicio') {
      const forte = inteira.p <= recente.p ? inteira : recente;
      titulo.textContent = `Há indício de ${mes === ANO ? 'ano' : MESES[mes - 1]} ${rumo(forte.porDecada)}, mas ainda não é prova.`;
      texto.textContent = `${ritmos} ${inteira.p < 0.01 && !fora
        ? 'A tendência desde 1940 é forte, mas a média dos últimos dez anos ainda cabe na oscilação de ' + REF + '.'
        : forte === inteira ? 'Aparece na série desde 1940, mas não se confirma desde 1979 ou nos últimos dez anos.'
        : 'Aparece só de 1979 para cá e ainda pode ser acaso.'}`;
    } else {
      titulo.textContent = `Não dá para dizer que ${mes === ANO ? 'o ano' : MESES[mes - 1]} mudou.`;
      texto.textContent = `${ritmos} O sobe e desce de um ano para o outro explica sozinho uma sequência como esta.`;
    }
    if (campo === 'precip') texto.textContent += ' Cautela: chuva é o ponto fraco do ERA5.';
    caixa.replaceChildren(titulo, texto);
  }
  function cartoes(a) {
    const { campo, janela } = estado;
    const v = VARIAVEIS[campo];
    const dados = a.faixa ? [
      ['Antes', comUnidade(a.faixa.media, campo), REF],
      ['Agora', comUnidade(a.agora.media, campo), periodo(a.ultimo - janela + 1, a.ultimo)],
      ['Diferença', `${comSinal(a.agora.media - a.faixa.media, v.casas)} ${v.unidade}`,
        campo === 'precip' ? `${comSinal(100 * (a.agora.media / a.faixa.media - 1), 0)}%`
          : Math.abs(a.agora.media - a.faixa.media) > a.faixa.folga ? 'fora da faixa cinza' : 'dentro da faixa cinza'],
    ] : [];
    $('change-cards').replaceChildren(...dados.map(([titulo, valor, nota]) => {
      const card = document.createElement('div'); card.className = 'metric';
      const span = document.createElement('span'); span.textContent = titulo;
      const strong = document.createElement('strong'); strong.textContent = valor;
      const small = document.createElement('small'); small.textContent = nota;
      card.append(span, strong, small); return card;
    }));
  }
  function selecionar(a, serie, ano) {
    const { campo, janela } = estado;
    const movel = a.movel.get(ano);
    $('change-selection').textContent = `${ano} · ${comUnidade(serie.get(ano), campo)}${movel === undefined ? ''
      : ` · média de ${ano - janela + 1} a ${ano}: ${comUnidade(movel, campo, 1)} (${comSinal(movel - (a.faixa?.media ?? movel), VARIAVEIS[campo].casas + 1)} sobre ${REF})`}`;
  }
  function tracar(a, serie) {
    const { mes, campo, janela } = estado;
    const v = VARIAVEIS[campo];
    const cor = corDe(campo);
    $('change-chart-title').textContent = `${v.nome[0].toUpperCase()}${v.nome.slice(1)} ${emMes(mes)} (${v.unidade}), ${periodo(1940, a.ultimo)}`;
    document.querySelectorAll('[data-change-key]').forEach(marca => { marca.style.setProperty('--cor', cor); });
    $('change-key-line').textContent = `média de ${janela} anos`;
    const inicio = a.ultimo - janela + 1;
    $('change-window-hint').textContent = `De ${JANELA_MIN} a ${JANELA_MAX} anos.${inicio <= REFERENCIA.ate
      ? ` Com ${janela}, “Agora” começa em ${inicio} e repete anos de ${REF}: a diferença fica menor do que é.` : ''}`;
    $('change-key-band').hidden = !a.faixa;
    grafico?.destroy(); grafico = null;
    selecionar(a, serie, a.ultimo);
    if (!globalThis.Chart) return;
    const anos = Array.from({ length: a.ultimo - a.anos[0] + 1 }, (_, i) => a.anos[0] + i);
    const constante = valor => anos.map(() => valor);
    const conjuntos = [
      { label: 'movel', data: anos.map(ano => a.movel.get(ano) ?? null), borderColor: cor, borderWidth: 3, pointRadius: 0, pointHoverRadius: 5, tension: 0 },
      { label: 'ano', data: anos.map(ano => serie.get(ano) ?? null), showLine: false, pointRadius: 2.5, pointHoverRadius: 5, pointBackgroundColor: '#8a9aa8', pointBorderWidth: 0 },
    ];
    if (a.faixa) conjuntos.push(
      { label: 'referencia', data: constante(a.faixa.media), borderColor: '#4c5e6e', borderWidth: 1.5, borderDash: [5, 4], pointRadius: 0, pointHoverRadius: 0 },
      { label: 'faixa-ate', data: constante(a.faixa.ate), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0 },
      { label: 'faixa-de', data: constante(a.faixa.de), borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: '-1', backgroundColor: 'rgba(90,101,114,.18)' });
    grafico = new Chart($('change-chart'), {
      type: 'line', data: { labels: anos, datasets: conjuntos },
      options: { responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false, axis: 'x' },
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, font: { size: 12 },
          callback: (_valor, i) => anos[i] % 20 === 0 ? String(anos[i]) : null } },
        y: { grid: { color: '#e6ecf1' }, ticks: { maxTicksLimit: 6, font: { size: 12 }, callback: valor => numero(valor, Number.isInteger(valor) ? 0 : 1) } } },
        onHover: (_evento, itens) => { const ano = itens.length ? anos[itens[0].index] : null; if (serie.has(ano)) selecionar(a, serie, ano); },
      },
    });
    $('change-chart').setAttribute('aria-label', `${$('change-chart-title').textContent}. ${$('change-verdict').textContent}`);
  }
  function mapa() {
    const { campo, mes: escolhido } = estado;
    const v = VARIAVEIS[campo];
    const chuva = campo === 'precip';
    const { decadas, linhas, extremo } = mapaDecadas(meses, campo);
    const casas = chuva ? 0 : 1, unidade = chuva ? '%' : v.unidade;
    $('change-map-caption').textContent = `${v.nome[0].toUpperCase()}${v.nome.slice(1)}: diferença de cada década para ${REF}, em ${unidade}`;
    const tabela = $('change-map'); tabela.replaceChildren();
    const cabeca = tabela.createTHead().insertRow();
    const canto = document.createElement('th'); canto.scope = 'col'; canto.textContent = 'Mês'; cabeca.append(canto);
    for (const decada of decadas) {
      const th = document.createElement('th'); th.scope = 'col'; th.textContent = String(decada);
      th.setAttribute('aria-label', `Década de ${decada}`); cabeca.append(th);
    }
    const corpo = tabela.createTBody();
    for (const linha of linhas) {
      const tr = corpo.insertRow();
      if (linha.mes === ANO) tr.className = 'year-row';
      if (linha.mes === escolhido) tr.dataset.escolhido = '';
      const nome = linha.mes === ANO ? 'ano' : MESES[linha.mes - 1].slice(0, 3);
      const th = document.createElement('th'); th.scope = 'row';
      const botao = document.createElement('button'); botao.type = 'button'; botao.className = 'row-open';
      botao.setAttribute('aria-pressed', String(linha.mes === escolhido));
      const marca = document.createElement('i'); marca.className = `signal signal-${linha.sinal}`;
      botao.append(nome, marca);
      botao.setAttribute('aria-label', `Ver ${linha.mes === ANO ? 'o ano inteiro' : MESES[linha.mes - 1]} no gráfico. ${{ claro: 'Mudança clara', recente: 'Mudança clara desde 1979', indicio: 'Indício', nenhum: 'Sem mudança detectável' }[linha.sinal]}`);
      botao.addEventListener('click', () => { mudar({ mes: linha.mes }); $('change-verdict').scrollIntoView({ block: 'start' }); });
      th.append(botao); tr.append(th);
      for (const celula of linha.celulas) {
        const td = tr.insertCell();
        if (!celula) { td.className = 'blank'; continue; }
        const estilo = cellStyle(celula.valor, -extremo || -1, extremo || 1, v.escala);
        td.className = 'heat'; td.style.background = estilo.background; td.style.color = estilo.color;
        td.textContent = comSinal(celula.valor, casas);
        td.title = `${nomeDoMes(linha.mes)}, década de ${celula.decada}${celula.n < 10 ? ` (${celula.n} anos)` : ''} · ${comUnidade(celula.media, campo)} · ${comSinal(celula.valor, casas)}${chuva ? '' : ' '}${unidade} sobre ${REF}`;
      }
    }
    $('change-map-scale').style.background = gradientCSS(v.escala);
    $('change-map-min').textContent = `−${numero(extremo, casas)}${chuva ? '' : ' '}${unidade}`;
    $('change-map-max').textContent = `+${numero(extremo, casas)}${chuva ? '' : ' '}${unidade}`;
  }
  function desenhar() {
    const serie = meses[estado.campo].get(estado.mes);
    const a = analisar(serie, estado.janela);
    if (!a) { $('change-content').hidden = true; $('change-status').textContent = 'Não há meses completos nesta série.'; return; }
    veredito(a); cartoes(a); tracar(a, serie); mapa();
  }
  sincronizar();
  return {
    open() { if (!carregada) carregar(); },
    // Outra cidade: nada da anterior fica na tela.
    reset(aberta) {
      controle?.abort(); carregada = false; meses = null;
      $('change-content').hidden = true;
      if (aberta) carregar();
    },
  };
}
