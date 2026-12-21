"""Série diária publicada, sem rede: `python -m unittest tests.test_fetch_diario`"""
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

import pandas as pd
import requests

from src import config, fetch_diario

VALINHOS = config.local_por_slug("valinhos")


class Resposta:
    def __init__(self, params, publicado_ate, chuva):
        dias = pd.date_range(params["start_date"], params["end_date"])
        tem = [d.date() <= publicado_ate for d in dias]
        coluna = lambda v: [v if ok else None for ok in tem]
        self._daily = {"time": [d.strftime("%Y-%m-%d") for d in dias],
                       "precipitation_sum": coluna(chuva), "temperature_2m_mean": coluna(20.3),
                       "temperature_2m_max": coluna(27.9), "temperature_2m_min": coluna(-1.2),
                       "sunshine_duration": coluna(28800.0)}

    def raise_for_status(self):
        pass

    def json(self):
        return {"daily": self._daily}


class FetchDiarioTest(unittest.TestCase):
    def setUp(self):
        pasta = tempfile.TemporaryDirectory()
        self.addCleanup(pasta.cleanup)
        self.pedidos, self.falhar_a_partir_de, self.chuva = [], None, 1.4
        self.hoje, self.publicado_ate = date(2026, 12, 21), date(2026, 12, 15)
        caso = self

        class DataFixa(date):
            @classmethod
            def today(cls):
                return caso.hoje

        for alvo, nome, novo in ((config, "DOCS_DATA_DIR", Path(pasta.name)), (fetch_diario, "date", DataFixa),
                                 (fetch_diario.time, "sleep", lambda _s: None),
                                 (fetch_diario.requests, "get", self._get)):
            patch = mock.patch.object(alvo, nome, novo)
            patch.start()
            self.addCleanup(patch.stop)

    def _get(self, _url, params, timeout):
        self.pedidos.append((params["start_date"], params["end_date"]))
        self.assertEqual(params["models"], "era5")
        if self.falhar_a_partir_de and params["start_date"] >= self.falhar_a_partir_de:
            raise requests.ConnectionError("cortado")
        return Resposta(params, self.publicado_ate, self.chuva)

    def _json(self, nome):
        return json.loads((VALINHOS.docs_data_dir / "diario" / f"{nome}.json").read_text(encoding="utf-8"))

    def test_primeira_vez_baixa_desde_1940_e_separa_anos_fechados_dos_abertos(self):
        fetch_diario.atualizar(VALINHOS)
        self.assertEqual(len(self.pedidos), 9)
        self.assertEqual(self.pedidos[0], ("1940-01-01", "1949-12-31"))
        self.assertEqual(self.pedidos[-1], ("2020-01-01", "2026-12-16"))
        fechado, recente = self._json("fechado"), self._json("recente")
        self.assertEqual((fechado["inicio"], fechado["fim"]), ("1940-01-01", "2025-12-31"))
        # O dia 16 veio nulo da fonte: ainda não foi publicado e fica de fora.
        self.assertEqual((recente["inicio"], recente["fim"]), ("2026-01-01", "2026-12-15"))
        self.assertEqual(len(fechado["mean"]), 31412)
        self.assertEqual([fechado[c][0] for c in fetch_diario.NOMES], [14, 203, 279, -12, 800])

    def test_execucao_seguinte_so_baixa_a_janela_provisoria_e_nao_mexe_nos_anos_fechados(self):
        fetch_diario.atualizar(VALINHOS)
        antes = self._json("fechado")
        self.pedidos.clear()
        self.hoje, self.publicado_ate, self.chuva = date(2026, 12, 26), date(2026, 12, 21), 2.0
        fetch_diario.atualizar(VALINHOS)
        self.assertEqual(self.pedidos, [("2026-08-23", "2026-12-21")])
        self.assertEqual(self._json("fechado"), antes)
        recente = self._json("recente")
        self.assertEqual(recente["fim"], "2026-12-21")
        dia = lambda d: recente["precip"][(date.fromisoformat(d) - date(2026, 1, 1)).days]
        self.assertEqual((dia("2026-08-22"), dia("2026-08-23"), dia("2026-12-21")), (14, 20, 20))

    def test_o_ano_so_fecha_depois_da_janela_provisoria(self):
        self.assertEqual(fetch_diario.ultimo_ano_fechado(date(2027, 1, 5)), 2025)
        self.assertEqual(fetch_diario.ultimo_ano_fechado(date(2027, 4, 30)), 2025)
        self.assertEqual(fetch_diario.ultimo_ano_fechado(date(2027, 5, 5)), 2026)
        fetch_diario.atualizar(VALINHOS)
        self.hoje, self.publicado_ate = date(2027, 5, 5), date(2027, 4, 30)
        fetch_diario.atualizar(VALINHOS)
        self.assertEqual(self._json("fechado")["fim"], "2026-12-31")
        self.assertEqual(self._json("recente")["inicio"], "2027-01-01")

    def test_corte_no_meio_preserva_o_que_veio_e_a_execucao_seguinte_continua(self):
        self.falhar_a_partir_de = "1960-01-01"
        with self.assertRaises(requests.ConnectionError):
            fetch_diario.atualizar(VALINHOS)
        self.assertEqual(self._json("fechado")["fim"], "1959-12-31")
        self.falhar_a_partir_de = None
        self.pedidos.clear()
        fetch_diario.atualizar(VALINHOS)
        self.assertEqual(self.pedidos[0], ("1960-01-01", "1969-12-31"))
        self.assertEqual(self._json("fechado")["inicio"], "1940-01-01")
        self.assertEqual(self._json("fechado")["fim"], "2025-12-31")

    def test_full_com_corte_nao_encurta_a_serie(self):
        fetch_diario.atualizar(VALINHOS)
        self.falhar_a_partir_de, self.chuva = "1950-01-01", 3.0
        with self.assertRaises(requests.ConnectionError):
            fetch_diario.atualizar(VALINHOS, full=True)
        fechado = self._json("fechado")
        self.assertEqual((fechado["inicio"], fechado["fim"]), ("1940-01-01", "2025-12-31"))
        self.assertEqual((fechado["precip"][0], fechado["precip"][-1]), (30, 14))


if __name__ == "__main__":
    unittest.main()
