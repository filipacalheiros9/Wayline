"""Encaixe automático: duas gravações da mesma divisão que o AR deixou desencontradas."""

import tempfile
import unittest
from pathlib import Path

import numpy as np

from test_positioning import A, meta, photo, pose, room

from app.fitting import Fitting, Layer, better  # noqa: E402
from app.positioning import VPS, convincing, rot_y  # noqa: E402
from app.walls import Walls  # noqa: E402

F = 460


class QrFitting(unittest.TestCase):
    def test_independent_qr_follows_the_nearby_recorded_path(self):
        layer = Layer.__new__(Layer)
        layer.rec, layer.floor = np.array(["~corredor", "~outra" ]), np.array([0, 1])
        layer.C0 = np.array([[0, 0, 0], [0, 0, 0]])
        layer.C = np.array([[2, 0, 3], [99, 0, 99]])
        layer.phi = np.array([np.pi / 2, 0])
        mark = {"name": "QR-01", "x": 0.5, "z": 0, "facing": 10, "floor": 0}
        fitted, = layer.nodes({"nodes": [], "qrAnchors": [mark]})["qrAnchors"]
        self.assertEqual(fitted, {"name": "QR-01", "x": 2, "z": 2.5, "facing": 100, "floor": 0})
        self.assertEqual(mark["x"], 0.5)

    def test_qr_follows_the_scanned_place_in_the_fitted_map(self):
        layer = Layer.__new__(Layer)
        layer.rec, layer.floor = np.array(["entrada"]), np.array([0])
        layer.C0, layer.C, layer.phi = np.array([[0, 0, 0]]), np.array([[2, 0, 3]]), np.array([np.pi / 2])
        mark = {"name": "TESTE", "x": 0.5, "z": 0, "facing": 10}
        nodes = [{"id": "entrada", "floor": 0, "x": 0, "z": 0, "qr": mark}]
        fitted, = layer.nodes({"nodes": nodes})["nodes"]
        self.assertEqual(fitted["qr"], {"name": "TESTE", "x": 2, "z": 2.5, "facing": 100})
        self.assertEqual(mark["x"], 0.5)


class NoDepth:
    device = "cpu"

    def __call__(self, bgr):
        return np.zeros((56, 28), np.float32)


def sweep(planes, rng, x, z, start, turn, step, off=(0, 0, 0)):
    """Fotos a rodar em (x, z); off: quanto o AR desta gravação se enganou (graus, x, z)."""
    W = np.eye(4)
    W[:3, :3], W[:3, 3] = rot_y(np.radians(off[0])), [off[1], 0, off[2]]
    true = [pose(x, z, a) for a in np.arange(start, start + turn, step)]
    return [photo(planes, M, F, rng) for M in true], [meta(W @ M, F) for M in true]


class Fit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rng, cls.home, other = np.random.default_rng(4), room(1), room(2)
        cls.tmp = tempfile.TemporaryDirectory()
        base = Path(cls.tmp.name)
        cls.vps = VPS(base / "clouds")
        cls.off = (3.0, 0.2, -0.05)
        cls.vps.build("a", *sweep(cls.home, rng, 0.0, 0.0, 0, 360, 12))
        cls.vps.build("b", *sweep(cls.home, rng, 0.25, 0.1, 0, 360, 12, cls.off))
        cls.vps.build("longe", *sweep(other, rng, 0.0, 0.0, 0, 360, 12))
        cls.before = {d.name: (d / "meta.json").read_bytes() for d in (base / "clouds").iterdir()}
        cls.floors = {"a": 0, "b": 0, "longe": 1}
        cls.fit = Fitting(cls.vps, Walls(cls.vps, NoDepth()), base / "encaixe", lambda: dict(cls.floors))
        cls.result = cls.fit.fit()

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_recordings_agree_afterwards(self):
        self.assertEqual(self.result, "pronto")
        layer, rng = self.fit.current(), np.random.default_rng(9)
        for vps, worst, least in ((self.vps, 1e9, 0.12), (layer.vps, 0.03, 0)):
            files, metas = sweep(self.home, rng, 0.1, -0.1, 30, 60, 12)
            p = [A([r["pos"]["x"], r["pos"]["z"]]) for r in (vps.locate(files, metas, [k]) for k in "ab")]
            apart = np.hypot(*(p[0] - p[1]))
            self.assertTrue(least <= apart <= worst, f"{apart:.3f} m")

    def test_places_follow_their_photos(self):
        moved = rot_y(np.radians(self.off[0])) @ A([0.25, 0, 0.1]) + A([self.off[1], 0, self.off[2]])
        m = {"nodes": [{"id": "a", "x": 0.0, "z": 0.0, "floor": 0}, {"id": "b", "x": moved[0], "z": moved[2], "floor": 0},
                       {"id": "longe", "x": 0.0, "z": 0.0, "floor": 1}, {"id": "por-marcar", "x": None, "z": None, "floor": 0}], "edges": []}
        n = {k["id"]: k for k in self.fit.current().nodes(m)["nodes"]}
        d = A([n["b"]["x"] - n["a"]["x"], n["b"]["z"] - n["a"]["z"]])
        self.assertLess(abs(np.hypot(*d) - np.hypot(0.25, 0.1)), 0.03)  # a distância verdadeira entre os dois
        self.assertEqual((n["longe"]["x"], n["longe"]["z"], n["por-marcar"]["x"]), (0.0, 0.0, None))
        self.assertEqual(m["nodes"][0]["x"], 0.0)  # o mapa dado não muda

    def test_the_map_as_a_whole_stays_put(self):
        x = self.fit.current()
        for floor in (0, 1):
            q = x.floor == floor
            self.assertLess(np.abs((x.C - x.C0)[q].mean(0)).max(), 0.005)
        self.assertLess(x.info["quality"]["maior_mudanca_cm"], 15)

    def test_recordings_are_never_touched(self):
        self.assertEqual(self.before, {d.name: (d / "meta.json").read_bytes() for d in self.vps.root.iterdir()})

    def test_survives_a_restart_and_knows_when_it_is_old(self):
        again = Fitting(self.vps, self.fit.walls, self.fit.root, lambda: dict(self.floors))
        self.assertEqual(again.report()["state"], "pronto")
        version = again.current().version
        self.assertIs(again.layer(version), again.current())
        self.assertIsNone(again.layer(None))  # quem está a mapear usa as gravações tal como são
        fewer = Fitting(self.vps, self.fit.walls, self.fit.root, lambda: {"a": 0, "b": 0})
        self.assertNotEqual(fewer.report()["state"], "pronto")
        self.assertEqual(fewer.current().version, version)  # serve enquanto não há outro
        fewer.refused = {"key": fewer.key()}
        self.assertIsNone(fewer.current())

    def test_recordings_changing_midway_restart_it(self):
        """Gravou-se outra coisa a meio do encaixe: tem de parar e recomeçar (Changed), não rebentar."""
        from app.fitting import Changed
        again = Fitting(self.vps, self.fit.walls, Path(self.tmp.name) / "outro", lambda: dict(self.floors))
        keys = iter(["a", "b", "b", "b"])
        again.key = lambda: next(keys, "b")
        with self.assertRaises(Changed):
            again.fit()


