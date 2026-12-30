"""Salto do AR a meio de uma volta: o servidor mede pelas imagens quanto o AR rodou (server/app/seams.py).

Correr na pasta do projeto:  server\\.venv\\Scripts\\python.exe -m unittest discover tests/python -v
"""

import tempfile
import unittest
from pathlib import Path

import numpy as np

from test_positioning import meta, photo, pose, room  # noqa: E402  (também põe server/ no caminho)
from app.positioning import VPS, rot_y  # noqa: E402


def jumped(M, turn, pivot):
    """A pose M vista por um AR que rodou turn graus à volta do ponto pivot."""
    G = np.eye(4)
    G[:3, :3] = rot_y(np.radians(turn))
    G[:3, 3] = pivot - G[:3, :3] @ pivot
    G[1, 3] = 0
    return G @ M


class Seams(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rng, cls.room = np.random.default_rng(5), room(1)
        cls.tmp = tempfile.TemporaryDirectory()
        cls.vps = VPS(Path(cls.tmp.name))

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def scan(self, turn, other=None):
        poses = [pose(0, 0, a) for a in range(0, 360, 10)]
        pivot = poses[18][:3, 3].copy()
        images = [photo(other if other and k >= 18 else self.room, M, 460, self.rng) for k, M in enumerate(poses)]
        metas = [meta(M if k < 18 else jumped(M, turn, pivot), 460) for k, M in enumerate(poses)]
        return self.vps.build("sala", images, metas, seams=[18])

    def test_jump_is_measured_and_undone(self):
        r = self.scan(15)
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["seams"][0]["at"], 18)
        self.assertLess(abs(r["seams"][0]["turn"] + 15), 1.5, r)

    def test_no_jump_measures_zero(self):
        r = self.scan(0)
        self.assertTrue(r["ok"], r)
        self.assertLess(abs(r["seams"][0]["turn"]), 1.5, r)

    def test_unconfirmed_jump_refuses_the_scan(self):
        """Depois do salto as fotos não têm nada em comum com as de antes: não se adivinha, pede-se a volta outra vez."""
        r = self.scan(15, other=room(99))
        self.assertFalse(r["ok"])
        self.assertEqual(r["reason"], "salto")


if __name__ == "__main__":
    unittest.main()
