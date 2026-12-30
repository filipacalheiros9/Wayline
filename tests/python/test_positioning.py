"""Localização visual numa divisão desenhada por computador (texturas inventadas, sem fotos reais).

Correr na pasta do projeto:  server\\.venv\\Scripts\\python.exe -m unittest discover tests/python -v
"""

import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
from app.positioning import VPS, rot_y, session_to_map  # noqa: E402

W, H = 295, 640  # como a câmara do AR no M21
A = np.array


def texture(rng) -> np.ndarray:
    t = np.full((700, 900, 3), rng.integers(120, 220, 3), np.uint8)
    for _ in range(260):
        p = tuple(int(v) for v in rng.integers(0, 880, 2))
        color = tuple(int(v) for v in rng.integers(0, 255, 3))
        if rng.random() < 0.5:
            cv2.rectangle(t, p, (p[0] + int(rng.integers(6, 70)), p[1] + int(rng.integers(6, 50))), color, -1)
        else:
            cv2.putText(t, chr(int(rng.integers(65, 90))), p, 0, float(rng.uniform(0.5, 2.5)), color, 3)
    return cv2.GaussianBlur(t, (3, 3), 0)


def room(seed: int):
    """Quatro paredes, chão e um armário: (canto, lado 1, lado 2, textura)."""
    rng, w, d, h = np.random.default_rng(seed), 4.0, 3.4, 2.5
    walls = [(A([-w/2, h, -d/2]), A([w, 0, 0.0]), A([0, -h, 0.0])), (A([w/2, h, d/2]), A([-w, 0, 0.0]), A([0, -h, 0.0])),
             (A([w/2, h, -d/2]), A([0, 0, d]), A([0, -h, 0.0])), (A([-w/2, h, d/2]), A([0, 0, -d]), A([0, -h, 0.0])),
             (A([-w/2, 0, -d/2]), A([w, 0, 0.0]), A([0, 0, d])), (A([0.6, 1.1, -d/2 + 0.5]), A([0.9, 0, 0.0]), A([0, -1.1, 0.0]))]
    return [(*p, texture(rng)) for p in walls]


def pose(x, z, deg):
    """Câmara -> mundo, com o telemóvel 25 cm à frente de (x, z)."""
    M, p = np.eye(4), np.radians(-6)
    M[:3, :3] = rot_y(-np.radians(deg)) @ A([[1, 0, 0], [0, np.cos(p), -np.sin(p)], [0, np.sin(p), np.cos(p)]])
    M[:3, 3] = [x + 0.25 * np.sin(np.radians(deg)), 1.4, z - 0.25 * np.cos(np.radians(deg))]
    return M


def photo(planes, M, f, rng, gain=1.0) -> bytes:
    u, v = np.meshgrid(np.arange(W) + 0.0, np.arange(H) + 0.0)
    rays = np.stack([(u - W/2) / f, -(v - H/2) / f, -np.ones_like(u)], -1) @ M[:3, :3].T
    best, out = np.full((H, W), 1e9), np.zeros((H, W, 3), np.float32)
    for o, e1, e2, tex in planes:
        n = np.cross(e1, e2)
        den = rays @ n
        s = ((o - M[:3, 3]) @ n) / np.where(np.abs(den) < 1e-9, 1e-9, den)
        X = M[:3, 3] + rays * s[..., None] - o
        a, b = X @ e1 / (e1 @ e1), X @ e2 / (e2 @ e2)
        hit = (s > 0.05) & (s < best) & (a >= 0) & (a < 1) & (b >= 0) & (b < 1)
        c = cv2.remap(tex, (a * tex.shape[1]).astype(np.float32), (b * tex.shape[0]).astype(np.float32), cv2.INTER_LINEAR)
        out[hit], best[hit] = c[hit], s[hit]
    img = np.clip(out * gain + rng.normal(0, 4, out.shape), 0, 255).astype(np.uint8)
    return cv2.imencode(".jpg", img, [1, 85])[1].tobytes()


def meta(M, f):
    return {"fx": f, "fy": f, "cx": W / 2, "cy": H / 2, "m": M.T.ravel().tolist()}


