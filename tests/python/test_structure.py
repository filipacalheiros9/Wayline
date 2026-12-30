"""Segunda tentativa, pela estrutura: com modelos a fingir, confirma as contas e quando se deve acreditar."""

import json
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from test_positioning import A, meta, pose

from app.positioning import VPS, rot_y, session_to_map  # noqa: E402
from app.structure import Structure, sure  # noqa: E402

F, W, H = 460, 295, 640


class Fake(Structure):
    """Sabe onde estão 400 pontos da divisão: "liga" os que se veem nas duas fotos. A foto guarda a sua pose no nome da cor."""

    def __init__(self, root, world, learned=None):
        super().__init__(root, learned)
        self.world, self.poses = world, {}

    def _looks(self, images):
        return np.array([self.poses[int(i[0, 0, 0]), int(i[0, 0, 1])][1] for i in images], np.float32)

    def see(self, image):
        M = self.poses[int(image[0, 0, 0]), int(image[0, 0, 1])][0]
        p = (self.world - M[:3, 3]) @ M[:3, :3]
        z = -p[:, 2]
        uv = np.c_[F * p[:, 0] / z + W / 2, -F * p[:, 1] / z + H / 2]
        return uv, z, (z > 0.3) & (uv > 2).all(1) & (uv < [W - 2, H - 2]).all(1)

    def _match(self, a, b):
        (u, _, i), (v, _, j) = self.see(a), self.see(b)
        k = i & j
        return (u[k], v[k]) if k.sum() >= 25 else None


