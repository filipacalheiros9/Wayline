"""Encaixe: põe todas as gravações de um piso de acordo umas com as outras, sozinho, depois de cada gravação.

O AR engana-se um pouco enquanto se anda, e de forma diferente em cada gravação: a mesma porta fica em sítios diferentes
conforme a gravação que a câmara reconhece, e a linha salta. Aqui procuram-se os mesmos detalhes em fotos de gravações
diferentes e acerta-se a posição de cada foto até tudo coincidir.

O que se gravou nunca muda. O resultado é uma camada à parte (data/encaixe/<versão>), com as nuvens, as paredes e os pontos
do mapa já acertados, que só o visitante usa. Antes de a usar, compara-se com as gravações tal como estão: se não ficar
melhor, não se usa.
"""

from __future__ import annotations

import copy
import json
import shutil
import threading
import time
import traceback
from pathlib import Path

import cv2
import numpy as np

from .positioning import VPS, Frame, build_cloud, convincing, decode, epipolar_ok, observe, pair_matches, rot_y, solve
from .walls import Walls

CALM = 45          # segundos sem gravar nem localizar até começar (não atrapalha quem está a mapear)
PATIENCE = 900     # ...mas não espera mais do que isto (s)
SAME, OTHER = 2.5, 3.0  # distância máxima entre duas fotos que se comparam: da mesma gravação e de outra (m)
MIN_SHARED = 20    # detalhes em comum para acreditar que duas fotos de gravações diferentes mostram o mesmo
FAR = 1.5          # uma gravação que precise de se mexer mais do que isto está errada, ou foi mal ligada (m)
WINDOWS = 60       # grupos de 5 fotos usados para comparar antes e depois
DEEP_PAIRS, DEEP_MOST = 12, 300  # pela estrutura: pares de fotos por cada duas gravações vizinhas, e no total
DEEP_SKIP = 60     # pares que o SIFT já liga com tantos detalhes não precisam da estrutura
SNAP = 1.5         # um ponto da estrutura a menos disto (px) de outro detalhe da mesma foto é o mesmo detalhe


class Changed(Exception):
    """As gravações mudaram a meio: recomeça."""


# ---------- os mesmos detalhes em fotos diferentes ----------
def link(frames: list[Frame], rec: list[str], rest=lambda: None) -> list[tuple[int, int, np.ndarray]]:
    """Pares de fotos com detalhes em comum, confirmados pela geometria."""
    out = []
    for i in range(len(frames)):
        rest()
        for j in range(i + 1, len(frames)):
            f, g, same = frames[i], frames[j], rec[i] == rec[j]
            base = np.linalg.norm((f.C - g.C)[[0, 2]])
            if base > (SAME if same else OTHER) or f.R_wc[:, 2] @ g.R_wc[:, 2] < np.cos(np.radians(45)) or same and base < 0.015:
                continue
            m = pair_matches(f, g)
            if len(m) < (8 if same else MIN_SHARED):
                continue
            if same:  # dentro da gravação as posições são quase certas
                m = m[epipolar_ok(f, g, m, 4.0)]
            else:     # entre gravações não: a geometria tira-se das próprias fotos
                _, ok = cv2.findFundamentalMat(f.uv[m[:, 0]], g.uv[m[:, 1]], cv2.USAC_MAGSAC, 1.5, 0.999, 5000)
                if ok is None or ok.sum() < max(MIN_SHARED - 2, 0.35 * len(m)):
                    continue
                m = m[ok.ravel() > 0]
            if len(m):
                out.append((i, j, m))
    return out


