import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from pydantic import ValidationError

import test_storage  # noqa: F401 (põe server/ no caminho)
from app.qr_trails import QrTrails, Trail


START = {"x": 0, "z": 0.6}
CORNER = {"x": 0, "z": 3.6}
END = {"x": 2, "z": 3.6}
WALK = {"qr": "TESTE", "out": [START, CORNER, END], "back": [END, CORNER, START]}


class QrTrailTests(unittest.TestCase):
    def test_saves_and_retries_the_same_walk_without_duplicates(self):
        with tempfile.TemporaryDirectory() as folder:
            store, trail_id = QrTrails(Path(folder)), uuid4()
            trail = Trail.model_validate(WALK)
            with ThreadPoolExecutor(4) as threads:
                records = list(threads.map(lambda _: store.save(trail_id, trail), range(8)))
            self.assertTrue(all(r == records[0] for r in records))
            self.assertEqual(len(list(Path(folder).iterdir())), 1)
            saved = QrTrails(Path(folder)).get(trail_id)
            self.assertEqual(saved, records[0])
            self.assertEqual((saved["outMetres"], saved["backMetres"]), (5.0, 5.0))
            with self.assertRaises(FileExistsError):
                store.save(trail_id, Trail.model_validate({**WALK, "qr": "OUTRO"}))
            self.assertEqual(store.get(trail_id), saved)

    def test_refuses_a_non_finite_point_or_an_unfinished_return(self):
        with self.assertRaises(ValidationError):
            Trail.model_validate({**WALK, "out": [START, {"x": float("nan"), "z": 0}]})
        with self.assertRaisesRegex(ValueError, "ponto de partida"):
            Trail.model_validate({**WALK, "back": [END, CORNER]}).summary()
