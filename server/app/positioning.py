"""Localização visual com pose (VPS).

Mapear:  várias fotos de um local, cada uma com a pose exata do AR. Os mesmos pontos (SIFT) vistos de
         sítios diferentes são triangulados -> nuvem de pontos 3D com descritores, em coordenadas do mapa.
Navegar: 3 ou mais fotos novas, com a pose na sessão AR do visitante. Encontram-se os mesmos pontos e
         calcula-se a rotação (em torno da vertical) + posição que encaixa a sessão no mapa.
         As duas sessões sabem onde é "para baixo", por isso só há 4 incógnitas: rotação, x, y, z.

Há dois tipos de nuvem: a de um local varrido (chave = id do local) e a de um troço de caminho, com fotos tiradas
a andar (chave "~..."), que guarda também o piso, o centro e a direção em que se andou.
"""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

import cv2
import numpy as np
import torch

GL2CV = np.diag([1.0, -1.0, -1.0])  # WebXR: câmara olha para -z, y para cima; OpenCV: +z, y para baixo
MIN_INLIERS = 30
REPROJ_PX = 4.0
CANDIDATES = 8  # nuvens em que se faz a conta completa, depois da triagem
MAX_SIGMA = 0.08  # incerteza máxima da posição (m): só com coisas ao longe, muitos pontos concordam numa posição errada


def rot_y(a: float) -> np.ndarray:
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


class Frame:
    """Uma foto: pontos característicos + intrínsecos + pose (câmara -> mundo)."""

    def __init__(self, img: np.ndarray, meta: dict, flip: bool = False, features: bool = True):
        if flip:
            img = img[::-1]
        kps, desc = [], None
        if features:
            clahe = cv2.createCLAHE(2.0, (8, 8))  # atenua diferenças de luz
            kps, desc = cv2.SIFT_create(1800, contrastThreshold=0.02).detectAndCompute(clahe.apply(img.copy()), None)
        self.uv = np.array([k.pt for k in kps], np.float64).reshape(-1, 2)
        if desc is None:
            desc = np.zeros((0, 128), np.float32)
        desc = desc / (desc.sum(1, keepdims=True) + 1e-7)
        self.desc = np.sqrt(desc).astype(np.float32)  # RootSIFT (norma 1)
        self.K = np.array([[meta["fx"], 0, meta["cx"]], [0, meta["fy"], meta["cy"]], [0, 0, 1]], np.float64)
        self.set_pose(meta)

    def set_pose(self, meta: dict):
        M = np.array(meta["m"], np.float64).reshape(4, 4).T  # WebXR guarda por colunas
        self.R_wc, self.C = M[:3, :3] @ GL2CV, M[:3, 3]
        self.R, self.t = self.R_wc.T, -self.R_wc.T @ self.C
        self.P = self.K @ np.hstack([self.R, self.t[:, None]])


def decode(data: bytes) -> np.ndarray:
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE)
    if img is None:
        raise ValueError("imagem inválida")
    return img


def top_matches(a: np.ndarray, b: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray]:
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    sim = torch.from_numpy(a).to(dev) @ torch.from_numpy(b).to(dev).T
    v, i = sim.topk(min(k, b.shape[0]), dim=1)
    return np.sqrt(np.maximum(0, 2 - 2 * v.cpu().numpy())), i.cpu().numpy()


def pair_matches(f: Frame, g: Frame) -> np.ndarray:
    if len(f.desc) < 10 or len(g.desc) < 10:
        return np.zeros((0, 2), int)
    d, i = top_matches(f.desc, g.desc, 2)
    _, back = top_matches(g.desc, f.desc, 1)
    n = np.arange(len(f.desc))
    good = (d[:, 0] < 0.8 * d[:, 1]) & (back[i[:, 0], 0] == n)
    return np.stack([n[good], i[good, 0]], 1)


