"""QR codes: ler, e saber onde estão (server/app/qr.py). Fotos desenhadas por computador.

Correr na pasta do projeto:  server\\.venv\\Scripts\\python.exe -m unittest discover tests/python -p "test_qr.py"
"""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np

import test_positioning  # noqa: F401  (põe server/ no caminho)
from app import qr
from app.positioning import GL2CV, rot_y

W, H, F = 576, 1280, 869.0


def camera(at, to, jitter=0.0):
    """Pose WebXR (câmara -> mundo) em 'at' a olhar para 'to'."""
    z = np.array(at, float) - to + jitter
    z /= np.linalg.norm(z)
    x = np.cross([0, 1, 0], z)
    x /= np.linalg.norm(x)
    M = np.eye(4)
    M[:3, :3], M[:3, 3] = np.c_[x, np.cross(z, x), z], at
    return M


def photo(M, at, facing, rng, name="SALA-2-1", roll=0.0, lie=False):
    """Foto de um QR numa parede virada para 'facing' graus (lie: deitado numa mesa)."""
    code = np.pad(np.where(qr.make(name), 0, 255).astype(np.uint8), 4, constant_values=255)
    n = len(code)
    code = cv2.resize(code, None, fx=16, fy=16, interpolation=cv2.INTER_NEAREST)
    px, c, s = qr.SIZE / 21 / 16, np.cos(np.radians(roll)), np.sin(np.radians(roll))
    R = rot_y(np.radians(facing)) @ np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])
    if lie:
        R = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0.0]])
    K, Rc = np.array([[F, 0, W / 2], [0, F, H / 2], [0, 0, 1]]), M[:3, :3] @ GL2CV
    Hm = K @ Rc.T @ np.c_[R[:, 0], R[:, 1], np.array(at) - M[:3, 3]] @ np.array([[px, 0, -8 * n * px], [0, -px, 8 * n * px], [0, 0, 1]])
    img = cv2.warpPerspective(code, np.diag([2, 2, 1.0]) @ Hm, (W * 2, H * 2), borderValue=170)
    img = cv2.GaussianBlur(cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA), (0, 0), 0.8)
    return np.clip(img * 0.6 + 40 + rng.normal(0, 5, img.shape), 0, 255).astype(np.uint8)


def look(img, M):
    r = qr.read(img)
    return r and (r[0], qr.Look({"uv": r[1].tolist(), "fx": F, "fy": F, "cx": W / 2, "cy": H / 2, "m": M.T.ravel().tolist()}))


class Qr(unittest.TestCase):
    at, facing = np.array([2.0, 1.5, -3.0]), 70.0

    def stand(self, front, side, up=-0.1):
        """Ponto a 'front' metros da parede e 'side' metros para a direita do QR."""
        return self.at + rot_y(np.radians(self.facing)) @ [side, up, front]

    def walk(self, front, sides, rng, roll=1.5):
        looks = []
        for s in sides:
            M = camera(self.stand(front, s), self.at, rng.normal(0, 0.04, 3))
            if r := look(photo(M, self.at, self.facing, rng, roll=roll), M):
                self.assertEqual(r[0], "SALA-2-1")
                looks.append(r[1])
        return looks

    def test_several_photos_give_distance_and_angle(self):
        worst = []
        for seed in range(6):
            rng = np.random.default_rng(seed)
            looks = self.walk(1.0, np.linspace(-0.25, 0.25, 8), rng)
            self.assertGreaterEqual(len(looks), 5)
            r = qr.place(looks)
            real = looks[-1].C - self.at
            self.assertLess(abs(r["distance"] - np.linalg.norm(real)), 0.02, r)
            self.assertLess(np.linalg.norm([r["pos"][k] - n for k, n in zip("xyz", self.at)]), 0.02, r)
            self.assertEqual(r["size"], qr.SIZE)
            self.assertAlmostEqual(r["roll"], 1.5, delta=0.8, msg=str(r))
            worst.append(abs(r["facing"] - self.facing))
        self.assertLess(max(worst), 0.5, worst)

    def test_one_photo_from_the_front(self):
        for seed in range(6):  # o caso mais difícil: só com os cantos do leitor errava até 2,5°
            r = qr.place(self.walk(0.7, [0.0], np.random.default_rng(seed)))
            self.assertLess(abs(r["facing"] - self.facing), 0.7, r)

    def test_which_side_you_are_on(self):
        for side in (0.5, -0.5):  # à direita do QR é positivo
            r = qr.place(self.walk(0.7, [side], np.random.default_rng(1)))
            self.assertLess(abs(r["side"] - side), 0.05, r)
            self.assertLess(abs(r["angle"] - np.degrees(np.arctan2(side, 0.7))), 3, r)

    def test_upside_down_photo(self):
        rng = np.random.default_rng(2)
        M = camera(self.stand(0.8, 0.1), self.at)
        r = qr.read(photo(M, self.at, self.facing, rng)[::-1])
        self.assertTrue(r and r[0] == "SALA-2-1" and r[2])

    def test_qr_on_a_table_is_refused(self):
        rng, at = np.random.default_rng(3), np.array([0, 0.7, 0.0])
        M = camera(at + [0, 0.8, 0.25], at)
        r = look(photo(M, at, 0, rng, lie=True), M)
        self.assertIsNotNone(r)
        self.assertIsNone(qr.place([r[1]]))

    def test_other_codes_are_ignored(self):
        code = cv2.QRCodeEncoder.create().encode("HTTPS://EXEMPLO.PT")
        self.assertIsNone(qr.read(cv2.resize(code, None, fx=12, fy=12, interpolation=cv2.INTER_NEAREST)))

    def test_jump_between_photos_is_refused(self):
        """O AR saltou 1 m entre duas fotos: não se faz a média de duas posições que não batem certo."""
        looks = self.walk(1.0, [-0.2, 0.0, 0.2, 0.3], np.random.default_rng(4))
        for k in looks[len(looks) // 2:]:
            k.C = k.C + [1.0, 0, 0]
        self.assertIsNone(qr.place(looks))

    def test_names(self):
        self.assertEqual(qr.make("SALA-2-1").shape, (21, 21))
        for bad in ("sala", "A" * 13, "<b>", ""):
            with self.assertRaises(ValueError):
                qr.make(bad)

    def test_sheets(self):
        html = qr.sheets([qr.numbered(n) for n in (1, 2, 3)])
        self.assertEqual((html.count("<main>"), html.count("<svg")), (2, 3))  # 2 por folha
        self.assertIn("width: 10cm", html)

    def test_numbers_never_repeat(self):
        with tempfile.TemporaryDirectory() as d:
            file = Path(d) / "qr.json"
            self.assertEqual(qr.Numbers(file).take(4), (1, 4))
            numbers = qr.Numbers(file)  # depois de reiniciar o servidor
            with ThreadPoolExecutor(8) as pool:
                got = [n for a, b in pool.map(numbers.take, [2] * 20) for n in (a, b)]
            self.assertEqual(sorted(got), list(range(5, 45)))


if __name__ == "__main__":
    unittest.main()