def link_deep(frames: list[Frame], rec: list[str], image, match, have: dict, rest=lambda: None):
    """As mesmas ligações entre gravações, mas pela estrutura (structure.py): o SIFT perde-se quando a luz muda (de dia não
    reconheceu nada em 14 tentativas), e foi assim que a sala e o corredor ficaram 4–5° desencontrados.
    image(i): a foto i; match(a, b): (pixels em a, pixels em b) já filtrados pela geometria, ou None; have: {(i, j): detalhes}
    do SIFT. Os pontos novos juntam-se aos detalhes de cada foto (cópias, as originais não mudam): devolve (fotos, ligações)."""
    near: dict[tuple, list] = {}
    for i in range(len(frames)):
        for j in range(i + 1, len(frames)):
            f, g = frames[i], frames[j]
            if rec[i] == rec[j] or have.get((i, j), 0) >= DEEP_SKIP:
                continue
            base = np.linalg.norm((f.C - g.C)[[0, 2]])
            if base <= OTHER and f.R_wc[:, 2] @ g.R_wc[:, 2] >= np.cos(np.radians(45)):
                near.setdefault(tuple(sorted((rec[i], rec[j]))), []).append((base, i, j))
    pairs = sorted(p for ps in near.values() for p in sorted(ps)[:DEEP_PAIRS])[:DEEP_MOST]
    out = [copy.copy(f) for f in frames]
    extra: dict[int, list] = {}

    def index(k: int, pts: np.ndarray) -> np.ndarray:
        """Índice de cada ponto nos detalhes da foto k, juntando os que caem em cima de um que já existe."""
        idx = np.empty(len(pts), int)
        own, more = frames[k].uv, extra.setdefault(k, [])
        for n, p in enumerate(pts):
            d = np.linalg.norm(own - p, axis=1) if len(own) else np.array([np.inf])
            if d.min() < SNAP:
                idx[n] = int(d.argmin())
                continue
            e = np.linalg.norm(np.array(more) - p, axis=1) if more else np.array([np.inf])
            if e.min() < SNAP:
                idx[n] = len(own) + int(e.argmin())
            else:
                idx[n] = len(own) + len(more)
                more.append(p)
        return idx

    links = []
    for n, (_, i, j) in enumerate(pairs):
        if n % 50 == 0:
            print(f"[encaixe] estrutura: par {n} de {len(pairs)}", flush=True)
        rest()
        found = match(image(i), image(j))
        if not found or len(found[0]) < MIN_SHARED:
            continue
        m = np.c_[index(i, found[0]), index(j, found[1])]
        m = m[np.unique(m[:, 0], return_index=True)[1]]  # um detalhe de uma foto liga a um só da outra
        m = m[np.unique(m[:, 1], return_index=True)[1]]
        if len(m) >= MIN_SHARED:
            links.append((i, j, m))
    for k, more in extra.items():
        out[k].uv = np.vstack([frames[k].uv.reshape(-1, 2), np.array(more)])
    return out, links


def tracks(frames: list[Frame], links) -> list[list[tuple[int, int]]]:
    """Cada detalhe do espaço com todas as fotos onde aparece: [(foto, detalhe)...]."""
    off = np.cumsum([0] + [len(f.uv) for f in frames])
    parent = np.arange(off[-1])

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for i, j, m in links:
        for a, b in m:
            x, y = find(off[i] + a), find(off[j] + b)
            if x != y:
                parent[y] = x
    found: dict[int, set] = {}
    for i, j, m in links:
        for k, col in ((i, m[:, 0]), (j, m[:, 1])):
            for a in col:
                found.setdefault(find(off[k] + a), set()).add((k, int(a)))
    # o mesmo detalhe duas vezes na mesma foto: juntaram-se coisas diferentes
    return [sorted(t) for t in found.values() if len(t) >= 2 and len({k for k, _ in t}) == len(t)]


