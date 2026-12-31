"""QR codes nas paredes: que QR é, e onde está em relação ao telemóvel (passo 1 dos QR codes, 18/12).

O QR é um quadrado de lado conhecido. Os quatro cantos na foto dão a distância (pelo tamanho) e o ângulo (pela deformação).
Visto de frente, uma foto sozinha dá mal o ângulo (no PC: 2 a 4°, com picos de 14°); de lado dá-o bem (menos de 1°). Por isso
juntam-se várias fotos, cada uma com a pose do AR, e usa-se o que já se sabe: a parede é vertical. Ficam 5 incógnitas para
todas as fotos: posição (x, y, z), direção da parede e quanto a folha está torta.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path

import cv2
import numpy as np

from .positioning import GL2CV, rot_y

CODE = re.compile(r"ESTG:([A-Z0-9-]{1,12})")  # até 17 letras cabe no QR mais pequeno (21 quadradinhos): lê-se de mais longe
SIZE = 0.10     # lado do quadrado preto (m), igual em todos: cabem 2 numa folha A4, com a margem branca que o QR precisa
LEANING = 35.0  # graus: mais deitado do que isto, o QR não está numa parede
MAX_RMS = 4.0   # pixels: pior do que isto, as fotos não concordam entre si (o AR saltou, ou o QR mexeu-se)


def make(name: str) -> np.ndarray:
    """O QR de um local, um quadradinho por posição (True = preto), sem margem."""
    if not CODE.fullmatch(f"ESTG:{name}"):
        raise ValueError("O nome do QR só pode ter letras maiúsculas, algarismos e hífen (até 12)")
    p = cv2.QRCodeEncoder.Params()
    p.version, p.correction_level = 1, cv2.QRCODE_ENCODER_CORRECT_LEVEL_M
    img = cv2.QRCodeEncoder.create(p).encode(f"ESTG:{name}") < 128
    ys, xs = np.where(img)
    return img[ys.min():ys.max() + 1, xs.min():xs.max() + 1]


def sheets(names: list[str]) -> str:
    """Folhas A4 para imprimir, com 2 QR codes em cada uma. O nome fica ao lado: por baixo tapava a margem branca do QR."""
    cm, halves = f"{SIZE * 100:g}", []
    for name in names:
        code = make(name)
        squares = "".join(f"M{x} {y}h1v1h-1z" for y, x in zip(*np.where(code)))
        halves.append(f"""<section><svg viewBox="0 0 {len(code)} {len(code)}" shape-rendering="crispEdges"><path d="{squares}"/></svg>
<div><h1 style="font-size: {min(14, 95 / len(name)):.1f}mm">{name}</h1><p>Imprimir a 100%, sem ajustar à página. O quadrado preto tem de medir {cm} cm.</p></div></section>""")
    pages = "".join(f"<main>{''.join(halves[i:i + 2])}</main>" for i in range(0, len(halves), 2))
    title = names[0] if len(names) == 1 else f"{names[0]} a {names[-1]}"
    return f"""<!DOCTYPE html><html lang="pt"><head><meta charset="utf-8"><title>{title}</title><style>
