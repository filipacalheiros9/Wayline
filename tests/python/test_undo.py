"""Apagar e voltar atrás com gravações (Windows: os ficheiros podem estar a ser lidos)."""

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))
os.environ.setdefault("NAV_DATA", tempfile.mkdtemp())  # nunca os dados verdadeiros
from app.positioning import GONE, VPS  # noqa: E402


class Undo(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp())
        self.root, self.removed = base / "clouds", base / "apagados"
        self.removed.mkdir()
        for name in ("sala", "~a", "~b"):
            self.record(name)
        self.vps = VPS(self.root, self.removed)

    def record(self, name):
        d = self.root / name
        d.mkdir(parents=True)
        np.savez(d / "cloud.npz", pts=np.zeros((5, 3)), desc=np.zeros((5, 128), np.float32), flip=False)
        (d / "000.jpg").write_bytes(b"x")
        if name[0] == "~":
            (d / "trail.json").write_text(json.dumps({"floor": 0, "x": 0, "z": 0, "heading": 0}))

    def test_removed_right_after_loading(self):
        self.vps.remove("~a")  # o próprio servidor não pode ficar com o ficheiro aberto
        self.assertFalse((self.root / "~a").exists())
        self.assertEqual(sorted(f.name for f in (self.removed / "~a").iterdir()), ["000.jpg", "cloud.npz", "trail.json"])

    def test_only_what_existed_comes_back(self):
        """~a foi substituída há muito; ~b foi apagada agora. Voltar atrás só traz ~b."""
        self.vps.remove("~a")
        self.vps.remove("~b")
        had = ["sala", "~b"]
        self.assertEqual(self.vps.undo_remove(lambda name, trail: name in had), ["~b"])
        self.assertEqual(sorted(self.vps.clouds), ["sala", "~b"])
        self.assertTrue((self.removed / "~a" / "000.jpg").exists())

    def test_waits_for_a_file_in_use(self):
        f = open(self.root / "~a" / "cloud.npz", "rb")
        threading.Timer(0.4, f.close).start()
        self.vps.remove("~a")
        self.assertFalse((self.root / "~a").exists())
        self.assertTrue((self.removed / "~a" / "000.jpg").exists())

    @unittest.skipUnless(os.name == "nt", "só o Windows bloqueia ficheiros abertos")
    def test_file_never_released_does_not_come_back(self):
        with open(self.root / "~a" / "cloud.npz", "rb"):
            t = time.monotonic()
            self.vps.remove("~a")
            self.assertLess(time.monotonic() - t, 6)
            self.assertNotIn("~a", self.vps.clouds)
            self.assertTrue((self.root / "~a" / GONE).exists())
            self.assertEqual(len(list((self.removed / "~a").iterdir())), 3)  # a cópia fica inteira
        self.assertNotIn("~a", VPS(self.root, self.removed).clouds)  # o servidor reiniciou
        self.assertFalse((self.root / "~a").exists())


if __name__ == "__main__":
    unittest.main()