class Bundle:
    """Acerta ao mesmo tempo a posição de todas as fotos (rotação vertical + x, y, z) e dos pontos que elas veem.
    Os passos entre fotos seguidas, medidos pelo AR, seguram a forma de cada gravação."""

    def __init__(self, frames: list[Frame], rec: list[str], found):
        self.rec = np.array(rec)
        self.phi = np.zeros(len(frames))
        self.C = np.array([f.C for f in frames])
        self.C0, self.R0 = self.C.copy(), np.array([f.R_wc for f in frames])
        self.cam = np.array([k for t in found for k, _ in t], int)
        self.uv = np.array([frames[k].uv[a] for t in found for k, a in t]).reshape(-1, 2)
        self.pt = np.repeat(np.arange(len(found)), [len(t) for t in found])
        self.n = len(found)
        self.K = np.array([[f.K[0, 0], f.K[1, 1], f.K[0, 2], f.K[1, 2]] for f in frames])[self.cam]
        self.alive, self.X, self.par = np.ones(len(self.cam), bool), np.zeros((self.n, 3)), np.zeros(self.n)

    def R(self) -> np.ndarray:
        c, s, z = np.cos(self.phi), np.sin(self.phi), np.zeros_like(self.phi)
        return np.stack([c, z, s, z, z + 1, z, -s, z, c], -1).reshape(-1, 3, 3) @ self.R0

    def triangulate(self):
        d = np.c_[(self.uv - self.K[:, 2:]) / self.K[:, :2], np.ones(len(self.uv))]
        d = np.einsum("nij,nj->ni", self.R()[self.cam], d)
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        A = (np.eye(3) - d[:, :, None] * d[:, None]) * self.alive[:, None, None]
        M, b, mean, cos = np.zeros((self.n, 3, 3)), np.zeros((self.n, 3)), np.zeros((self.n, 3)), np.ones(self.n)
        np.add.at(M, self.pt, A)
        np.add.at(b, self.pt, np.einsum("nij,nj->ni", A, self.C[self.cam]))
        self.X = np.linalg.solve(M + 1e-9 * np.eye(3), b[..., None])[..., 0]
        np.add.at(mean, self.pt, d * self.alive[:, None])
        mean /= np.linalg.norm(mean, axis=1, keepdims=True) + 1e-9
        np.minimum.at(cos, self.pt[self.alive], (d * mean[self.pt]).sum(1)[self.alive])
        self.par = np.degrees(2 * np.arccos(np.clip(cos, -1, 1)))  # ângulo entre quem vê o ponto

    def residuals(self):
        R = self.R()
        v = self.X[self.pt] - self.C[self.cam]
        x = np.einsum("nji,nj->ni", R[self.cam], v)
        z = np.maximum(x[:, 2], 0.05)
        return self.K[:, :2] * x[:, :2] / z[:, None] + self.K[:, 2:] - self.uv, x, z, v, R

    def prune(self, px: float):
        r, x, *_ = self.residuals()
        self.alive = (np.linalg.norm(r, axis=1) < px) & (x[:, 2] > 0.2) & (x[:, 2] < 12)
        for _ in range(2):
            self.alive &= ((np.bincount(self.pt[self.alive], minlength=self.n) >= 2) & (self.par > 1))[self.pt]

    def step(self, huber: float, lam: float = 1e-8) -> float:
        """Um passo de Gauss-Newton, com os pontos eliminados (complemento de Schur). Devolve o maior deslocamento (m).
        lam tem de ser mínimo: mais do que isto trava o que as fotos não veem (o tamanho) e as gravações ficam esticadas."""
        r, x, z, v, R = self.residuals()
        w = np.minimum(1, huber / np.maximum(np.linalg.norm(r, axis=1), 1e-9)) * self.alive
        J = np.zeros((len(r), 2, 3))
        J[:, 0, 0], J[:, 1, 1] = self.K[:, 0] / z, self.K[:, 1] / z
        J[:, 0, 2], J[:, 1, 2] = -self.K[:, 0] * x[:, 0] / z**2, -self.K[:, 1] * x[:, 1] / z**2
        JX = J @ R[self.cam].transpose(0, 2, 1)
        turn = np.stack([-v[:, 2], np.zeros(len(v)), v[:, 0]], -1)
        Jp = np.concatenate([np.einsum("nij,nj->ni", JX, turn)[..., None], -JX], 2)
        N = len(self.phi)
        H, g, M, b = np.zeros((N, N, 4, 4)), np.zeros((N, 4)), np.zeros((self.n, 3, 3)), np.zeros((self.n, 3))
        W = np.einsum("n,nki,nkj->nij", w, Jp, JX)
        np.add.at(H, (self.cam, self.cam), np.einsum("n,nki,nkj->nij", w, Jp, Jp))
        np.add.at(g, self.cam, np.einsum("n,nki,nk->ni", w, Jp, r))
        np.add.at(M, self.pt, np.einsum("n,nki,nkj->nij", w, JX, JX))
        np.add.at(b, self.pt, np.einsum("n,nki,nk->ni", w, JX, r))
        Mi = np.linalg.inv(M + (lam * np.trace(M, axis1=1, axis2=2) / 3 + 1e-2)[:, None, None] * np.eye(3))
        Y = np.einsum("nij,njk->nik", W, Mi[self.pt])
        k = np.where(self.alive)[0]
        if len(k):
            k = k[np.argsort(self.pt[k], kind="stable")]
            groups = np.split(k, np.where(np.diff(self.pt[k]))[0] + 1)
            ii, jj = np.concatenate([np.repeat(q, len(q)) for q in groups]), np.concatenate([np.tile(q, len(q)) for q in groups])
            np.add.at(H, (self.cam[ii], self.cam[jj]), -np.einsum("nij,nkj->nik", Y[ii], W[jj]))
        np.add.at(g, self.cam, -np.einsum("nij,nj->ni", Y, b[self.pt]))
        self._steps(H, g)
        prior = np.array([1 / np.radians(10) ** 2, 1, 1, 1])  # sem ligações, uma gravação fica onde estava
        d = np.arange(N)
        H[d, d] += np.diag(prior)
        g += prior * np.c_[self.phi, self.C - self.C0]
        H = H.transpose(0, 2, 1, 3).reshape(4 * N, 4 * N)
        H[np.arange(4 * N), np.arange(4 * N)] *= 1 + lam
        dp = -np.linalg.solve(H, g.ravel()).reshape(N, 4)
        back = b.copy()
        np.add.at(back, self.pt, np.einsum("nji,nj->ni", W, dp[self.cam]))
        self.phi, self.C, self.X = self.phi + dp[:, 0], self.C + dp[:, 1:], self.X - np.einsum("nij,nj->ni", Mi, back)
        return float(np.abs(dp[:, 1:]).max())

    def _steps(self, H, g):
        """O passo entre duas fotos seguidas da mesma gravação deve ser o que o AR mediu."""
        i = np.where(self.rec[1:] == self.rec[:-1])[0]
        if not len(i):
            return
        j = i + 1
        D0 = self.C0[j] - self.C0[i]
        L = np.linalg.norm(D0, axis=1)
        far, turned = 0.002 + 0.01 * L, np.radians(0.1 + 0.3 * L)
        c, s = np.cos(self.phi[i]), np.sin(self.phi[i])
        D = np.stack([c * D0[:, 0] + s * D0[:, 2], D0[:, 1], -s * D0[:, 0] + c * D0[:, 2]], -1)
        e = np.c_[self.phi[j] - self.phi[i], self.C[j] - self.C[i] - D]
        sigma = np.c_[turned, far, far, far]
        w = np.minimum(1, 2 / np.maximum(np.linalg.norm(e / sigma, axis=1), 1e-9))[:, None] / sigma**2
        Ji, Jj = -np.tile(np.eye(4), (len(i), 1, 1)), np.tile(np.eye(4), (len(i), 1, 1))
        Ji[:, 1:, 0] = -np.stack([D[:, 2], 0 * c, -D[:, 0]], -1)
        for p, A in ((i, Ji), (j, Jj)):
            np.add.at(g, p, np.einsum("nki,nk->ni", A, w * e))
            for q, B in ((i, Ji), (j, Jj)):
                np.add.at(H, (p, q), np.einsum("nki,nk,nkj->nij", A, w, B))

    def run(self, rest=lambda: None) -> float:
        """Primeiro aceita erros grandes, depois vai apertando. Devolve o erro típico no fim (pixels)."""
        for px in (60, 25, 10, 5, 4):
            self.alive[:] = True
            self.triangulate()
            self.prune(px)
            for _ in range(15):
                rest()
                if self.step(max(1.5, px / 8)) < 5e-4:
                    break
        r = self.residuals()[0][self.alive]
        return float(np.median(np.linalg.norm(r, axis=1))) if len(r) else 0.0

    def anchor(self):
        """As fotos só dizem como as gravações ficam umas em relação às outras. No conjunto, o mapa fica onde estava:
        cada grupo de gravações ligadas roda e desliza de volta, até em média não ter mexido."""
        group = {k: k for k in self.rec}

        def find(k):
            while group[k] != k:
                k = group[k]
            return k

        pt, rec = self.pt[self.alive], self.rec[self.cam[self.alive]]
        for same in np.where(pt[1:] == pt[:-1])[0]:
            group[find(rec[same])] = find(rec[same + 1])
        root = np.array([find(k) for k in self.rec])
        for g in set(root):
            q = root == g
            turn = -np.arctan2(np.sin(self.phi[q]).mean(), np.cos(self.phi[q]).mean())
            mid = self.C[q].mean(0)
            self.C[q] = (self.C[q] - mid) @ rot_y(turn).T + self.C0[q].mean(0)
            self.phi[q] += turn