class Deep(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(2)
        self.root = Path(tempfile.mkdtemp()) / "clouds"
        a = rng.uniform(0, 2 * np.pi, 1500)  # paredes redondas a 2 m, para a distância variar pouco de ponto para ponto
        world = np.c_[2 * np.cos(a), rng.uniform(0.2, 2.6, 1500), 2 * np.sin(a)]
        self.s = Fake(self.root, world, self.root.parent / "aprendidas")
        folder = self.root / "sala"
        folder.mkdir(parents=True)
        poses = [pose(0, 0, d) for d in range(0, 360, 15)]
        (folder / "meta.json").write_text(json.dumps([meta(M, F) for M in poses]))
        np.savez(folder / "cloud.npz", pts=np.zeros((3, 3)), desc=np.zeros((3, 128), np.float32), flip=False)
        looks, depth = [], []
        for n, M in enumerate(poses):
            img = self.photo(n, 0, M)
            (folder / f"{n:03d}.jpg").write_bytes(b"")
            cv2.imwrite(str(folder / f"{n:03d}.png"), img)
            (folder / f"{n:03d}.png").replace(folder / f"{n:03d}.jpg")  # sem perdas: a cor é o nome da foto
            uv, z, ok = self.s.see(img)
            g = np.stack(np.meshgrid(np.arange(98) * W / 98, np.arange(214) * H / 214), -1)
            near = np.linalg.norm(g[:, :, None] - uv[ok][None, None], axis=-1).argmin(-1)
            depth.append(z[ok][near])
            looks.append(self.s.poses[n, 0][1])
        np.savez(folder / "estrutura.npz", i=np.arange(len(poses)), z=np.array(depth, np.float16), looks=np.array(looks))
        self.vps = VPS(self.root)

    def photo(self, n, kind, M):
        look = np.zeros(8, np.float32)
        h = np.arctan2(-M[0, 2], M[2, 2])
        look[:2] = np.cos(h), np.sin(h)
        self.s.poses[n, kind] = (M, look)
        img = np.zeros((H, W, 3), np.uint8)
        img[:, :, 0], img[:, :, 1] = n, kind
        return img

    def ask(self, degrees, off, turned=0.0):
        """turned: o AR rodou sozinho estes graus a meio das fotos (as da segunda metade ficam com a direção trocada)."""
        true = [pose(0.3, -0.2, d) for d in degrees]
        T = np.eye(4)
        T[:3, :3], T[:3, 3] = rot_y(np.radians(40)), off
        U = np.eye(4)
        U[:3, :3] = rot_y(np.radians(turned))
        files = [cv2.imencode(".png", self.photo(n, 1, M))[1].tobytes() for n, M in enumerate(true)]
        metas = [meta((U if n >= len(true) // 2 else np.eye(4)) @ T @ M, F) for n, M in enumerate(true)]
        r = self.s.locate(self.vps, files, metas, ["sala"])
        return r, np.mean([M[:3, 3] for M in true], 0)

    def test_position_and_direction(self):
        r, true = self.ask(range(20, 200, 20), A([4.0, 0.3, -2.0]))
        self.assertTrue(r and r["ok"], r)
        self.assertEqual((r["place"], r["method"]), ("sala", "estrutura"))
        self.assertLess(np.hypot(r["pos"]["x"] - true[0], r["pos"]["z"] - true[2]), 0.1)
        self.assertLess(abs((r["yaw"] - 40 + 180) % 360 - 180), 2)
        self.assertTrue(r["confirmed"])  # as duas metades das fotos concordam: não é preciso outro pedido

    def test_ar_turned_halfway_is_not_confirmed(self):
        r, _ = self.ask(range(20, 200, 20), A([4.0, 0.3, -2.0]), turned=10)
        self.assertFalse(r and r.get("confirmed"), r)

    def depth(self, img):
        """Como o modelo de distâncias: uma imagem mais pequena, proporcional a 1/distância."""
        uv, z, ok = self.s.see(img)
        g = np.stack(np.meshgrid(np.arange(98) * W / 98, np.arange(214) * H / 214), -1)
        near = np.linalg.norm(g[:, :, None] - uv[ok][None, None], axis=-1).argmin(-1)
        return (3 / z[ok][near]).astype(np.float32)

    def learn(self, yaw):
        """De dia: fotos que não se parecem o bastante com nenhuma gravada. O telemóvel julga saber o alinhamento (yaw)."""
        true = [pose(0.3, -0.2, d) for d in range(30, 210, 30)]
        T = np.eye(4)
        T[:3, :3], T[:3, 3] = rot_y(np.radians(40)), A([4.0, 0.3, -2.0])
        files = []
        for n, M in enumerate(true):
            img = self.photo(n, 2, M)
            look = self.s.poses[n, 2][1].copy()
            look[:2] *= 0.8
            look[2] = 0.6
            self.s.poses[n, 2] = (M, look)
            files.append(cv2.imencode(".png", img)[1].tobytes())
        metas = session_to_map([meta(T @ M, F) for M in true], yaw, {"x": 0.0, "z": 0.0}, {"x": 4.0, "z": -2.0})
        return self.s.learn(self.vps, files, metas, ["sala"], self.depth)

    def test_learns_new_views_when_the_position_is_confirmed(self):
        said = self.learn(40)
        self.assertTrue(said.startswith("aprendeu 6"), said)
        views = json.loads((self.s.learned / "sala" / "vistas.json").read_text())
        self.assertEqual(len(views), 6)
        M = np.array(views[0]["meta"]["m"]).reshape(4, 4).T  # a pose guardada é a verdadeira, já no mapa (também em altura)
        self.assertLess(np.abs(M[:3, 3] - pose(0.3, -0.2, 30)[:3, 3]).max(), 0.02)
        self.assertEqual(self.learn(40), "nada de novo")  # as mesmas fotos outra vez: já as conhece
        r, _ = self.ask(range(20, 200, 20), A([4.0, 0.3, -2.0]))  # e continua a reconhecer
        self.assertTrue(r and r["ok"] and r["place"] == "sala", r)
        self.s.forget("sala")
        self.assertFalse((self.s.learned / "sala").exists())

    def test_wrong_position_is_not_learned(self):
        said = self.learn(40 + 25)
        self.assertTrue(said.startswith("não confirmou"), said)
        self.assertFalse((self.s.learned / "sala").exists())

    def test_nothing_recorded_nearby(self):
        self.assertIsNone(self.s.locate(self.vps, [], [], []))

    def test_when_to_believe(self):
        r = {"inliers": 348, "matches": 1254, "frames": 7}
        self.assertTrue(sure(r))  # o Quarto com a cama, a roupa e a persiana mudadas
        for bad in ({**r, "inliers": 55, "matches": 416}, {**r, "frames": 2}, {**r, "matches": 9000}):
            self.assertFalse(sure(bad))
        self.assertFalse(sure(None))


if __name__ == "__main__":
    unittest.main()
