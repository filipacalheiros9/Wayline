"""Reconhecer pela estrutura: a segunda tentativa, para quando a divisão mudou.

O método rápido (positioning.py) compara manchas pequenas da imagem e perde-se quando mudam a luz, o ângulo, a roupa ou os
móveis. Aqui um modelo treinado para comparar duas fotos (EfficientLoFTR) encontra o que ficou no sítio: caixilhos, gavetas,
ombreiras, rodapés.

1. Cada foto nova é comparada com as gravadas por uma "impressão digital" (DINOv2): ficam as mais parecidas.
2. O EfficientLoFTR liga os mesmos pontos nas duas fotos.
3. A distância a cada ponto da foto gravada já se conhece (walls.py), por isso cada ligação dá um ponto 3D no mapa.
4. A posição calcula-se como no método rápido, com todas as fotos ao mesmo tempo.

Aprende sozinha (learn): quando o telemóvel já sabe onde está (reconheceu há pouco e o AR não se perdeu), as fotos que não
se parecem com nenhuma guardada ficam como mais uma vista do local: de dia, de noite, com a cama mudada. Só depois de
as partes que não mudaram confirmarem a posição. Ficam à parte das gravações, no máximo LEARNED_MAX por local, e sai
primeiro a que há mais tempo não ajuda a reconhecer.

Demora cerca de 6 segundos na GTX 1650. Os modelos ficam carregados enquanto o servidor está ligado (ver warm_up):
com o das paredes, são 1,35 GB na placa gráfica.
"""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import torch

from .positioning import VPS, Frame, decode, halves, project, rot_y, solve

MATCHER, LOOKS = "zju-community/efficientloftr", "facebook/dinov2-small"
EACH, PAIRS = 4, 24       # fotos gravadas a comparar por cada foto nova, e no total
ALIKE = 0.6               # foto nova que não se parece com nenhuma gravada (ex.: encandeada pelo sol): não gasta comparações
LEAST, SHARE = 100, 0.1   # detalhes certos para acreditar, e que parte são do total
NEAR = 5.0                # para lá disto a distância estimada não é de fiar (m)
ERROR_PX = 12.0           # a distância é uma estimativa: aceita mais erro do que o método rápido
NEW = 0.9                 # parecença a partir da qual uma foto já não traz nada de novo
LEARNED_MAX = 40          # vistas aprendidas por local
CHECK = 40, 0.3, 4.0      # para aprender: detalhes certos, e o máximo que a posição e a direção podem diferir das do telemóvel
OWN = 15                  # detalhes certos numa foto para se lhe conseguir medir as distâncias
MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)


def half_precision() -> bool:
    """Meia precisão no EfficientLoFTR: numa T4 passou de 4,8 para 2,6 s por pedido, e até acertou mais (Kaggle, 15/12).
    As GTX (a GTX 1650 deste PC) não têm núcleos para isso: lá fica como estava. NAV_HALF=1/0 força."""
    v = os.environ.get("NAV_HALF", "auto")
    if v in ("0", "1"):
        return v == "1"
    return torch.cuda.is_available() and "GTX" not in torch.cuda.get_device_name(0)


HALF = half_precision()


def tidy():
    """Devolve a memória que o PyTorch guarda depois de um trabalho pesado. Os modelos ficam; só sai a cache, que de outro
    modo fica no tamanho do maior pico (medido: 0,25 GB usados, 1,2 GB guardados logo ao arrancar, e o Docker chegou a 2,9 GB)."""
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def sure(r: dict | None) -> bool:
    return bool(r) and r["inliers"] >= LEAST and r["frames"] >= 3 and r["inliers"] >= SHARE * r["matches"]


