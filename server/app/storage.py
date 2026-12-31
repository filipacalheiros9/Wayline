"""Mapa (map.json) e cópias de segurança em disco."""

from __future__ import annotations

import json
import math
import re
import shutil
import time
import unicodedata

from .config import BACKUPS, CLOUDS, MAP_FILE


def slug(name: str) -> str:
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    s = re.sub(r"[^a-zA-Z0-9]+", "-", s).strip("-").lower()
    return s or "local"


def load_map() -> dict:
    if MAP_FILE.exists():
        return validate_map(json.loads(MAP_FILE.read_text(encoding="utf-8")))  # completa mapas de versões antigas
    return {"nodes": [], "edges": [], "floors": [0]}


def save_map(m: dict):
    """De uma só vez: escreve ao lado e troca. Quem lê ao mesmo tempo (o encaixe, noutro fio) nunca apanha o mapa a meio
    (16/12: apanhou, deu JSONDecodeError e o encaixe parou)."""
    tmp = MAP_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(m, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(MAP_FILE)


def validate_map(m: dict) -> dict:
    if not isinstance(m, dict) or not isinstance(m.get("nodes"), list) or not isinstance(m.get("edges"), list):
        raise ValueError("Mapa inválido: precisa de 'nodes' e 'edges'.")
    ids, codes = set(), set()
    nodes = []

    def valid_qr(mark):
        if not isinstance(mark, dict) or not isinstance(mark.get("name"), str) or not re.fullmatch(r"[A-Z0-9-]{1,12}", mark["name"]):
            raise ValueError("Código QR inválido")
        code = mark["name"]
        if code in codes:
            raise ValueError(f"O QR {code} já pertence a outro local ou caminho")
        try:
            values = [float(mark[k]) for k in ("x", "z", "facing")]
        except (KeyError, TypeError, ValueError, OverflowError) as e:
            raise ValueError("Posição do QR inválida") from e
        if not all(map(math.isfinite, values)):
            raise ValueError("Posição do QR inválida")
        codes.add(code)
        return {"name": code, **{k: round(v, 3) for k, v in zip(("x", "z", "facing"), values)}}

    for n in m["nodes"]:
        nid = str(n.get("id") or slug(str(n.get("name", ""))))
        if nid in ids:
            raise ValueError(f"Id repetido: {nid}")
        ids.add(nid)
        x, z = n.get("x"), n.get("z")
        nodes.append({
            "id": nid,
            "name": str(n.get("name") or nid),
            "x": None if x is None else round(float(x), 3),
            "z": None if z is None else round(float(z), 3),
            "floor": int(n.get("floor") or 0),
            "link": n.get("link") if n.get("link") in ("stairs", "lift") else None,  # liga pisos: escadas ou elevador
            "destination": bool(n.get("destination", True)) and not n.get("waypoint"),
            "waypoint": bool(n.get("waypoint", False)),  # ponto de passagem automático (sem nome)
            "icon": n["icon"] if re.fullmatch(r"[a-z]{1,20}", str(n.get("icon") or "")) else None,  # None = automático
            # mudou de sítio à mão depois de varrido: os pontos 3D ficaram onde estavam, por isso deixam de contar
            "moved": bool(n.get("moved", False)),
        })
        mark = n.get("qr")
        if mark is not None and x is not None and z is not None and not n.get("waypoint"):
            nodes[-1]["qr"] = valid_qr(mark)
    edges = []
    seen = set()
    by_id = {n["id"]: n for n in nodes}

    def can_link(a: dict, b: dict) -> bool:  # entre pisos, só escadas com escadas e elevador com elevador
        return a["floor"] == b["floor"] or (a["link"] is not None and a["link"] == b["link"])

    for e in m["edges"]:
        a, b = str(e[0]), str(e[1])
        key = tuple(sorted((a, b)))
        if a != b and a in ids and b in ids and key not in seen and can_link(by_id[a], by_id[b]):
            seen.add(key)
            # "walk": gravado a andar (os pontos de passagem só nascem assim)
            mark = e[2] if len(e) > 2 and e[2] in ("walk", "hand") else None  # "hand": desenhado à mão no mapa
            mark = mark or ("walk" if by_id[a]["waypoint"] or by_id[b]["waypoint"] else None)
            edges.append([a, b, mark] if mark else [a, b])
    anchors = []
    if not isinstance(m.get("qrAnchors", []), list):
        raise ValueError("Lista de QR inválida")
    for mark in m.get("qrAnchors", []):
        q = valid_qr(mark)
        try:
            q["floor"] = int(mark["floor"])
        except (KeyError, TypeError, ValueError, OverflowError) as e:
            raise ValueError("Piso do QR inválido") from e
        place = by_id.get(str(mark.get("placeId")))
        if place and place["floor"] == q["floor"] and place["x"] is not None and not place["waypoint"] and not place["moved"]:
            q["placeId"] = place["id"]
        anchors.append(q)
    # um piso acabado de criar ainda não tem locais
    floors = sorted({int(f) for f in m.get("floors") or []} | {n["floor"] for n in nodes if n["x"] is not None} | {q["floor"] for q in anchors})
    return {"nodes": nodes, "edges": edges, "floors": floors or [0], "qrAnchors": anchors}


# ---------------- cópias ----------------
DATASETS = {"map.json": MAP_FILE, "clouds": CLOUDS}


def backup() -> str:
    """Copia tudo para backups/copia-<data>. Devolve o nome."""
    name = time.strftime("copia-%Y%m%d-%H%M%S")
    folder = BACKUPS / name
    folder.mkdir()
    for item, src in DATASETS.items():
        if src.is_dir():
            shutil.copytree(src, folder / item)
        elif src.exists():
            shutil.copy(src, folder / item)
    return name


def backups() -> list[dict]:
    out = []
    for d in sorted(BACKUPS.glob("copia-*"), reverse=True):
        f = d / "map.json"
        nodes = json.loads(f.read_text(encoding="utf-8"))["nodes"] if f.exists() else []
        out.append({"name": d.name, "date": time.strftime("%Y-%m-%dT%H:%M", time.strptime(d.name, "copia-%Y%m%d-%H%M%S")),
                    "places": sum(not n.get("waypoint") for n in nodes)})
    return out


def restore(name: str):
    folder = next((d for d in BACKUPS.glob("copia-*") if d.name == name), None)
    if folder is None:
        raise ValueError("Esta cópia não existe")
    for item, dst in DATASETS.items():
        if dst.is_dir():
            shutil.rmtree(dst)
            shutil.copytree(folder / item, dst) if (folder / item).exists() else dst.mkdir()
        elif (folder / item).exists():
            shutil.copy(folder / item, dst)
        elif dst.exists():
            dst.unlink()


def positioned_ids(m: dict) -> set[str]:
    return {n["id"] for n in m["nodes"] if n["x"] is not None}