# ---------- resultado ----------
def moved(f: Frame, phi: float, C: np.ndarray) -> Frame:
    g = copy.copy(f)
    g.R_wc, g.C = rot_y(phi) @ f.R_wc, C
    g.R = g.R_wc.T
    g.t = -g.R @ C
    g.P = g.K @ np.hstack([g.R, g.t[:, None]])
    return g


def compare(frames, rec, before: dict, after: dict, rest=lambda: None) -> dict:
    """Localiza grupos de 5 fotos com cada uma das OUTRAS gravações: quanto discordam elas, antes e depois?"""
    rec, names = np.array(rec), list(dict.fromkeys(rec))
    at = {k: np.array([f.C for f, r in zip(frames, rec) if r == k]) for k in names}
    groups = [np.where(rec == k)[0][s:s + 5] for k in names for s in range(0, max(1, (rec == k).sum() - 4), 2)]
    groups = [g for g in groups if len(g) == 5]
    out = {}
    for name, clouds in (("antes", before), ("depois", after)):
        apart, found = [], 0
        for g in groups[::max(1, len(groups) // WINDOWS)]:
            rest()
            fs = [frames[i] for i in g]
            c = np.mean([f.C for f in fs], 0)
            near = sorted((np.linalg.norm(at[k] - c, axis=1).min(), k) for k in names if k != rec[g[0]] and k in clouds)
            spots = []
            for dist, k in near[:6]:
                r = solve(fs, observe(clouds[k], fs)) if dist < 4 else None
                if r and convincing(r):
                    spots.append((rot_y(-r["phi"]) @ (c - r["T"]))[[0, 2]])
            found += bool(spots)
            apart += [100 * float(np.hypot(*(spots[i] - spots[j]))) for i in range(len(spots)) for j in range(i)]
        a = np.array(apart or [0.0])
        out[name] = {"pares": len(apart), "cm": round(float(np.median(a)), 1), "piores": round(float(np.percentile(a, 80)), 1), "grandes": int((a > 40).sum()), "localizou": found}
    return out


def better(q: dict, error: float, shift: float) -> bool:
    a, b = q["antes"], q["depois"]
    if error > 1 or shift > FAR:
        return False
    if a["pares"] < 3 or b["pares"] < 3:  # poucas fotos em comum para comparar: basta que não atrapalhe
        return b["grandes"] <= a["grandes"] and b["localizou"] >= a["localizou"]
    return b["cm"] <= a["cm"] and b["piores"] <= a["piores"] and b["grandes"] <= a["grandes"] and b["localizou"] >= 0.95 * a["localizou"]


class Layer:
    """Um encaixe pronto a usar: nuvens e paredes já acertadas, e como levar um ponto do mapa para o sítio certo."""

    def __init__(self, folder: Path, photos: Path, depth):
        self.folder, self.version = folder, folder.name
        self.info = json.loads((folder / "info.json").read_text(encoding="utf-8"))
        self.vps = VPS(folder / "gravacoes")
        self.walls = Walls(self.vps, depth, photos)
        self.walls.refresh()  # paredes de uma versão anterior (sem os votos de cada foto) refazem-se sozinhas, em segundo plano
        with np.load(folder / "fotos.npz") as z:
            self.rec, self.floor, self.C0, self.C, self.phi = (z[k] for k in ("rec", "floor", "C0", "C", "phi"))

    def nodes(self, m: dict) -> dict:
        """O mesmo mapa, com cada ponto movido como as fotos tiradas à volta dele."""
        out = copy.deepcopy(m)
        for n in out["nodes"]:
            if n["x"] is None or n.get("moved"):
                continue
            own = self.rec == n["id"]  # um local varrido vai com o seu varrimento; os outros, com os caminhos que lá passam
            trail = (self.floor == n["floor"]) & np.char.startswith(self.rec, "~")
            use = own if own.any() else trail if trail.any() else self.floor == n["floor"]
            if not use.any():
                continue
            d = np.c_[n["x"] - self.C0[use, 0], n["z"] - self.C0[use, 2]]
            w = 1 / ((d**2).sum(1) + 0.05) ** 2
            c, s = np.cos(self.phi[use]), np.sin(self.phi[use])
            p = np.c_[self.C[use, 0] + c * d[:, 0] + s * d[:, 1], self.C[use, 2] - s * d[:, 0] + c * d[:, 1]]
            mark = n.get("qr")
            if mark:
                # O QR vai com o seu local, incluindo a rotação do encaixe.
                turn = float(np.arctan2(s @ w, c @ w))
                offset = rot_y(turn) @ [mark["x"] - n["x"], 0, mark["z"] - n["z"]]
            n["x"], n["z"] = (round(float(v), 3) for v in (p * w[:, None]).sum(0) / w.sum())
            if mark:
                mark.update(x=round(n["x"] + float(offset[0]), 3), z=round(n["z"] + float(offset[2]), 3),
                            facing=round((mark["facing"] + float(np.degrees(turn)) + 180) % 360 - 180, 3))
        for q in out.get("qrAnchors", []):
            # QR independente: acompanha as fotografias próximas no seu piso, ou o varrimento associado.
            same = self.floor == q["floor"]
            own = same & (self.rec == q.get("placeId", ""))
            trail = same & np.char.startswith(self.rec, "~")
            use = own if own.any() else trail if trail.any() else same
            if not use.any():
                continue
            d = np.c_[q["x"] - self.C0[use, 0], q["z"] - self.C0[use, 2]]
            w = 1 / ((d**2).sum(1) + 0.05) ** 2
            c, s = np.cos(self.phi[use]), np.sin(self.phi[use])
            p = np.c_[self.C[use, 0] + c * d[:, 0] + s * d[:, 1], self.C[use, 2] - s * d[:, 0] + c * d[:, 1]]
            q["x"], q["z"] = (round(float(v), 3) for v in (p * w[:, None]).sum(0) / w.sum())
            turn = float(np.degrees(np.arctan2(s @ w, c @ w)))
            q["facing"] = round((q["facing"] + turn + 180) % 360 - 180, 3)
        return out


class Fitting:
    """Corre em segundo plano. Quem grava não tem de fazer nada."""

    def __init__(self, vps: VPS, walls: Walls, root: Path, floors):
        """floors(): piso de cada gravação que conta (as de locais mudados à mão não contam)."""
        self.vps, self.walls, self.root, self.floors = vps, walls, root, floors
        self.root.mkdir(parents=True, exist_ok=True)
        self.wake, self.thread, self.state = threading.Event(), None, "parado"
        self.seen = self.touched = 0.0  # última localização e última alteração (time.monotonic)
        self.layers: list[Layer] = []   # a atual e a anterior (quem abriu a página antes ainda a usa)
        self.refused = self._read("recusado.json")
        for d in sorted((d for d in self.root.iterdir() if (d / "info.json").exists()), reverse=True)[:1]:
            try:
                self.layers.append(Layer(d, vps.root, walls.depth))
            except Exception as e:
                print(f"[encaixe] {d.name} não abre: {e}")

    def _read(self, name: str) -> dict:
        f = self.root / name
        return json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}

    def key(self) -> str:
        return json.dumps(sorted([*self.walls.stamp(k), f] for k, f in self.floors().items()))

    # ---------- quem usa ----------
    def current(self) -> Layer | None:
        """A camada a usar agora. Com gravações novas por encaixar, serve a anterior enquanto se trabalha nisso."""
        if not self.layers or self.key() == self.refused.get("key"):
            return None
        return self.layers[0] if self.state != "falhou" or self.layers[0].info["key"] == self.key() else None

    def layer(self, version: str | None) -> Layer | None:
        return next((x for x in self.layers if x.version == version), self.current()) if version else None

    def report(self) -> dict:
        x = self.current()
        fresh = bool(x) and x.info["key"] == self.key()
        return {"state": "pronto" if fresh else self.state, "used": bool(x), "quality": x.info["quality"] if x else self.refused.get("quality"),
                "refused": self.key() == self.refused.get("key")}

    # ---------- trabalho ----------
    def refresh(self):
        self.touched = time.monotonic()
        if self.thread is None:
            self.thread = threading.Thread(target=self._work, daemon=True)
            self.thread.start()
        self.wake.set()

    def rest(self):
        """Quem está a navegar passa à frente."""
        end = time.monotonic() + 5
        while time.monotonic() - self.seen < 1.0 and time.monotonic() < end:
            time.sleep(0.05)

    def _calm(self):
        start = time.monotonic()
        while time.monotonic() - start < PATIENCE and (time.monotonic() - max(self.seen, self.touched) < CALM or self.walls.waiting()):
            time.sleep(1)

    def _work(self):
        while True:
            try:
                self._once()
            except Exception:  # este fio não pode morrer: sem ele não há mais encaixes até reiniciar
                self.state = "falhou"
                print("[encaixe] falhou:\n" + traceback.format_exc()[-1500:], flush=True)
                time.sleep(5)

    def _once(self):
        """Uma vez: espera que haja gravações novas e calma, e encaixa."""
        self.wake.wait()
        self.wake.clear()
        key = self.key()
        if key in (self.refused.get("key"), self.layers[0].info["key"] if self.layers else None):
            return
        self.state = "à espera"
        self._calm()
        self.state = "a encaixar"
        try:
            t = time.monotonic()
            self.state = self.fit() or "parado"
            print(f"[encaixe] {self.state} em {time.monotonic() - t:.0f} s", flush=True)
        except Changed:
            self.wake.set()
        except Exception:
            self.state = "falhou"
            print("[encaixe] falhou:\n" + traceback.format_exc()[-1500:], flush=True)

    def fit(self) -> str:
        key, floors = self.key(), self.floors()

        def rest():
            if self.key() != key:
                raise Changed
            self.rest()

        frames, rec, metas, clouds, where = [], [], {}, {}, []
        for k in sorted(floors):
            d = self.vps.root / k
            metas[k] = json.loads((d / "meta.json").read_text())
            clouds[k] = self.vps.clouds[k]
            for i, m in enumerate(metas[k]):
                frames.append(Frame(decode((d / f"{i:03d}.jpg").read_bytes()), m, self.vps.flip))
                rec.append(k)
                where.append(d / f"{i:03d}.jpg")
            rest()
        rec = np.array(rec)
        print(f"[encaixe] {len(frames)} fotos lidas de {len(metas)} gravações", flush=True)
        phi, C, error, joined = np.zeros(len(frames)), np.array([f.C for f in frames]).reshape(-1, 3), 0.0, 0
        for floor in sorted(set(floors.values())):  # cada piso à parte
            at = np.array([i for i, k in enumerate(rec) if floors[k] == floor])
            part, names = [frames[i] for i in at], list(rec[at])
            links = link(part, names, rest)
            print(f"[encaixe] piso {floor}: {len(links)} ligações pelo SIFT; a ligar pela estrutura...", flush=True)
            deep = self.walls.structure
            if deep is not None:  # também pela estrutura, onde o SIFT liga pouco ou nada
                def image(i, at=at):
                    img = cv2.imread(str(where[at[i]]))
                    return np.ascontiguousarray(img[::-1]) if self.vps.flip else img

                def match(a, b):
                    with deep.lock:
                        return deep._match(a, b)
                sift = len(links)
                part, more = link_deep(part, names, image, match, {(i, j): len(m) for i, j, m in links}, rest)
                links += more
                print(f"[encaixe] piso {floor}: {sift} ligações pelo SIFT, {len(more)} pela estrutura", flush=True)
                from .structure import tidy
                tidy()
            across = sum(names[i] != names[j] for i, j, _ in links)
            if not across:
                continue
            b = Bundle(part, names, tracks(part, links))
            error, joined = max(error, b.run(rest)), joined + across
            b.anchor()
            phi[at], C[at] = b.phi, b.C
        if not joined:  # nada em comum: não há o que encaixar
            return self._refuse(key, None, "sem nada em comum")

        fine = [moved(f, a, c) for f, a, c in zip(frames, phi, C)]
        after = {}
        for k in metas:
            rest()
            pts, desc, _ = build_cloud([f for f, r in zip(fine, rec) if r == k])
            if len(pts) > 15000:
                pick = np.random.default_rng(0).choice(len(pts), 15000, replace=False)
                pts, desc = pts[pick], desc[pick]
            after[k] = (pts, desc)
        shift = max(float(np.linalg.norm((C - np.array([f.C for f in frames]))[rec == k][:, [0, 2]].mean(0))) for k in metas)
        quality = {**compare(frames, rec, clouds, after, rest), "erro_px": round(error, 2), "maior_mudanca_cm": round(100 * shift)}
        print(f"[encaixe] {quality}", flush=True)
        if not better(quality, error, shift) or any(len(after[k][0]) < 0.6 * len(clouds[k][0]) for k in metas):
            return self._refuse(key, quality, "não ficou melhor, continua como estava")

        self._save(key, quality, frames, fine, rec, floors, metas, after, phi, C, rest)
        return "pronto"

    def _refuse(self, key: str, quality: dict | None, why: str) -> str:
        self.refused = {"key": key, "quality": quality, "why": why}
        (self.root / "recusado.json").write_text(json.dumps(self.refused), encoding="utf-8")
        return why

    def _save(self, key, quality, frames, fine, rec, floors, metas, clouds, phi, C, rest):
        new = self.root / "em-construcao"
        shutil.rmtree(new, ignore_errors=True)
        walls = None
        for k in metas:
            d = new / "gravacoes" / k
            d.mkdir(parents=True)
            own = [f for f, r in zip(fine, rec) if r == k]
            out = []
            for m, f in zip(metas[k], own):
                M = np.eye(4)
                M[:3, :3], M[:3, 3] = f.R_wc @ np.diag([1.0, -1.0, -1.0]), f.C
                out.append({**m, "m": M.T.ravel().tolist()})
            (d / "meta.json").write_text(json.dumps(out))
            np.savez(d / "cloud.npz", pts=clouds[k][0], desc=clouds[k][1], flip=self.vps.flip)
            if k in self.vps.trails:
                (d / "trail.json").write_text(json.dumps({**self.vps.trails[k], **self.vps.describe(out)}))
        walls = Walls(VPS(new / "gravacoes"), self.walls.depth, self.vps.root)
        for k in metas:
            rest()
            if not walls.compute(new / "gravacoes" / k):
                print(f"[encaixe] {k}: sem paredes")
        np.savez(new / "fotos.npz", rec=rec, floor=np.array([floors[k] for k in rec]), C0=np.array([f.C for f in frames]), C=C, phi=phi)
        (new / "info.json").write_text(json.dumps({"key": key, "quality": quality}), encoding="utf-8")
        del walls
        dst = self.root / time.strftime("%Y%m%d-%H%M%S")
        new.rename(dst)
        self.layers = [Layer(dst, self.vps.root, self.walls.depth), *self.layers[:1]]
        keep = {x.version for x in self.layers}
        for d in self.root.iterdir():
            if d.is_dir() and d.name not in keep:
                shutil.rmtree(d, ignore_errors=True)