class Structure:
    def __init__(self, photos: Path, learned: Path | None = None):
        """photos: pasta das gravações, com as fotos e o que se calculou delas (estrutura.npz, ver save).
        learned: pasta das vistas aprendidas (uma pasta por local); sem ela não aprende."""
        self.photos, self.learned, self.device = photos, learned, "cuda" if torch.cuda.is_available() else "cpu"
        self.lock, self.models, self.seen = threading.Lock(), None, {}

    # ---------- modelos ----------
    def _load(self):
        if self.models is None:
            from transformers import AutoImageProcessor, AutoModel, AutoModelForKeypointMatching

            def get(cls, name, **k):
                try:
                    return cls.from_pretrained(name, local_files_only=True, **k)
                except OSError:
                    print(f"A descarregar {name} (só na primeira vez)...", flush=True)
                    return cls.from_pretrained(name, **k)
            self.models = (get(AutoModelForKeypointMatching, MATCHER).to(self.device).eval(),
                           get(AutoImageProcessor, MATCHER, size={"height": 640, "width": 320}), get(AutoModel, LOOKS).to(self.device).eval())
        return self.models

    def warm_up(self):
        """Carrega os modelos e faz uma comparação a fingir: a primeira é sempre a mais lenta."""
        blank = np.random.default_rng(0).integers(0, 255, (640, 295, 3)).astype(np.uint8)
        with self.lock:
            self._looks([blank])
            self._match(blank, blank)
            tidy()

    @torch.inference_mode()
    def _looks(self, images: list[np.ndarray]) -> np.ndarray:
        net, out = self._load()[2], []
        for i in range(0, len(images), 8):
            x = np.stack([(cv2.cvtColor(cv2.resize(m, (140, 308), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB).astype(np.float32) / 255 - MEAN) / STD for m in images[i:i + 8]])
            h = net(pixel_values=torch.from_numpy(x.transpose(0, 3, 1, 2)).to(self.device)).last_hidden_state
            unit = torch.nn.functional.normalize
            out.append(unit(torch.cat([unit(h[:, 0], dim=1), unit(h[:, 1:].clamp(min=1e-6).pow(3).mean(1).pow(1 / 3), dim=1)], 1), dim=1).cpu().numpy())
        return np.concatenate(out).astype(np.float32)

    @torch.inference_mode()
    def _match(self, a: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
        """Os mesmos pontos nas duas fotos (pixels), confirmados pela geometria."""
        net, prepare, _ = self._load()
        rgb = [[cv2.cvtColor(i, cv2.COLOR_BGR2RGB) for i in (a, b)]]
        x = prepare(rgb, return_tensors="pt").to(self.device)
        with torch.autocast("cuda", dtype=torch.float16, enabled=HALF):
            out = net(**x)
        m = prepare.post_process_keypoint_matching(out, [[a.shape[:2], b.shape[:2]]], threshold=0.2)[0]
        p, q = (m[k].cpu().numpy().astype(np.float64) for k in ("keypoints0", "keypoints1"))
        if len(p) < 15:
            return None
        _, ok = cv2.findFundamentalMat(p, q, cv2.USAC_MAGSAC, 1.5, 0.999, 5000)
        return None if ok is None or ok.sum() < 25 else (p[ok.ravel() > 0], q[ok.ravel() > 0])

    # ---------- o que se guarda de cada gravação ----------
    def save(self, folder: Path, views: list[dict]):
        """views: as fotos com a distância de cada pixel (Walls.views). Guarda-a pequena, com a impressão digital."""
        images = [cv2.imread(str(self.photos / folder.name / f"{v['i']:03d}.jpg")) for v in views]
        with self.lock:
            looks = self._looks(images) if images else np.zeros((0, 768), np.float32)
        z = np.array([cv2.resize(v["z"].astype(np.float32), (98, 214), interpolation=cv2.INTER_NEAREST) for v in views], np.float16).reshape(-1, 214, 98)
        tmp = folder / "estrutura.tmp.npz"
        np.savez_compressed(tmp, i=np.array([v["i"] for v in views], int), z=z, looks=looks.astype(np.float16))
        tmp.replace(folder / "estrutura.npz")

    def _recording(self, source: VPS, name: str) -> dict | None:
        """Fotos, distâncias e poses de uma gravação, na versão do mapa que source usa."""
        f, poses = self.photos / name / "estrutura.npz", source.root / name / "meta.json"
        if not f.exists() or not poses.exists():
            return None
        key = (str(source.root), name, f.stat().st_mtime_ns, poses.stat().st_mtime_ns)
        if self.seen.get((str(source.root), name), {}).get("key") != key:
            with np.load(f) as z:
                data = {k: z[k] for k in z.files}
            self.seen[str(source.root), name] = {**data, "key": key, "looks": data["looks"].astype(np.float32),
                                                 "meta": json.loads(poses.read_text()), "dir": self.photos / name}
        return self.seen[str(source.root), name]

    # ---------- vistas aprendidas ----------
    def _index(self, place: str) -> list[dict]:
        f = self.learned / place / "vistas.json" if self.learned else None
        return json.loads(f.read_text()) if f and f.exists() else []

    def _learned(self, place: str) -> dict | None:
        """As vistas aprendidas de um local, no mesmo formato de uma gravação."""
        f = self.learned / place / "vistas.json" if self.learned else None
        if not f or not f.exists():
            return None
        key = f.stat().st_mtime_ns
        if self.seen.get(("+", place), {}).get("key") != key:
            views = self._index(place)
            if not views:
                return None
            data = []
            for v in views:
                with np.load(self.learned / place / f"{v['n']:03d}.npz") as z:
                    data.append({k: z[k] for k in z.files})
            self.seen["+", place] = {"key": key, "i": np.array([v["n"] for v in views]), "z": np.stack([d["z"] for d in data]),
                                     "looks": np.stack([d["looks"] for d in data]).astype(np.float32),
                                     "meta": {v["n"]: v["meta"] for v in views}, "dir": self.learned / place}
        return self.seen["+", place]

    def _records(self, source: VPS, order: list[str]) -> dict[str, dict]:
        """Gravações dos locais pedidos e, a seguir a cada uma, o que se aprendeu desse local (nome + "+")."""
        out = {}
        for k in order:
            if (r := self._recording(source, k)) and len(r["i"]):
                out[k] = r
            if (r := self._learned(k)) is not None:
                out[k + "+"] = r
        return out

    def _write(self, place: str, views: list[dict]):
        f = self.learned / place / "vistas.json"
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(views))
        tmp.replace(f)

    def forget(self, place: str | None = None):
        """Esquece o que se aprendeu de um local (gravou-se de novo) ou de todos (recomeçar o mapa)."""
        if self.learned:
            shutil.rmtree(self.learned / place if place else self.learned, ignore_errors=True)

    # ---------- onde estou ----------
    def _evidence(self, source: VPS, images: list[np.ndarray], recs: dict[str, dict]) -> tuple[np.ndarray, list[list]]:
        """Liga cada foto nova às gravadas mais parecidas. Devolve a parecença e, por foto, (pontos 3D, pixels, gravação, foto)."""
        names = [(k, n) for k, r in recs.items() for n in range(len(r["i"]))]
        alike = self._looks(images) @ np.concatenate([r["looks"] for r in recs.values()]).T
        tries = []
        for a, row in enumerate(alike):
            if row.max() < ALIKE:
                continue
            kept: list[tuple[str, int]] = []
            for j in np.argsort(-row):
                k, n = names[j]
                if all(k != k2 or abs(n - n2) > 1 for k2, n2 in kept):  # a foto do lado pouco acrescenta
                    tries.append((len(kept) > 0, -row[j], a, k, n))
                    kept.append((k, n))
                    if len(kept) == EACH:
                        break
        points: list[list] = [[] for _ in images]
        # primeiro a mais parecida de cada foto; o resto das comparações vai para os pares mais parecidos, seja de que foto for
        for _, _, a, k, n in sorted(tries)[:PAIRS]:
            r = recs[k]
            i = int(r["i"][n])
            old = cv2.imread(str(r["dir"] / f"{i:03d}.jpg"))
            if old is None:
                continue
            old = np.ascontiguousarray(old[::-1]) if source.flip else old
            found = self._match(images[a], old)
            if not found:
                continue
            new, seen = found
            g = Frame(old[..., 0], r["meta"][i], False, features=False)
            h, w = r["z"].shape[1:]
            at = np.clip((seen / [old.shape[1] / w, old.shape[0] / h]).astype(int), 0, [w - 1, h - 1])
            d = r["z"][n][at[:, 1], at[:, 0]].astype(np.float64)
            X = np.c_[(seen[:, 0] - g.K[0, 2]) / g.K[0, 0] * d, (seen[:, 1] - g.K[1, 2]) / g.K[1, 1] * d, d] @ g.R_wc.T + g.C
            points[a].append((X[d < NEAR], new[d < NEAR], k, i))
        return alike, points

    @staticmethod
    def _obs(points: list[list]) -> list[tuple[np.ndarray, np.ndarray]]:
        return [(np.concatenate([x for x, *_ in p]), np.concatenate([u for _, u, *_ in p])) if p else (np.zeros((0, 3)), np.zeros((0, 2))) for p in points]

    def _decode(self, source: VPS, photos: list[bytes]) -> list[np.ndarray]:
        images = [cv2.imdecode(np.frombuffer(b, np.uint8), cv2.IMREAD_COLOR) for b in photos]
        return [np.ascontiguousarray(i[::-1]) if source.flip else i for i in images]

    def locate(self, source: VPS, photos: list[bytes], metas: list[dict], order: list[str]) -> dict | None:
        """O mesmo formato de resposta de VPS.locate, ou None se não houver certeza."""
        try:
            return self._locate(source, photos, metas, order)
        finally:
            tidy()

    def _locate(self, source: VPS, photos: list[bytes], metas: list[dict], order: list[str]) -> dict | None:
        with self.lock:
            recs = self._records(source, order)
            if not recs:
                return None
            alike, points = self._evidence(source, self._decode(source, photos), recs)
            frames = [Frame(decode(b), m, source.flip, features=False) for b, m in zip(photos, metas)]
            obs = self._obs(points)
            r = solve(frames, obs, ERROR_PX)
            if not sure(r):
                return None
            confirmed = halves(frames, obs, r, ERROR_PX, LEAST // 2)
            votes: dict[str, int] = {}
            helped: dict[str, set] = {}
            for p in points:
                for x, _, k, i in p:
                    votes[k.rstrip("+")] = votes.get(k.rstrip("+"), 0) + len(x)
                    if k.endswith("+") and len(x):
                        helped.setdefault(k[:-1], set()).add(i)
            for place, used in helped.items():  # as vistas aprendidas que ajudaram ficam mais tempo
                views = self._index(place)
                for v in views:
                    if v["n"] in used:
                        v["used"] = time.time()
                self._write(place, views)
            return {**source.answer(r, frames, max(votes, key=votes.get)), "ok": True, "kind": "full", "reason": "", "method": "estrutura",
                    "confirmed": confirmed}

    # ---------- aprender ----------
    def learn(self, source: VPS, photos: list[bytes], metas: list[dict], order: list[str], depth) -> str:
        """metas: as poses das fotos já no mapa, como o telemóvel as julga saber. Guarda as fotos novas que as partes que não
        mudaram confirmam. Devolve o que fez, para o registo."""
        if not self.learned:
            return "sem pasta"
        try:
            return self._learn(source, photos, metas, order, depth)
        finally:
            tidy()

    def _learn(self, source: VPS, photos: list[bytes], metas: list[dict], order: list[str], depth) -> str:
        with self.lock:
            recs = self._records(source, order)
            if not recs:
                return "nada gravado por perto"
            images = self._decode(source, photos)
            alike, points = self._evidence(source, images, recs)
            novel = [a for a in range(len(images)) if alike[a].max() < NEW]
            if not novel:
                return "nada de novo"
            frames = [Frame(decode(b), m, source.flip, features=False) for b, m in zip(photos, metas)]
            obs = self._obs(points)
            r = solve(frames, obs, ERROR_PX)
            if r is None:
                return "sem confirmação"
            # o telemóvel tem razão se a correção for pequena: as poses já estão no mapa, devia dar rodar 0 e mover 0 (só a altura muda)
            R, T = rot_y(r["phi"]), r["T"]
            c = np.mean([f.C for f in frames], 0)
            moved = np.hypot(*((R.T @ (c - T)) - c)[[0, 2]])
            turn = (np.degrees(r["phi"]) + 180) % 360 - 180
            if r["inliers"] < CHECK[0] or moved > CHECK[1] or abs(turn) > CHECK[2]:
                return f"não confirmou ({r['inliers']} detalhes, {moved:.2f} m, {turn:.1f}°)"
            W = np.eye(4)
            W[:3, :3], W[:3, 3] = R.T, -R.T @ T  # do "telemóvel" para o mapa, já acertado (também em altura)
            kept = []
            for a in novel:
                X, uv = obs[a]
                if len(X) < OWN:
                    continue
                p, _ = project(frames[a].P, X @ R.T + T)
                ok = np.linalg.norm(p - uv, axis=1) < ERROR_PX
                meta = {**metas[a], "m": (W @ np.array(metas[a]["m"], float).reshape(4, 4).T).T.ravel().tolist()}
                g = Frame(decode(photos[a]), meta, source.flip, features=False)
                z = ((X[ok] - g.C) @ g.R_wc)[:, 2]
                if ok.sum() < OWN or (z < 0.2).any():
                    continue
                img = images[a]
                turned = g.R[1, 1] > 0  # telemóvel ao contrário: o modelo precisa da foto direita
                d = depth(np.ascontiguousarray(img[::-1, ::-1]) if turned else img)
                d = np.ascontiguousarray(d[::-1, ::-1]) if turned else d
                at = np.clip((uv[ok] / [img.shape[1] / d.shape[1], img.shape[0] / d.shape[0]]).astype(int), 0, [d.shape[1] - 1, d.shape[0] - 1])
                from .walls import fit_scale
                s = fit_scale(d[at[:, 1], at[:, 0]], z)
                if s is None:
                    continue
                dist = 1 / np.maximum(s[0] * d + s[1], 1 / 12)
                votes: dict[str, int] = {}
                for x, _, k, _ in points[a]:
                    votes[k.rstrip("+")] = votes.get(k.rstrip("+"), 0) + len(x)
                kept.append(self._keep(max(votes, key=votes.get), photos[a], meta, dist, alike[a].max(), self._looks([img])[0]))
            return f"aprendeu {len(kept)}: {', '.join(kept)}" if kept else "nenhuma foto com detalhes certos que chegassem"

    def _keep(self, place: str, photo: bytes, meta: dict, dist: np.ndarray, alike: float, looks: np.ndarray) -> str:
        folder = self.learned / place
        folder.mkdir(parents=True, exist_ok=True)
        views = self._index(place)
        n = max([v["n"] for v in views], default=-1) + 1
        (folder / f"{n:03d}.jpg").write_bytes(photo)
        z = cv2.resize(dist.astype(np.float32), (98, 214), interpolation=cv2.INTER_NEAREST).astype(np.float16)
        np.savez(folder / f"{n:03d}.npz", z=z, looks=looks.astype(np.float16))
        views.append({"n": n, "meta": meta, "t": time.time(), "used": 0, "alike": round(float(alike), 2)})
        while len(views) > LEARNED_MAX:  # sai a que há mais tempo não ajuda
            old = min(views, key=lambda v: max(v["t"], v["used"]))
            views.remove(old)
            for ext in ("jpg", "npz"):
                (folder / f"{old['n']:03d}.{ext}").unlink(missing_ok=True)
        self._write(place, views)
        return f"{place}#{n}"
