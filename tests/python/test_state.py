"""O estado do computador, que aparece em /gestao, Sistema."""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

os.environ.setdefault("NAV_DATA", tempfile.mkdtemp())  # nunca o mapa verdadeiro
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
from fastapi import HTTPException  # noqa: E402

from app.structure import Structure  # noqa: E402
from app.walls import Depth  # noqa: E402

with mock.patch.object(Depth, "__call__"), mock.patch.object(Structure, "warm_up"):  # sem carregar os modelos
    from app import api


class State(unittest.TestCase):
    def ask(self, inside: bool, **values):
        with mock.patch.object(api.pin, "valid", return_value=inside), mock.patch.multiple(api, **values):
            return api.state(SimpleNamespace(cookies={}))

    def test_only_for_whoever_is_inside(self):
        with self.assertRaises(HTTPException) as e:
            self.ask(False, models="prontos")
        self.assertEqual(e.exception.status_code, 401)

    def test_models_and_missing_gpu(self):
        for models in ("a carregar", "prontos", "falharam"):
            r = self.ask(True, models=models, walls=SimpleNamespace(depth=SimpleNamespace(device="cpu")))
            self.assertEqual(r, {"models": models, "gpu": None})

    def test_models_that_do_not_load(self):
        with mock.patch.object(Depth, "__call__", side_effect=OSError("sem rede")), mock.patch("builtins.print"):
            api.get_ready()
        self.assertEqual(api.models, "falharam")


if __name__ == "__main__":
    unittest.main()
