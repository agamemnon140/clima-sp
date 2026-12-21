"""Série diária ERA5 de cada local, publicada pronta em docs/data/[local/]diario/.

O dashboard lia essa série inteira do Open-Meteo, em cada aparelho, e a refazia quando o cache
vencia. Agora ela é baixada uma vez aqui e o aparelho só pergunta ao Open-Meteo pelos dias que
ainda não estão publicados. São dois arquivos por local:

- fechado.json: de 1940 até o último ano que não muda mais. Só é regravado na virada do ano;
- recente.json: do primeiro ano ainda aberto até o último dia disponível, regravado a cada execução.

A fonte é a mesma da aba Histórico (models=era5), não a da série-alvo do modelo sazonal
(src/fetch_target.py), que usa a seleção automática: ela troca de modelo no meio do caminho, o que
é aceitável para prever anomalias, mas criaria degraus falsos numa série de 86 anos.

O download é retomável: cada bloco é gravado na hora e a execução seguinte continua de onde parou.
"""
import json
import sys
import time
from datetime import date, datetime, timedelta, timezone

import pandas as pd
import requests

from . import config

CHUNK_YEARS = 10
PAUSA_ENTRE_CHUNKS = 65.0  # teto por minuto do Open-Meteo, ver src/fetch_target.py
TIMEOUT = 90
TENTATIVAS = 4
ESPERA_BASE = 30

# O ERA5 sai com ~5 dias de atraso, em versão preliminar (ERA5T); a definitiva vem em 2-3 meses.
# A janela ainda provisória é rebaixada a cada execução, e o ano só fecha depois dela.
ATRASO_DIAS = 5
DIAS_PROVISORIOS = 120

# Valores inteiros nas casas em que a fonte publica: menos da metade do tamanho de um JSON com
# decimais. (campo no arquivo, variável do Open-Meteo, unidades por inteiro)
CAMPOS = [
    ("precip", "precipitation_sum", 10),       # décimos de mm
    ("mean", "temperature_2m_mean", 10),       # décimos de °C
    ("max", "temperature_2m_max", 10),
    ("min", "temperature_2m_min", 10),
    ("sun", "sunshine_duration", 1 / 36),      # segundos → centésimos de hora
]
NOMES = [c[0] for c in CAMPOS]


def _pasta(local: config.Local):
    return local.docs_data_dir / "diario"


def ultimo_ano_fechado(hoje: date) -> int:
    """Último ano cujo 31/12 já saiu da janela provisória."""
    return (hoje - timedelta(days=DIAS_PROVISORIOS)).year - 1


def baixar(local: config.Local, inicio: date, fim: date) -> pd.DataFrame:
    params = {
        "latitude": local.latitude,
        "longitude": local.longitude,
        "timezone": local.timezone,
        "daily": ",".join(c[1] for c in CAMPOS),
        "models": "era5",
        "start_date": inicio.isoformat(),
        "end_date": fim.isoformat(),
    }
    for tentativa in range(1, TENTATIVAS + 1):
        try:
            resp = requests.get(config.OPEN_METEO_URL, params=params, timeout=TIMEOUT)
            resp.raise_for_status()
            break
        except requests.RequestException as erro:
            status = getattr(erro.response, "status_code", None)
            if status is not None and status < 500 and status != 429:
                raise
            if tentativa == TENTATIVAS:
                raise
            espera = ESPERA_BASE * 2 ** (tentativa - 1)
            print(f"  {inicio}: {type(erro).__name__}{f' {status}' if status else ''}, "
                  f"tentativa {tentativa}/{TENTATIVAS}, repetindo em {espera}s")
            time.sleep(espera)
    daily = resp.json()["daily"]
    tabela = pd.DataFrame(index=pd.to_datetime(daily["time"]))
    for nome, variavel, fator in CAMPOS:
        valores = pd.Series(daily[variavel], index=tabela.index, dtype="float64")
        tabela[nome] = (valores * fator).round().astype("Int64")
    return tabela


def _ler_arquivo(caminho) -> pd.DataFrame | None:
    if not caminho.exists():
        return None
    d = json.loads(caminho.read_text(encoding="utf-8"))
    dias = pd.date_range(d["inicio"], d["fim"])
    return pd.DataFrame({nome: pd.array(d[nome], dtype="Int64") for nome in NOMES}, index=dias)