def project(P: np.ndarray, X: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    h = X @ P[:, :3].T + P[:, 3]
    return h[:, :2] / np.where(np.abs(h[:, 2:]) < 1e-9, 1e-9, h[:, 2:]), h[:, 2]


def epipolar_ok(f: Frame, g: Frame, m: np.ndarray, px: float) -> np.ndarray:
    """Os pares respeitam as poses conhecidas? (distância de cada ponto à linha epipolar, em pixels)"""
    R = g.R @ f.R_wc
    t = g.R @ (f.C - g.C)
    E = np.array([[0, -t[2], t[1]], [t[2], 0, -t[0]], [-t[1], t[0], 0]]) @ R
    F = np.linalg.inv(g.K).T @ E @ np.linalg.inv(f.K)
    a = np.c_[f.uv[m[:, 0]], np.ones(len(m))]
    b = np.c_[g.uv[m[:, 1]], np.ones(len(m))]
    l2, l1 = a @ F.T, b @ F
    num = np.abs((b * l2).sum(1))
    return num / np.sqrt((l2[:, :2] ** 2).sum(1) + (l1[:, :2] ** 2).sum(1) + 1e-12) < px


def build_cloud(frames: list[Frame]) -> tuple[np.ndarray, np.ndarray, float]:
    """Segue cada detalhe por várias fotos e calcula onde está em 3D.
    Devolve (pontos 3D, descritores, fração de pares coerentes com as poses)."""
    off = np.cumsum([0] + [len(f.uv) for f in frames])
    parent = np.arange(off[-1])

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    tot = good = 0
    for i in range(len(frames)):
        for j in range(i + 1, len(frames)):
            f, g = frames[i], frames[j]
            base = np.linalg.norm(f.C - g.C)
            if not 0.015 < base < 2.5 or f.R_wc[:, 2] @ g.R_wc[:, 2] < np.cos(np.radians(40)):
                continue
            m = pair_matches(f, g)
            if len(m) < 8:
                continue
            ok = epipolar_ok(f, g, m, 3.0)
            tot += len(m)
            good += int(ok.sum())
            for a, b in m[ok]:
                ra, rb = find(off[i] + a), find(off[j] + b)
                if ra != rb:
                    parent[rb] = ra
    tracks: dict[int, list[tuple[int, int]]] = {}
    for i, f in enumerate(frames):
        for a in range(len(f.uv)):
            tracks.setdefault(find(off[i] + a), []).append((i, a))

    rays = [np.c_[(f.uv - f.K[:2, 2]) / f.K[[0, 1], [0, 1]], np.ones(len(f.uv))] @ f.R_wc.T for f in frames]
    rays = [r / np.linalg.norm(r, axis=1, keepdims=True) for r in rays]
    pts, desc = [], []
    for tr in tracks.values():
        if len(tr) < 2 or len(tr) > 60:
            continue
        for _ in range(4):  # ponto mais perto de todos os raios; tira a pior foto e repete se não bater certo
            D = np.array([rays[i][a] for i, a in tr])
            C = np.array([frames[i].C for i, _ in tr])
            A = np.eye(3) - D[:, :, None] * D[:, None, :]
            M = A.sum(0)
            if np.linalg.cond(M) > 1e6:
                X = None
                break
            X = np.linalg.solve(M, np.einsum("nij,nj->i", A, C))
            err = np.array([np.linalg.norm(project(frames[i].P, X[None])[0][0] - frames[i].uv[a])
                            if (X - frames[i].C) @ frames[i].R_wc[:, 2] > 0.2 else 1e3 for i, a in tr])
            if err.max() < 4 or len(tr) <= 2:
                break
            tr = [t for k, t in enumerate(tr) if k != int(err.argmax())]
        if X is None or err.max() >= 4:
            continue
        v = X - C
        dist = np.linalg.norm(v, axis=1)
        par = np.degrees(np.arccos(np.clip((v / dist[:, None]) @ (v / dist[:, None]).T, -1, 1)).max())
        if dist.max() > 10 or par < (1.0 if len(tr) >= 3 else 2.0):
            continue
        for i, a in tr:
            pts.append(X)
            desc.append(frames[i].desc[a])
    if not pts:
        return np.zeros((0, 3)), np.zeros((0, 128), np.float32), 0.0
    return np.array(pts), np.array(desc, np.float32), good / max(tot, 1)


def search(obs, step_deg: float = 1.5, pairs: int = 160) -> tuple[float, np.ndarray] | None:
    """RANSAC de 4 incógnitas (rotação vertical + posição) com os pontos de todas as fotos ao mesmo tempo."""
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    X = np.concatenate([x for _, x, _ in obs])
    C = np.concatenate([np.repeat(f.C[None], len(x), 0) for f, x, _ in obs])
    rays = np.concatenate([np.stack([(uv[:, 0] - f.K[0, 2]) / f.K[0, 0], (uv[:, 1] - f.K[1, 2]) / f.K[1, 1],
                                     np.ones(len(uv))], 1) @ f.R_wc.T for f, _, uv in obs])
    rays /= np.linalg.norm(rays, axis=1, keepdims=True)
    X, C, d = (torch.tensor(v, dtype=torch.float32, device=dev) for v in (X, C, rays))
    A = torch.eye(3, device=dev) - d[:, :, None] * d[:, None, :]  # tira a componente ao longo do raio
    n = len(X)
    gen = torch.Generator(device=dev).manual_seed(1)
    best = (0, None, None)
    phis = np.radians(np.arange(0, 360, step_deg))
    for part in np.array_split(phis, max(1, len(phis) // 20)):  # ~20 rotações de cada vez
        Rs = torch.tensor(np.stack([rot_y(a).T for a in part]), dtype=torch.float32, device=dev)
        RX = X[None] @ Rs  # (rotações, pontos, 3)
        b = (A[None] @ (C[None] - RX)[..., None])[..., 0]
        idx = torch.randint(0, n, (len(part), pairs, 2), generator=gen, device=dev)
        row = torch.arange(len(part), device=dev)[:, None]
        M = A[idx[..., 0]] + A[idx[..., 1]] + 1e-5 * torch.eye(3, device=dev)
        T = torch.linalg.solve(M, (b[row, idx[..., 0]] + b[row, idx[..., 1]])[..., None])[..., 0]
        v = RX[:, None] + T[:, :, None] - C
        along = (v * d).sum(-1)
        off = (v - along[..., None] * d).norm(dim=-1)
        cnt = ((along > 0.2) & (off < 0.025 * along)).sum(-1)
        k = int(cnt.argmax())
        r, q = divmod(k, pairs)
        if int(cnt[r, q]) > best[0]:
            best = (int(cnt[r, q]), float(part[r]), T[r, q].cpu().numpy().astype(np.float64))
    return None if best[1] is None or best[0] < 8 else (best[1], best[2])


def observe(cloud: tuple[np.ndarray, np.ndarray], frames: list[Frame]) -> list[tuple[np.ndarray, np.ndarray]]:
    """Triagem: detalhes das fotos que aparecem na nuvem. Por foto: (pontos do mapa, pixels)."""
    pts, desc = cloud
    obs = []
    for f in frames:
        if len(f.desc) < 10:
            obs.append((np.zeros((0, 3)), np.zeros((0, 2))))
            continue
        d, i = top_matches(f.desc, desc, 6)
        # o 2.º melhor só conta se for outro ponto do espaço (o mesmo ponto aparece em várias fotos)
        far = np.linalg.norm(pts[i] - pts[i[:, :1]], axis=2) > 0.2
        second = np.where(far, d, 9.0).min(1)
        keep = (d[:, 0] < 0.85 * second) & (d[:, 0] < 0.9)
        obs.append((pts[i[keep, 0]], f.uv[keep]))
    return obs


def solve(frames: list[Frame], obs: list[tuple[np.ndarray, np.ndarray]], px: float = REPROJ_PX) -> dict | None:
    """Conta completa: a rotação e a posição que melhor encaixam os detalhes encontrados."""
    total = sum(len(o[0]) for o in obs)
    if total < MIN_INLIERS:
        return None

    def errors(phi, T):
        out = []
        for f, (X, uv) in zip(frames, obs):
            if not len(X):
                out.append(np.zeros(0))
                continue
            p, z = project(f.P, X @ rot_y(phi).T + T)
            out.append(np.where(z > 0.2, np.linalg.norm(p - uv, axis=1), 1e3))
        return out

    # hipóteses: para cada rotação possível, 2 pontos ao acaso chegam para a posição; conta-se quantos concordam
    best = search([(f, X, uv) for f, (X, uv) in zip(frames, obs) if len(X)])
    if best is None:
        return None
    phi, T = best

    # afinação com todas as fotos (Gauss-Newton nas 4 incógnitas)
    def resid(v, masks):
        r = []
        for f, (X, uv), k in zip(frames, obs, masks):
            if k.any():
                p, _ = project(f.P, X[k] @ rot_y(v[0]).T + v[1:])
                r.append((p - uv[k]).ravel())
        return np.concatenate(r)

    v = np.array([phi, *T])
    for thr in (max(20, px), max(14, px), max(9, px), max(6, px), px, px, px):
        masks = [e < thr for e in errors(v[0], v[1:])]
        if sum(int(k.sum()) for k in masks) < 8:
            return None
        r0 = resid(v, masks)
        J = np.stack([(resid(v + e, masks) - r0) / 1e-5 for e in np.eye(4) * 1e-5], 1)
        w = np.minimum(1, 2 / np.maximum(np.abs(r0), 1e-6))
        v = v - np.linalg.lstsq(J * w[:, None], r0 * w, rcond=None)[0]
    masks = [e < px for e in errors(v[0], v[1:])]
    inl = [int(k.sum()) for k in masks]
    if sum(inl) < 8:
        return None

    # incerteza da posição do telemóvel no mapa, para erros de 1 pixel: passa-se a das 4 incógnitas para a posição
    r0 = resid(v, masks)
    J = np.stack([(resid(v + e, masks) - r0) / 1e-5 for e in np.eye(4) * 1e-5], 1)
    back, arm = rot_y(-v[0]), np.mean([f.C for f in frames], 0) - v[1:]
    turn = (rot_y(-v[0] - 1e-6) - back) @ arm / 1e-6
    G = np.c_[turn, -back][[0, 2]]
    sigma = float(np.sqrt(np.linalg.eigvalsh(G @ np.linalg.pinv(J.T @ J) @ G.T).max()))
    return {"phi": float(v[0]), "T": v[1:], "inliers": sum(inl), "frames": sum(n >= 6 for n in inl), "matches": total, "sigma": sigma}


def same_place(a: dict, b: dict, at: np.ndarray, turn: float = 5.0, metres: float = 0.4) -> bool:
    """Duas soluções (phi, T) põem o ponto do AR "at" no mesmo sítio do mapa, com a mesma direção?"""
    d = (np.degrees(a["phi"] - b["phi"]) + 180) % 360 - 180
    pa, pb = (rot_y(-r["phi"]) @ (at - r["T"]) for r in (a, b))
    return abs(d) < turn and np.hypot(*(pa - pb)[[0, 2]]) < metres


def halves(frames: list, obs: list, whole: dict, px: float = REPROJ_PX, least: int = MIN_INLIERS) -> bool:
    """Confirma uma resposta no mesmo pedido: as primeiras fotos e as últimas, cada metade sozinha, dão o mesmo sítio?
    Substitui esperar por um segundo pedido (mais 6–15 s). Se o AR rodou sozinho a meio, as metades não concordam.
    Usado pela estrutura e pelo método rápido (a andar, a correção entra logo: 16/12, 7 s mais cedo no corredor do Quarto)."""
    used = [i for i, (X, _) in enumerate(obs) if len(X)]
    if len(used) < 4:
        return False
    at = np.mean([f.C for f in frames], 0)
    for part in (used[:len(used) // 2], used[len(used) // 2:]):
        r = solve([frames[i] for i in part], [obs[i] for i in part], px)
        if not r or r["inliers"] < least or r["frames"] < 2 or not same_place(r, whole, at):
            return False
    return True


def convincing(r: dict) -> bool:
    """Há detalhes suficientes a concordar? Com poucos, têm de ser uma boa parte dos encontrados: num sítio parecido, 30 ou 40
    em 400 também batem certo, mas com a direção trocada e a metros de distância (visto nas gravações reais)."""
    n, part = r["inliers"], r["inliers"] / r["matches"]
    return n >= MIN_INLIERS and (r["frames"] >= 3 or n >= 50) and part > (0.05 if n >= 60 else 0.1) and r["sigma"] <= MAX_SIGMA


def session_to_map(shots: list[dict], yaw: float, pos: dict, center: dict) -> list[dict]:
    """Passa as poses das fotos da sessão AR para o mapa: mapa = rodar(ar - center, yaw) + pos.
    A altura fica como está (na navegação é ajustada)."""
    R, before, after = np.eye(4), np.eye(4), np.eye(4)
    R[:3, :3] = rot_y(-np.radians(yaw))
    before[:3, 3] = [-center["x"], 0, -center["z"]]
    after[:3, 3] = [pos["x"], 0, pos["z"]]
    W = after @ R @ before
    return [{**s, "m": (W @ np.array(s["m"], float).reshape(4, 4).T).T.ravel().tolist()} for s in shots]


GONE = "apagada"  # ficheiro que marca uma gravação que o Windows ainda não deixou tirar do sítio


def move_folder(src: Path, dst: Path, wait: float = 3.0) -> bool:
    """Muda a pasta inteira de uma vez, ou nada. No Windows falha enquanto alguém estiver a ler um ficheiro dela: espera um pouco."""
    end = time.monotonic() + wait
    while True:
        try:
            shutil.rmtree(dst, ignore_errors=True)
            os.rename(src, dst)
            return True
        except PermissionError:
            if time.monotonic() > end:
                return False
            time.sleep(0.05)


class VPS:
    def __init__(self, root: Path, removed: Path | None = None):
        """removed: pasta para onde vai o que se apaga, para se poder desfazer (sem ela, apaga mesmo)."""
        self.root, self.removed = root, removed
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.load()

    def load(self):
        self.clouds: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        self.trails: dict[str, dict] = {}  # troços de caminho: { floor, x, z, heading }
        self.flip = False
        for f in sorted(self.root.glob("*/cloud.npz")):
            if (f.parent / GONE).exists():  # apagada antes, quando o ficheiro estava ocupado
                shutil.rmtree(f.parent, ignore_errors=True)
                continue
            with np.load(f) as z:  # fechado logo, senão o Windows não deixa apagar a pasta
                self.clouds[f.parent.name] = (z["pts"], z["desc"])
                self.flip = bool(z["flip"])
            info = f.parent / "trail.json"
            if info.exists():
                self.trails[f.parent.name] = json.loads(info.read_text())

    def counts(self) -> dict[str, int]:
        return {k: len(v[0]) for k, v in self.clouds.items()}

    def remove(self, place: str):
        with self.lock:
            self.clouds.pop(place, None)
            self.trails.pop(place, None)
            src = self.root / place
            if self.removed and src.exists() and not move_folder(src, self.removed / place):
                shutil.copytree(src, self.removed / place, dirs_exist_ok=True)
                (src / GONE).touch()
            elif not self.removed:
                shutil.rmtree(src, ignore_errors=True)

    def undo_remove(self, wanted):
        """Traz de volta o que foi apagado há pouco. wanted(nome, troço ou None) diz o que interessa.
        Nesta pasta também há gravações antigas, já substituídas por outras: só volta o que existia no momento a repor."""
        back = []
        for d in list(self.removed.iterdir()) if self.removed else []:
            info = json.loads((d / "trail.json").read_text()) if (d / "trail.json").exists() else None
            if d.name not in self.clouds and wanted(d.name, info):
                if move_folder(d, self.root / d.name):
                    (self.root / d.name / GONE).unlink(missing_ok=True)
                    back.append(d.name)
        if back:
            self.load()
        return back

    def build_trail(self, images: list[bytes], metas: list[dict], floor: int) -> dict:
        """Troço de caminho. Substitui os antigos por onde esta gravação voltou a passar, no mesmo sentido."""
        M = np.array([m["m"] for m in metas], float)
        info = {"floor": floor, **self.describe(metas)}
        place = "~" + uuid.uuid4().hex[:8]
        r = self.build(place, images, metas, info)
        if r["ok"]:
            for old, o in list(self.trails.items()):
                if old != place and o["floor"] == floor and self.covered(old, M):
                    self.remove(old)
        return {**r, **info}

    @staticmethod
    def describe(metas: list[dict]) -> dict:
        """Centro e direção de um troço, tirados das poses das fotos."""
        M = np.array([m["m"] for m in metas], float)  # por colunas: posição em 12..14, direção = -(8..10)
        x, z = float(M[:, 12].mean()), float(M[:, 14].mean())
        return {"x": round(x, 2), "z": round(z, 2), "heading": round(float(np.degrees(np.arctan2(-M[:, 8].sum(), M[:, 10].sum())) % 360), 1),
                # por onde se passou e para onde se olhava: diz que sentidos de cada caminho já têm fotos
                "cams": [[round(float(m[12]), 2), round(float(m[14]), 2), round(float(np.degrees(np.arctan2(-m[8], m[10])) % 360))] for m in M]}

    def covered(self, trail: str, M: np.ndarray) -> bool:
        """A gravação nova (poses M) passou pelos mesmos sítios, a olhar para o mesmo lado, que este troço?"""
        O = np.array([m["m"] for m in json.loads((self.root / trail / "meta.json").read_text())], float)
        near = np.hypot(O[:, None, 12] - M[None, :, 12], O[:, None, 14] - M[None, :, 14]) < 0.7
        same = O[:, 8:11] @ M[:, 8:11].T > np.cos(np.radians(40))
        return bool((near & same).any(1).mean() > 0.85)

    def build(self, place: str, images: list[bytes], metas: list[dict], trail: dict | None = None, seams: list[int] | None = None) -> dict:
        """seams: fotos onde o AR saltou a meio da volta (ver seams.py): as de depois corrigem-se pelas imagens."""
        from .seams import mend
        imgs = [decode(b) for b in images]
        # a imagem da câmara pode vir de pernas para o ar, conforme o browser: fica a que bate certo com as poses
        results = []
        for flip in (self.flip, not self.flip):
            frames, fixed, done = [Frame(i, m, flip) for i, m in zip(imgs, metas)], metas, []
            if seams:
                r = mend(frames, metas, seams)
                if r is None:
                    results.append((0, 0.0, flip, None, None, metas, None))
                    continue
                fixed, done = r
            pts, desc, ratio = build_cloud(frames)
            results.append((len(pts), ratio, flip, pts, desc, fixed, done))
            if len(pts) >= 300 and ratio > 0.3:
                break
        n, ratio, flip, pts, desc, metas, done = max(results, key=lambda r: r[0])
        out = {"place": place, "points": n, "photos": len(imgs), "consistency": round(ratio, 2)}
        if seams:
            out["seams"] = done
            if done is None:  # nenhuma das duas orientações da imagem confirmou o salto
                return {**out, "ok": False, "reason": "salto"}
        if n < 150:
            return {**out, "ok": False}
        if n > 15000:
            pick = np.random.default_rng(0).choice(n, 15000, replace=False)
            pts, desc = pts[pick], desc[pick]
        with self.lock:
            d = self.root / place
            shutil.rmtree(d, ignore_errors=True)
            d.mkdir(parents=True, exist_ok=True)
            (d / GONE).unlink(missing_ok=True)
            for i, b in enumerate(images):
                (d / f"{i:03d}.jpg").write_bytes(b)
            (d / "meta.json").write_text(json.dumps(metas))
            if trail:
                (d / "trail.json").write_text(json.dumps(trail))
                self.trails[place] = trail
            np.savez(d / "cloud.npz", pts=pts, desc=desc, flip=flip)
            self.clouds[place] = (pts, desc)
            self.flip = flip
        return {**out, "ok": True}

    def locate(self, images: list[bytes], metas: list[dict], order: list[str] | None = None) -> dict:
        """order: nuvens onde procurar (None = todas). Triagem em todas; a conta completa só nas mais parecidas."""
        if not self.clouds:
            return {"ok": False, "reason": "nenhum local varrido"}
        frames = [Frame(decode(b), m, self.flip) for b, m in zip(images, metas)]
        found = []
        clouds = dict(self.clouds)
        seen = [(p, observe(clouds[p], frames)) for p in (clouds if order is None else order) if p in clouds]
        seen.sort(key=lambda s: -sum(len(o[0]) for o in s[1]))
        for place, obs in seen[:CANDIDATES]:
            r = solve(frames, obs)
            if r:
                found.append((r["inliers"], place, r, obs))
                if r["inliers"] >= 100:  # inconfundível: não vale a pena procurar nos outros
                    break
        if not found:
            return {"ok": False, "reason": "não reconheço nada aqui", "inliers": 0}
        n, place, r, obs = max(found, key=lambda x: x[0])
        ok = convincing(r)
        reason = "" if ok else "posição pouco segura: roda um pouco" if r["sigma"] > MAX_SIGMA else "poucos pontos em comum"
        return {"ok": ok, "kind": "full" if ok else None, "reason": reason, **self.answer(r, frames, place),
                "confirmed": bool(ok and halves(frames, obs, r))}

    @staticmethod
    def answer(r: dict, frames: list[Frame], place: str) -> dict:
        c = np.mean([f.C for f in frames], 0)
        p = rot_y(-r["phi"]) @ (c - r["T"])
        return {
            "place": place, "inliers": r["inliers"], "matches": r["matches"], "frames": r["frames"],
            "score": round(min(1.0, r["inliers"] / 100), 2), "sigma": round(r["sigma"], 3),
            # mesma convenção do encaixe geométrico: mapa = rodar(ar - center, yaw) + pos
            "yaw": float(np.degrees(r["phi"]) % 360), "pos": {"x": float(p[0]), "z": float(p[2])},
            "center": {"x": float(c[0]), "z": float(c[2])},
        }