class Positioning(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rng, cls.room = np.random.default_rng(3), room(1)
        cls.tmp = tempfile.TemporaryDirectory()
        cls.vps = VPS(Path(cls.tmp.name))
        poses = [pose(0, 0, a) for a in range(0, 360, 10)]
        cls.built = cls.vps.build("quarto", [photo(cls.room, M, 460, cls.rng) for M in poses], [meta(M, 460) for M in poses])

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def look(self, planes, x, z, start, yaw, off):
        """5 fotos de um visitante cuja sessão AR está rodada yaw graus e deslocada off."""
        G, images, metas = rot_y(np.radians(yaw)), [], []
        for a in range(start, start + 50, 10):
            M, X = pose(x, z, a), np.eye(4)
            images.append(photo(planes, M, 460, self.rng, gain=0.8))
            X[:3, :3], X[:3, 3] = G @ M[:3, :3], G @ M[:3, 3] + off
            metas.append(meta(X, 460))
        return self.vps.locate(images, metas)

    def test_build(self):
        self.assertTrue(self.built["ok"], self.built)

    def test_finds_position_and_direction(self):
        for start in (0, 120, 240):
            off = A([5.0, 0.2, -3.0])
            r = self.look(self.room, 0.3, -0.2, start, 110, off)
            self.assertTrue(r["ok"], r)
            real = rot_y(np.radians(110)).T @ (A([r["center"]["x"], 0, r["center"]["z"]]) - off)
            self.assertLess(np.hypot(real[0] - r["pos"]["x"], real[2] - r["pos"]["z"]), 0.1)
            self.assertLess(abs((r["yaw"] - 110 + 180) % 360 - 180), 2)
            self.assertTrue(r["confirmed"], r)  # as primeiras e as últimas fotos, sozinhas, dão o mesmo: não é preciso outro pedido

    def test_unknown_room_is_refused(self):
        self.assertFalse(self.look(room(99), 0, 0, 0, 40, A([0, 0, 0.0]))["ok"])

    def test_ar_turned_halfway_is_not_confirmed(self):
        """O AR rodou sozinho a meio das fotos: a resposta pode sair, mas não se confirma no próprio pedido."""
        images, metas = [], []
        for n, a in enumerate(range(0, 80, 10)):
            M, X = pose(0.3, -0.2, a), np.eye(4)
            images.append(photo(self.room, M, 460, self.rng, gain=0.8))
            G = rot_y(np.radians(110 + (8 if n >= 4 else 0)))
            X[:3, :3], X[:3, 3] = G @ M[:3, :3], G @ M[:3, 3]
            metas.append(meta(X, 460))
        self.assertFalse(self.vps.locate(images, metas).get("confirmed"))

    def test_search_limited_to_nearby_places(self):
        M = pose(0, 0, 0)
        self.assertFalse(self.vps.locate([photo(self.room, M, 460, self.rng)], [meta(M, 460)], order=[])["ok"])

    def test_session_to_map(self):
        M = np.eye(4)
        M[:3, 3] = [5, 1.4, -2]
        out = A(session_to_map([meta(M, 460)], 90, {"x": 1, "z": 2}, {"x": 5, "z": -3})[0]["m"]).reshape(4, 4).T
        np.testing.assert_allclose(out[:3, 3], [0, 1.4, 2], atol=1e-9)  # 1 m para +z, rodado 90° à direita, fica em -x


class Trail(unittest.TestCase):
    """Fotos tiradas a andar num corredor com duas portas iguais."""

    @classmethod
    def setUpClass(cls):
        cls.rng, rng = np.random.default_rng(5), np.random.default_rng(11)
        wall, door = [texture(rng) for _ in range(4)], texture(rng)
        cls.planes = [(A([x, 2.6, 0.0]), A([0, 0, -9.0]), A([0, -2.6, 0.0]), wall[i]) for i, x in enumerate((-0.9, 0.9))]
        cls.planes += [(A([-0.9, 2.6, -9.0]), A([1.8, 0, 0.0]), A([0, -2.6, 0.0]), wall[2]), (A([-0.9, 2.6, 0.0]), A([1.8, 0, 0.0]), A([0, -2.6, 0.0]), wall[3])]
        cls.planes += [(A([-0.88, 2.1, -z]), A([0, 0, -0.9]), A([0, -2.1, 0.0]), door) for z in (2.5, 5.5)]
        cls.tmp = tempfile.TemporaryDirectory()
        cls.vps = VPS(Path(cls.tmp.name))
        cls.go = cls.vps.build_trail(*cls.walk(0.5, 6.5, 0.35, 0), 1)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    @classmethod
    def walk(cls, z0, z1, step, deg, x=0.0):
        poses = [pose(x, -z, deg + 5 * np.sin(i)) for i, z in enumerate(np.arange(z0, z1, step if z1 > z0 else -step))]
        return [photo(cls.planes, M, 460, cls.rng) for M in poses], [meta(M, 460) for M in poses]

    def test_found_between_places(self):
        self.assertTrue(self.go["ok"], self.go)
        self.assertEqual((self.go["floor"], round(self.go["heading"] / 10) % 36), (1, 0))
        r = self.vps.locate(*self.walk(3.0, 3.5, 0.11, 0, x=0.25))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["place"], self.go["place"])
        self.assertLess(np.hypot(r["pos"]["x"] - r["center"]["x"], r["pos"]["z"] - r["center"]["z"]), 0.15)

    def test_other_direction_is_not_guessed(self):
        self.assertFalse(self.vps.locate(*self.walk(5.0, 4.5, 0.11, 180))["ok"])

    def test_recording_again_replaces(self):
        old = self.vps.build_trail(*self.walk(1.0, 5.0, 0.35, 180), 1)
        new = self.vps.build_trail(*self.walk(1.0, 5.0, 0.35, 180), 1)
        self.assertNotIn(old["place"], self.vps.trails)
        self.assertEqual(set(VPS(Path(self.tmp.name)).trails), {self.go["place"], new["place"]})  # e fica no disco
        self.vps.remove(new["place"])

    def test_another_path_nearby_is_kept(self):
        """Outro caminho que cruza este a meio, com o centro perto, não o apaga."""
        M = A([meta(pose(x, -3.5, 40), 460)["m"] for x in np.arange(-3, 3, 0.35)])
        self.assertFalse(self.vps.covered(self.go["place"], M))
        again = A([meta(pose(0.2, -z, 4), 460)["m"] for z in np.arange(0.4, 6.6, 0.3)])
        self.assertTrue(self.vps.covered(self.go["place"], again))


if __name__ == "__main__":
    unittest.main()