def ler(local: config.Local) -> pd.DataFrame | None:
    partes = [p for p in (_ler_arquivo(_pasta(local) / "fechado.json"),
                          _ler_arquivo(_pasta(local) / "recente.json")) if p is not None]
    if not partes:
        return None
    junto = pd.concat(partes)
    return junto[~junto.index.duplicated(keep="last")].sort_index()


def _escrever(caminho, local: config.Local, tabela: pd.DataFrame) -> None:
    """Um campo por linha: o diff do commit automático fica legível e o "gerado_em" isolável."""
    corpo = {
        "local": local.nome, "latitude": local.latitude, "longitude": local.longitude,
        "fonte": "ERA5 via Open-Meteo (models=era5)",
        "unidades": {"precip": "0,1 mm", "mean": "0,1 °C", "max": "0,1 °C", "min": "0,1 °C", "sun": "0,01 h"},
        "gerado_em": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "inicio": tabela.index[0].strftime("%Y-%m-%d"),
        "fim": tabela.index[-1].strftime("%Y-%m-%d"),
    }
    for nome in NOMES:
        corpo[nome] = [None if pd.isna(v) else int(v) for v in tabela[nome]]
    linhas = [f"{json.dumps(k)}: {json.dumps(v, ensure_ascii=False, separators=(',', ':'))}" for k, v in corpo.items()]
    caminho.write_text("{\n" + ",\n".join(linhas) + "\n}\n", encoding="utf-8")


def gravar(local: config.Local, tabela: pd.DataFrame, hoje: date) -> None:
    pasta = _pasta(local)
    pasta.mkdir(parents=True, exist_ok=True)
    corte = pd.Timestamp(ultimo_ano_fechado(hoje), 12, 31)
    for nome, parte in (("fechado", tabela[tabela.index <= corte]), ("recente", tabela[tabela.index > corte])):
        caminho = pasta / f"{nome}.json"
        if parte.empty:
            continue
        # Sem valor novo o arquivo fica como está, para o robô não commitar 600 KB à toa.
        atual = _ler_arquivo(caminho)
        if atual is None or not atual.equals(parte.asfreq("D")):
            _escrever(caminho, local, parte)


def atualizar(local: config.Local = config.PADRAO, full: bool = False) -> None:
    hoje = date.today()
    fim = hoje - timedelta(days=ATRASO_DIAS)
    tabela = ler(local)
    if full or tabela is None:  # com --full o que já existe é sobrescrito bloco a bloco, sem encurtar a série
        inicio = date(config.TARGET_START_YEAR, 1, 1)
    else:
        ultimo = tabela.index[-1].date()
        # Só a cauda: o que era provisório e o que ainda não existia.
        inicio = max(date(config.TARGET_START_YEAR, 1, 1),
                     min(ultimo + timedelta(days=1), fim - timedelta(days=DIAS_PROVISORIOS)))
    print(f"{local.nome}: diario ERA5 de {inicio} a {fim}")

    bloco_inicio, primeiro = inicio, True
    while bloco_inicio <= fim:
        bloco_fim = min(date(bloco_inicio.year + CHUNK_YEARS - 1, 12, 31), fim)
        if not primeiro:
            time.sleep(PAUSA_ENTRE_CHUNKS)
        primeiro = False
        novo = baixar(local, bloco_inicio, bloco_fim)
        # A fonte devolve nulos nos dias que ainda não publicou: eles não entram na série.
        com_dados = novo.dropna(how="all")
        if not com_dados.empty:
            novo = novo[novo.index <= com_dados.index[-1]]
            junto = novo if tabela is None else pd.concat([tabela, novo])
            tabela = junto[~junto.index.duplicated(keep="last")].sort_index().asfreq("D")
            gravar(local, tabela, hoje)
        print(f"  baixado {bloco_inicio} a {bloco_fim}")
        bloco_inicio = bloco_fim + timedelta(days=1)
    if tabela is None:
        raise RuntimeError(f"{local.nome}: a fonte nao devolveu nenhum dia")
    print(f"{local.nome}: diario com {len(tabela)} dias, {tabela.index[0].date()} a {tabela.index[-1].date()}, "
          f"{int(tabela['mean'].isna().sum())} sem temperatura")


if __name__ == "__main__":
    args = sys.argv[1:]
    slugs = [a for a in args if not a.startswith("--")]
    for alvo in ([config.local_por_slug(s) for s in slugs] or config.LOCAIS):
        atualizar(alvo, full="--full" in args)