class Judge(unittest.TestCase):
    def q(self, cm, worst, big=0, found=50):
        return {"pares": 60, "cm": cm, "piores": worst, "grandes": big, "localizou": found}

    def test_only_used_when_better(self):
        a = self.q(10, 25, 1)
        self.assertTrue(better({"antes": a, "depois": self.q(3, 8)}, 0.4, 0.3))
        for worse in (self.q(11, 25), self.q(3, 30), self.q(3, 8, 2), self.q(3, 8, 0, 30)):
            self.assertFalse(better({"antes": a, "depois": worse}, 0.4, 0.3))
        self.assertFalse(better({"antes": a, "depois": self.q(3, 8)}, 3.0, 0.3))  # as fotos não encaixam
        self.assertFalse(better({"antes": a, "depois": self.q(3, 8)}, 0.4, 2.0))  # uma gravação saltou 2 m

    def test_few_details_in_a_lookalike_place(self):
        r = {"frames": 4, "sigma": 0.007}
        self.assertFalse(convincing({**r, "inliers": 31, "matches": 507}))  # caso real: 2,4 m ao lado e virado ao contrário
        self.assertTrue(convincing({**r, "inliers": 35, "matches": 120}))
        self.assertTrue(convincing({**r, "inliers": 300, "matches": 900}))


if __name__ == "__main__":
    unittest.main()


class Deep(unittest.TestCase):
    """Ligações entre gravações pela estrutura, quando o SIFT não liga (ex.: luz diferente)."""

    def frames(self):
        from types import SimpleNamespace
        R, K = np.eye(3), np.array([[460.0, 0, 147], [0, 460, 320], [0, 0, 1]])
        uv = np.array([[10.0, 10.0], [50.0, 50.0]])
        return [SimpleNamespace(uv=uv.copy(), C=A([0.0, 1.4, 0.0]), R_wc=R, K=K), SimpleNamespace(uv=uv.copy(), C=A([0.5, 1.4, 0.0]), R_wc=R, K=K),
                SimpleNamespace(uv=uv.copy(), C=A([9.0, 1.4, 0.0]), R_wc=R, K=K)]

    def test_new_points_join_the_details_of_each_photo(self):
        from app.fitting import MIN_SHARED, link_deep, tracks
        frames, rec = self.frames(), ["sala", "corredor", "longe"]
        pts = np.c_[np.arange(MIN_SHARED + 5) * 7.0 + 100, np.full(MIN_SHARED + 5, 200.0)]
        pts[0] = [10.4, 10.2]  # cai em cima de um detalhe que a foto já tinha
        asked = []

        def match(a, b):
            asked.append((a, b))
            return pts, pts + [3.0, 0.0]
        out, links = link_deep(frames, rec, lambda i: i, match, {})
        self.assertEqual(asked, [(0, 1)])  # a 9 m não se compara
        (i, j, m), = links
        self.assertEqual(m[0, 0], 0)  # juntou-se ao detalhe que já existia
        self.assertEqual(len(out[0].uv), 2 + MIN_SHARED + 4)
        self.assertEqual(len(frames[0].uv), 2)  # as fotos originais não mudam
        self.assertEqual(len(tracks(out, links)), MIN_SHARED + 5)

    def test_already_well_linked_pairs_are_skipped(self):
        from app.fitting import DEEP_SKIP, link_deep
        out, links = link_deep(self.frames(), ["sala", "corredor", "longe"], lambda i: i, lambda a, b: self.fail("não devia comparar"), {(0, 1): DEEP_SKIP})
        self.assertEqual(links, [])
