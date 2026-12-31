"""Validação do mapa."""

import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "server"))

os.environ.setdefault("NAV_DATA", tempfile.mkdtemp())  # nunca os dados verdadeiros
from app.auth import Pin  # noqa: E402
from app.storage import slug, validate_map  # noqa: E402


class Storage(unittest.TestCase):
    def test_walked_edges_stay_marked(self):
        m = validate_map({"nodes": [{"id": i, "name": i, "x": 0, "z": 0} for i in "abc"], "edges": [["a", "b", "walk"], ["b", "c"], ["a", "c", "x"]]})
        self.assertEqual(m["edges"], [["a", "b", "walk"], ["b", "c"], ["a", "c"]])

    def test_icons_floors_and_marks_survive(self):
        m = validate_map({"nodes": [{"id": "a", "name": "A", "x": 0, "z": 0, "icon": "cup", "moved": True}, {"id": "b", "name": "B", "x": 1, "z": 0, "icon": "<x>"}],
                          "edges": [["a", "b", "hand"]], "floors": [2, 0]})
        self.assertEqual(validate_map(m), m)
        self.assertEqual([n["icon"] for n in m["nodes"]], ["cup", None])
        self.assertEqual((m["nodes"][0]["moved"], m["edges"], m["floors"]), (True, [["a", "b", "hand"]], [0, 2]))
        self.assertEqual(validate_map({"nodes": [], "edges": []})["floors"], [0])

    def test_slug(self):
        self.assertEqual(slug("Casa de Banho"), "casa-de-banho")

    def test_registered_qr_is_preserved_and_cannot_belong_to_two_places(self):
        qr = {"name": "TESTE", "x": 1.1, "z": -2, "facing": 74.2}
        place = {"id": "entrada", "x": 1, "z": -1, "floor": 0, "qr": qr}
        m = {"nodes": [place], "edges": []}
        self.assertEqual(validate_map(validate_map(m))["nodes"][0]["qr"], qr)
        with self.assertRaisesRegex(ValueError, "já pertence"):
            validate_map({**m, "nodes": [place, {**place, "id": "sala"}]})
        with self.assertRaisesRegex(ValueError, "Posição"):
            validate_map({**m, "nodes": [{**place, "qr": {**qr, "x": float("nan")}}]})
        self.assertNotIn("qr", validate_map({**m, "nodes": [{**place, "x": None}]})["nodes"][0])
        self.assertEqual(slug("Átrio 1.º"), "atrio-1-o")

    def test_waypoints_are_never_destinations(self):
        m = validate_map({"nodes": [{"id": "p1", "name": "Passagem", "x": 1, "z": 2, "waypoint": True}], "edges": []})
        self.assertEqual((m["nodes"][0]["waypoint"], m["nodes"][0]["destination"]), (True, False))

    def test_independent_qr_anchors_are_not_graph_nodes_and_survive_save(self):
        legacy = {"name": "QR-01", "x": 1, "z": 2, "facing": 0}
        q = {"name": "QR-02", "x": 4, "z": 5, "facing": 90, "floor": 1}
        node = {"id": "a", "x": 0, "z": 0, "floor": 1, "qr": legacy}
        m = validate_map({"nodes": [node], "edges": [], "qrAnchors": [q, {**q, "name": "QR-03", "placeId": "a"}]})
        self.assertEqual(m["qrAnchors"], [q, {**q, "name": "QR-03", "placeId": "a"}])
        self.assertEqual(validate_map(m), m)
        self.assertEqual(len(m["nodes"]), 1)
        self.assertEqual(m["edges"], [])
        with self.assertRaisesRegex(ValueError, "já pertence"):
            validate_map({**m, "qrAnchors": [{**q, "name": "QR-01"}]})
        with self.assertRaisesRegex(ValueError, "Posição"):
            validate_map({**m, "qrAnchors": [{**q, "z": float("inf")}]})

    def test_bad_edges_are_dropped(self):
        nodes = [{"id": "a"}, {"id": "b"}]
        m = validate_map({"nodes": nodes, "edges": [["a", "b"], ["b", "a"], ["a", "a"], ["a", "nada"]]})
        self.assertEqual(m["edges"], [["a", "b"]])

    def test_floors_only_connect_through_stairs_or_lift(self):
        nodes = [{"id": "a"}, {"id": "b", "floor": 1}, {"id": "e0", "link": "stairs"}, {"id": "e1", "floor": 1, "link": "stairs"}, {"id": "l1", "floor": 1, "link": "lift"}]
        m = validate_map({"nodes": nodes, "edges": [["a", "b"], ["e0", "e1"], ["e0", "l1"], ["b", "e1"]]})
        self.assertEqual(m["edges"], [["e0", "e1"], ["b", "e1"]])
        self.assertEqual(m["nodes"][0]["floor"], 0)  # mapas antigos: piso 0

    def test_invalid_maps(self):
        for bad in ({}, {"nodes": [{"id": "a"}, {"id": "a"}], "edges": []}):
            with self.assertRaises(ValueError):
                validate_map(bad)


class PinTest(unittest.TestCase):
    def setUp(self):
        self.file = Path(tempfile.mkdtemp()) / "pin.json"

    def test_first_pin_is_kept_and_others_refused(self):
        key = Pin(self.file).enter("2468")
        again = Pin(self.file)  # o servidor reiniciou
        self.assertTrue(again.valid(key))
        self.assertEqual(again.enter("2468"), key)
        self.assertNotIn("2468", self.file.read_text())
        for bad in ("1111", "abcd", "24680"):
            self.assertRaises(ValueError, again.enter, bad)

    def test_change(self):
        p = Pin(self.file)
        old = p.enter("2468")
        self.assertRaisesRegex(ValueError, "errado", p.change, "1111", "1357")
        self.assertRaises(ValueError, p.change, "2468", "13")
        self.assertTrue(p.valid(old))  # nada mudou
        new = p.change("2468", "1357")
        self.assertFalse(p.valid(old))  # os outros aparelhos têm de entrar outra vez
        self.assertEqual(Pin(self.file).enter("1357"), new)
        self.assertRaises(ValueError, p.enter, "2468")

    def test_too_many_tries(self):
        p = Pin(self.file)
        p.enter("2468")
        for _ in range(5):
            self.assertRaises(ValueError, p.enter, "0000")
        self.assertRaisesRegex(ValueError, "Espera", p.enter, "2468")

    def test_visitor_can_only_read_and_locate(self):
        p = Pin(self.file)
        key = p.enter("2468")
        for method, path in (("GET", "/api/map"), ("POST", "/api/vps"), ("GET", "/")):
            self.assertTrue(p.allows(method, path, None))
        for method, path in (("PUT", "/api/map"), ("POST", "/api/trails"), ("DELETE", "/api/trails/~a"), ("POST", "/api/recomecar")):
            self.assertFalse(p.allows(method, path, None))
            self.assertFalse(p.allows(method, path, "0" * 64))
            self.assertTrue(p.allows(method, path, key))


if __name__ == "__main__":
    unittest.main()