@page {{ size: A4; margin: 0 }} * {{ box-sizing: border-box; margin: 0 }}
body {{ background: #fff; color: #000; font: 4mm/1.4 "Segoe UI", system-ui, sans-serif }}
main {{ width: 210mm; height: 296mm; break-after: page }} main:last-of-type {{ break-after: auto }}
section {{ display: flex; align-items: center; gap: 20mm; height: 148mm; padding-left: 20mm }} section + section {{ border-top: 0.3mm dashed #999 }}
svg {{ flex: none; width: {cm}cm; height: {cm}cm }} section div {{ width: 60mm }} h1 {{ margin-bottom: 4mm; line-height: 1.1; white-space: nowrap }}
button {{ position: fixed; right: 16px; bottom: 16px; padding: 14px 24px; border: 0; border-radius: 16px; background: #0c0904; color: #fff; font: 600 17px system-ui }}
@media screen {{ main {{ border-bottom: 1px solid #ccc }} }} @media print {{ button {{ display: none }} }}</style></head>
<body>{pages}<button onclick="print()">Imprimir</button></body></html>"""


def numbered(n: int) -> str:
    return f"QR-{n:02d}"


class Numbers:
    """Os números já dados a QR codes. Só anda para a frente, e fica fora do mapa: recomeçar o mapa ou repor uma cópia não
    pode voltar a dar um número que já está colado numa parede."""

    def __init__(self, file: Path):
        self.file, self.lock = file, threading.Lock()

    @property
    def next(self) -> int:
        return int(json.loads(self.file.read_text())["next"]) if self.file.exists() else 1

    def take(self, count: int) -> tuple[int, int]:
        with self.lock:  # dois pedidos ao mesmo tempo nunca recebem os mesmos
            first = self.next
            tmp = self.file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"next": first + count}))
            tmp.replace(self.file)
        return first, first + count - 1


# (ampliar a foto, leitor), por ordem. O Aruco é mais rápido; o outro apanha alguns que ele falha. Com o QR de 10 cm, ampliar para o
# dobro lê muito mais de longe ou de lado (PC, 18/12: a 1,4 m de frente 10 em 12 fotos em vez de 2)
TRIES = [(1, cv2.QRCodeDetectorAruco), (2, cv2.QRCodeDetectorAruco), (2, cv2.QRCodeDetector)]


def _upright(img: np.ndarray, uv: np.ndarray, name: str) -> np.ndarray | None:
    """Os cantos pela ordem certa, comparando o que se vê com o desenho verdadeiro. None se está espelhado: o OpenCV também
    lê um QR ao espelho, e a posição sairia ao contrário."""
    code = make(name)
    n, best = len(code), (0.0, None)
    for mirrored in (False, True):
        for k in range(4):
            c = np.roll(uv[::-1] if mirrored else uv, k, axis=0)
            to = np.array([[0, 0], [n, 0], [n, n], [0, n]], np.float32) * 8
            flat = cv2.warpPerspective(img, cv2.getPerspectiveTransform(c.astype(np.float32), to), (n * 8, n * 8))
            cells = cv2.resize(flat, (n, n), interpolation=cv2.INTER_AREA).astype(float)
            same = ((cells < (cells[code].mean() + cells[~code].mean()) / 2) == code).mean()
            if same > best[0]:
                best = (same, None if mirrored else c)
    return best[1] if best[0] > 0.85 else None


def _fit(img: np.ndarray, uv: np.ndarray, name: str) -> np.ndarray:
    """Cantos mais certos: ajusta o desenho inteiro do QR à foto. O leitor adivinha o canto de baixo à direita, que muitas
    vezes é branco (1,7 px de erro, contra 0,6 a 0,9 nos outros), e o ângulo da parede saía até 2,5° ao lado (PC, 18/12)."""
    cell, edge = 8, 2
    code = np.pad(np.where(make(name), 0, 255).astype(np.uint8), edge, constant_values=255)
    drawn = cv2.GaussianBlur(cv2.resize(code, None, fx=cell, fy=cell, interpolation=cv2.INTER_NEAREST), (0, 0), 1.2)
    a, b = edge * cell - 0.5, (len(code) - edge) * cell - 0.5
    box = np.array([[a, a], [b, a], [b, b], [a, b]], np.float32)
    start = cv2.getPerspectiveTransform(box, uv.astype(np.float32)).astype(np.float32)
    stop = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 30, 1e-5)
    try:
        _, H = cv2.findTransformECC(drawn, img, start, cv2.MOTION_HOMOGRAPHY, stop, None, 3)
        better = cv2.perspectiveTransform(box[None], H)[0].astype(np.float64)
    except cv2.error:
        return uv
    side = np.linalg.norm(uv - np.roll(uv, 1, axis=0), axis=1).mean()
    return better if np.linalg.norm(better - uv, axis=1).max() < side / 10 else uv  # fugiu: ficam os do leitor


def read(img: np.ndarray) -> tuple[str, np.ndarray, bool] | None:
    """(nome, cantos na foto, foto virada ao contrário?). Cantos: cima-esquerda, cima-direita, baixo-direita, baixo-esquerda."""
    for flip in (False, True):  # a imagem da câmara pode vir de pernas para o ar, conforme o browser (ver positioning.py)
        view = np.ascontiguousarray(img[::-1]) if flip else img
        for zoom, reader in TRIES:
            big = view if zoom == 1 else cv2.resize(view, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
            try:
                text, pts, _ = reader().detectAndDecode(big)
            except cv2.error:
                continue
            m = CODE.fullmatch(text or "")
            if not m or pts is None:
                continue
            uv = _upright(view, (np.asarray(pts, np.float64).reshape(4, 2) + 0.5) / zoom - 0.5, m[1])
            if uv is not None:
                return m[1], _fit(view, uv, m[1]), flip
    return None


class Look:
    """Uma foto em que se viu o QR: os cantos e a câmara."""

    def __init__(self, d: dict):
        self.uv = np.array(d["uv"], np.float64).reshape(4, 2)
        self.K = np.array([[d["fx"], 0, d["cx"]], [0, d["fy"], d["cy"]], [0, 0, 1]], np.float64)
        M = np.array(d["m"], np.float64).reshape(4, 4).T
        if not all(np.isfinite(v).all() for v in (self.uv, self.K, M)) or min(d["fx"], d["fy"]) <= 0:
            raise ValueError("números inválidos")
        self.R, self.C = M[:3, :3] @ GL2CV, M[:3, 3]


def _corners(h: float) -> np.ndarray:
    return np.array([[-h, h, 0], [h, h, 0], [h, -h, 0], [-h, -h, 0]], np.float64)


def _wall(v: np.ndarray) -> np.ndarray:
    """Eixos do QR no mundo (direita, cima, para fora da parede). v[3]: direção da parede; v[4]: folha torta."""
    c, s = np.cos(v[4]), np.sin(v[4])
    return rot_y(v[3]) @ np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def _errors(v: np.ndarray, looks: list[Look], obj: np.ndarray) -> np.ndarray:
    X, out = obj @ _wall(v).T + v[:3], []
    for k in looks:
        p = (X - k.C) @ k.R
        q = p @ k.K.T
        out.append(np.where(p[:, 2:] > 0.05, q[:, :2] / np.maximum(q[:, 2:], 1e-6) - k.uv, 1e3))
    return np.concatenate(out).ravel()


def _cost(v: np.ndarray, looks: list[Look], obj: np.ndarray) -> float:
    e = np.abs(_errors(v, looks, obj))
    return float(np.where(e < 1.5, e * e / 2, 1.5 * e - 1.125).sum())  # um canto muito mal lido pesa menos (Huber)


def _refine(v: np.ndarray, looks: list[Look], obj: np.ndarray) -> tuple[float, np.ndarray, np.ndarray]:
    H, best, lam = np.eye(5), _cost(v, looks, obj), 1e-3
    for _ in range(30):
        e = _errors(v, looks, obj)
        J = np.stack([(_errors(v + d, looks, obj) - _errors(v - d, looks, obj)) / 2e-5 for d in np.eye(5) * 1e-5], 1)
        w = np.minimum(1, 1.5 / np.maximum(np.abs(e), 1e-9))[:, None]
        H = J.T @ (w * J)
        step = np.linalg.solve(H + lam * np.diag(np.diag(H) + 1e-9), -J.T @ (w[:, 0] * e))
        now = _cost(v + step, looks, obj)
        if now < best:
            small, v, best, lam = best - now < 1e-6, v + step, now, lam / 5
            if small:
                break
        else:
            lam *= 10
            if lam > 1e6:
                break
    return best, v, H


def place(looks: list[Look], size: float = SIZE) -> dict | None:
    """Onde está o QR, com todas as fotos juntas. A última é a de agora. None se não dá para confiar."""
    obj, starts = _corners(size / 2), []
    for k in looks:  # cada foto propõe um começo, e cada uma tem duas hipóteses (o quadrado visto de frente é ambíguo)
        n, rvs, tvs, _ = cv2.solvePnPGeneric(obj, k.uv, k.K, None, flags=cv2.SOLVEPNP_IPPE_SQUARE)
        for rv, tv in zip(rvs[:n], tvs[:n]):
            W, at = k.R @ cv2.Rodrigues(rv)[0], k.R @ tv.ravel() + k.C
            lean = abs(np.degrees(np.arcsin(np.clip(W[1, 2], -1, 1))))
            if lean > LEANING:
                continue
            yaw = np.arctan2(W[0, 2], W[2, 2])
            roll = np.arctan2(W[1, 0], (rot_y(yaw).T @ W[:, 0])[0])
            starts.append(np.r_[at, yaw, roll])
    if not starts:
        return None
    starts.sort(key=lambda v: _cost(v, looks, obj))  # afinar todos demorava 0,4 s com 12 fotos
    _, v, H = min((_refine(v, looks, obj) for v in starts[:3]), key=lambda r: r[0])
    e = _errors(v, looks, obj)
    rms = float(np.sqrt(np.mean(e ** 2)))
    if rms > MAX_RMS:
        return None
    # incerteza do ângulo: com o erro que se vê nas fotos, e nunca menos de meio pixel
    sure = np.sqrt(np.linalg.pinv(H)[3, 3]) * max(0.5, rms)
    d = rot_y(v[3]).T @ (looks[-1].C - v[:3])  # o telemóvel visto do QR: direita, cima, para fora da parede
    return {"distance": round(float(np.linalg.norm(d)), 3), "front": round(float(d[2]), 3), "side": round(float(d[0]), 3),
            "angle": round(float(np.degrees(np.arctan2(d[0], d[2]))), 1), "error": round(float(np.degrees(sure)), 1),
            "pos": {"x": round(float(v[0]), 3), "y": round(float(v[1]), 3), "z": round(float(v[2]), 3)},
            "facing": round(float(np.degrees(v[3])), 1), "roll": round(float(np.degrees(v[4])), 1),
            "size": size, "rms": round(rms, 2), "photos": len(looks)}
