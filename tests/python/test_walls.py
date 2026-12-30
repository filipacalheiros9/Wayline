"""Paredes: escala da distância, junção das fotos e caixas, com uma sala inventada."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
from app.walls import CELL, WALL, boxes, clear_path, fit_scale, floor_height, fuse, heights  # noqa: E402

K = np.array([[230.0, 0, 73.5], [0, 230.0, 160], [0, 0, 1]])


def view(x, z, heading, pitch=-25.0, wall=-3.0, half=1.5, table=False):
    """Distância de cada pixel numa sala com chão em y=0 e uma parede em z=wall, até |x| < half (depois é aberto)."""
    a, b = np.radians(heading), np.radians(pitch)
    fwd = np.array([np.sin(a) * np.cos(b), np.sin(b), -np.cos(a) * np.cos(b)])
    right = np.array([np.cos(a), 0, np.sin(a)])
    R = np.stack([right, np.cross(fwd, right), fwd], 1)
    C = np.array([x, 1.4, z])
    v, u = np.mgrid[0:320, 0:147] + 0.5
    d = np.stack([(u - K[0, 2]) / K[0, 0], (v - K[1, 2]) / K[1, 1], np.ones_like(u)], -1) @ R.T
    with np.errstate(divide="ignore", invalid="ignore"):
        ground = np.where(d[..., 1] < 0, -C[1] / d[..., 1], 12)
        w = np.where(d[..., 2] < 0, (wall - C[2]) / d[..., 2], 12)
        w = np.where(np.abs(C[0] + w * d[..., 0]) < half, w, 12)
        top = np.where(d[..., 1] < 0, (0.75 - C[1]) / d[..., 1], 12)
        p = C + top[..., None] * d
        top = np.where(table & (np.abs(p[..., 0]) < 0.4) & (np.abs(p[..., 2] + 1.5) < 0.3), top, 12)
    return {"f": SimpleNamespace(K=K, R_wc=R, R=R.T, C=C), "z": np.minimum(np.minimum(ground, w), np.minimum(top, 12)), "sx": 1.0, "sy": 1.0}


class Walls(unittest.TestCase):
    def room(self, **k):
        views = [view(x, z, h, **k) for x in (-1, 0, 1) for z in (0, -0.6, -1.2) for h in (-30, 0, 30)]
        floor = floor_height(views)
        total, weight, corner, votes = fuse(views, floor, "cpu")
        return floor, heights(total, weight, votes), corner

    @staticmethod
    def at(h, corner, x, z):
        return h[int(np.floor(z / CELL)) - corner[1], int(np.floor(x / CELL)) - corner[0]]

    def test_parede_e_abertura(self):
        floor, h, c = self.room()
        self.assertAlmostEqual(floor, 0, delta=0.04)
        self.assertEqual(self.at(h, c, 0, -3.05), WALL)
        self.assertEqual(self.at(h, c, 0, -2), 0)      # dentro da sala
        self.assertEqual(self.at(h, c, 1.9, -3.05), 0)  # ao lado da parede está aberto

    def test_mesa_nao_tapa(self):  # vê-se o chão por baixo do tampo? na dúvida, não se tapa
        _, h, c = self.room(table=True)
        self.assertLess(self.at(h, c, 0, -1.5), 1)

    def test_por_onde_se_andou_esta_livre(self):
        h = np.zeros((40, 40))
        h[10:13, 5:35] = WALL
        h[30, 30] = WALL  # mancha solta
        out = clear_path(h, (0, 0), np.array([[20 * CELL, 11 * CELL]]))
        self.assertEqual((out[11, 20], out[11, 8], out[30, 30]), (0, WALL, 0))

    def test_caixas_cobrem_o_mesmo(self):
        h = np.zeros((30, 30))
        h[4:8, 3:20] = WALL
        h[8:12, 3:5] = 0.65
        b = boxes(h, (-10, -10))
        self.assertEqual(len(b), 2)
        self.assertAlmostEqual(sum(w * d for _, _, w, d, _ in b), (h > 0).sum() * CELL**2, places=6)
        self.assertEqual(b[0][:2], [-0.35, -0.3])

    def test_escala_com_pontos_errados(self):
        rng = np.random.default_rng(1)
        z = rng.uniform(0.8, 4, 120)
        d = (1 / z - 0.1) / 0.05
        z[:30] = rng.uniform(0.8, 4, 30)  # um quarto está errado
        a, b = fit_scale(d, z)
        self.assertAlmostEqual(a, 0.05, delta=0.002)
        self.assertAlmostEqual(b, 0.1, delta=0.01)
        self.assertIsNone(fit_scale(d[:5], z[:5]))


if __name__ == "__main__":
    unittest.main()
