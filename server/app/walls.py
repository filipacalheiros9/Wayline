"""Paredes: o que pode tapar a linha, calculado a partir das fotos de varrer e de gravar caminhos.

1. Um modelo (Depth Anything V2 Small) estima a distância de cada pixel, mas sem escala. Os pontos 3D que já se conhecem
   em cada foto (ver positioning.py) dão a escala em metros.
2. As fotos todas de uma gravação juntam-se num volume de cubos de 5 cm: cada um fica livre, ocupado ou desconhecido.
   Guarda-se em walls.npz, na pasta da gravação, e por isso apaga-se, repõe-se e copia-se com ela.
3. Somam-se os volumes do piso e cada quadrado do chão fica com a altura do que lá está (0 = nada). O telemóvel recebe
   caixas com essas alturas e usa-as, invisíveis, para tapar a linha.

Na dúvida não se tapa: só conta o que foi visto com confiança, e por onde se andou está sempre livre.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

import cv2
import numpy as np
import torch

from .positioning import Frame, VPS, decode, project

MODEL_ID = "depth-anything/Depth-Anything-V2-Small-hf"
SHORT_SIDE, PATCH = 392, 14
MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)

CELL = 0.05                      # lado de cada quadrado (m)
LEVELS = np.arange(0.15, 2, 0.1)  # alturas a que se olha (m acima do chão)
FAR = 4.0                        # para lá disto a distância já não é de fiar (m)
BAND = 0.1                       # espessura que se conhece para lá de uma superfície (m), mais 2% da distância
SLANT, AROUND = 0.25, 51         # inclinação mínima de uma superfície, e pixels à volta em que se procura a mais de frente
SURE = 0.5                       # quanto é preciso ter visto um cubo para contar com ele (soma de 1/distância)
WALL, TALL = 2.3, 1.2            # o que passa de TALL conta como parede, com a altura WALL
CLEAR = 0.25                     # m livres à volta de onde se andou: mais do que meia largura da linha (19 cm, ar/ribbon.js)
SPECK = 16                       # manchas com menos quadrados do que isto (0,04 m²) são ruído
VOTES = 2                        # fotos que têm de ver um cubo como sólido: uma estimativa errada sozinha não faz parede


class Depth:
    def __init__(self):
        self.device = "cuda" if torch.cuda.is_available() else "cpu"
        self._net = None

    @property
    def net(self):
        if self._net is None:
            from transformers import AutoModelForDepthEstimation as Auto
            try:
                net = Auto.from_pretrained(MODEL_ID, local_files_only=True)
            except OSError:
                print(f"A descarregar o modelo {MODEL_ID} (100 MB, só na primeira vez)...")
                net = Auto.from_pretrained(MODEL_ID)
            self._net = net.to(self.device).eval()  # sem half(): na GTX 1650 dá valores inválidos
        return self._net

    @torch.inference_mode()
    def __call__(self, bgr: np.ndarray) -> np.ndarray:
        """Quanto maior, mais perto (1/distância, a menos de uma escala e de uma constante)."""
        h, w = bgr.shape[:2]
        s = SHORT_SIDE / min(h, w)
        size = round(w * s / PATCH) * PATCH, round(h * s / PATCH) * PATCH
        x = cv2.cvtColor(cv2.resize(bgr, size, interpolation=cv2.INTER_CUBIC), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
        x = torch.from_numpy(((x - MEAN) / STD).transpose(2, 0, 1))[None].to(self.device)
        return self.net(pixel_values=x).predicted_depth[0].float().cpu().numpy()


def fit_scale(d: np.ndarray, z: np.ndarray) -> np.ndarray | None:
    """(a, b) tal que 1/z = a·d + b, sem se deixar enganar por pontos errados. None se não for de fiar."""
    if len(d) < 12:
        return None
    rng, iz, best = np.random.default_rng(0), 1 / z, None
    for _ in range(300):
        i, j = rng.choice(len(d), 2, replace=False)
        if abs(d[i] - d[j]) < 1e-3:
            continue
        a = (iz[i] - iz[j]) / (d[i] - d[j])
        ok = np.abs(a * d + iz[i] - a * d[i] - iz) < 0.08 * iz
        if a > 0 and (best is None or ok.sum() > best.sum()):
            best = ok
    for _ in range(5):
        if best is None or best.sum() < 8:
            return None
        A = np.c_[d[best], np.ones(best.sum())] / iz[best][:, None]
        s = np.linalg.lstsq(A, np.ones(best.sum()), rcond=None)[0]
        best = np.abs(s @ [d, np.ones(len(d))] - iz) < 0.1 * iz
    err = np.abs(1 / np.maximum(s @ [d, np.ones(len(d))], 0.05) - z)
    return s if s[0] > 0 and np.median(err) < 0.12 * np.median(z) else None


def known_points(f: Frame, pts: np.ndarray, desc: np.ndarray, size: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
    """Pontos 3D da nuvem que se veem mesmo nesta foto: (pixels, distâncias)."""
    uv, z = project(f.P, pts)
    k = np.where((z > 0.2) & (uv > 0).all(1) & (uv < [size[1], size[0]]).all(1))[0]
    if not len(k) or not len(f.uv):
        return np.zeros((0, 2)), np.zeros(0)
    near = np.linalg.norm(uv[k][:, None] - f.uv[None], axis=2) < 4
    k = k[(near & (desc[k] @ f.desc.T > 0.995)).any(1)]
    _, u = np.unique(pts[k].round(4), axis=0, return_index=True)
    return uv[k[u]], z[k[u]]


def floor_height(views: list[dict]) -> float | None:
    """Altura do chão nesta gravação: onde há mais superfície horizontal abaixo do telemóvel."""
    ys = []
    for v in views:
        z, f = v["z"], v["f"]
        H, W = z.shape
        i, j = np.mgrid[0:H:6, 0:W:6]
        q = z[i, j]
        c = np.stack([((j + 0.5) * v["sx"] - f.K[0, 2]) / f.K[0, 0] * q, ((i + 0.5) * v["sy"] - f.K[1, 2]) / f.K[1, 1] * q, q], -1)
        p = c @ f.R_wc.T + f.C
        n = np.cross(p[1:, :-1] - p[:-1, :-1], p[:-1, 1:] - p[:-1, :-1])
        flat = np.abs(n[..., 1]) > 0.93 * (np.linalg.norm(n, axis=-1) + 1e-9)
        p = p[:-1, :-1]
        ys.append(p[flat & (q[:-1, :-1] < 3) & (p[..., 1] < f.C[1] - 0.9)][:, 1])
    ys = np.concatenate(ys)
    if len(ys) < 500:
        return None
    top = np.mean([v["f"].C[1] for v in views])
    n, e = np.histogram(ys, bins=np.arange(top - 2.2, top - 0.8, 0.02))
    return float(e[np.convolve(n, np.ones(5), "same").argmax()] + 0.01)


def facing(d: torch.Tensor, v: dict) -> torch.Tensor:
    """Quanto cada superfície está virada para a câmara: 1 = de frente, perto de 0 = de raspão (nunca menos de 0,25)."""
    f, (H, W) = v["f"], d.shape
    i, j = torch.meshgrid(torch.arange(H, device=d.device), torch.arange(W, device=d.device), indexing="ij")
    ray = torch.stack([((j + 0.5) * v["sx"] - f.K[0, 2]) / f.K[0, 0], ((i + 0.5) * v["sy"] - f.K[1, 2]) / f.K[1, 1], torch.ones_like(d)], -1).float()
    p, s, out = ray * d[..., None], 3, torch.ones_like(d)
    n = torch.linalg.cross(p[s:-s, 2 * s:] - p[s:-s, :-2 * s], p[2 * s:, s:-s] - p[:-2 * s, s:-s])
    out[s:-s, s:-s] = (n * ray[s:-s, s:-s]).sum(-1).abs() / (n.norm(dim=-1) * ray[s:-s, s:-s].norm(dim=-1) + 1e-9)
    # num contorno a inclinação sai errada: vale a mais de frente que houver à volta
    return torch.nn.functional.max_pool2d(out[None, None], AROUND, 1, AROUND // 2)[0, 0].clamp(min=SLANT)


def fuse(views: list[dict], floor: float, device: str) -> tuple[np.ndarray, np.ndarray, tuple[int, int]]:
    """(soma, peso, canto): soma < 0 = cubo ocupado. Eixos: altura, z, x. O canto vem em quadrados do mapa."""
    C = np.array([v["f"].C for v in views])
    x0, z0 = (int(np.floor((C[:, a].min() - FAR) / CELL)) for a in (0, 2))
    x1, z1 = (int(np.ceil((C[:, a].max() + FAR) / CELL)) for a in (0, 2))
    y, z, x = (torch.tensor(v, dtype=torch.float32, device=device) for v in (LEVELS + floor, (np.arange(z0, z1) + 0.5) * CELL, (np.arange(x0, x1) + 0.5) * CELL))
    Y, Z, X = torch.meshgrid(y, z, x, indexing="ij")
    P = torch.stack([X, Y, Z], -1).reshape(-1, 3)
    total, weight, votes = (torch.zeros(len(P), device=device) for _ in range(3))
    pool = torch.nn.functional.max_pool2d
    for v in views:
        f, d = v["f"], torch.tensor(v["z"], dtype=torch.float32, device=device)
        H, W = d.shape
        c = (P - torch.tensor(f.C, dtype=torch.float32, device=device)) @ torch.tensor(f.R_wc, dtype=torch.float32, device=device)
        deep = c[:, 2]
        i = torch.where((deep > 0.25) & (deep < FAR))[0]
        c, deep = c[i], deep[i]
        u = ((c[:, 0] / deep * f.K[0, 0] + f.K[0, 2]) / v["sx"]).long()
        w = ((c[:, 1] / deep * f.K[1, 1] + f.K[1, 2]) / v["sy"]).long()
        ok = (u >= 3) & (u < W - 3) & (w >= 3) & (w < H - 3)
        i, deep, u, w = i[ok], deep[ok], u[ok], w[ok]
        # nos contornos a distância salta e o modelo arredonda-a: não se usa
        edge = (pool(d[None, None], 9, 1, 4) + pool(-d[None, None], 9, 1, 4))[0, 0] / d
        seen = d[w, u]
        # para lá da superfície só se conhece uma espessura pequena, medida a direito: de raspão, é mais ao longo do olhar
        ahead, band = seen - deep, (BAND + 0.02 * seen) / facing(d, v)[w, u]
        ok = (ahead > -band) & (edge[w, u] < 0.25)
        k = 1 / deep[ok].clamp(min=0.7)
        total[i[ok]] += k * (ahead[ok] / band[ok]).clamp(max=1)
        weight[i[ok]] += k
        votes[i[ok & (ahead < 0)]] += 1  # esta foto diz que o cubo é sólido
    shape = len(LEVELS), z1 - z0, x1 - x0
    return total.reshape(shape).cpu().numpy(), weight.reshape(shape).cpu().numpy(), (x0, z0), votes.reshape(shape).cpu().numpy()


def heights(total: np.ndarray, weight: np.ndarray, votes: np.ndarray | None = None) -> np.ndarray:
    """Altura do que está em cada quadrado. Tem de estar ocupado de baixo até lá: um tampo de mesa não conta."""
    known = weight > SURE
    full = known & (total < 0) & (True if votes is None else votes >= VOTES)
    count, filled = known.cumsum(0), full.cumsum(0)
    good = full & (filled >= 0.5 * count) & (filled >= 3)
    top = np.where(good.any(0), LEVELS[len(LEVELS) - 1 - good[::-1].argmax(0)] + 0.05, 0)
    return np.where(top > TALL, WALL, top)


def clear_path(h: np.ndarray, corner: tuple[int, int], points: np.ndarray):
    """Por onde se andou não há paredes, e manchas pequenas são ruído."""
    free = np.ones(h.shape, np.uint8)
    for x, z in points:
        i, j = round(x / CELL - corner[0]), round(z / CELL - corner[1])
        if -20 < i < h.shape[1] + 20 and -20 < j < h.shape[0] + 20:
            cv2.circle(free, (i, j), round(CLEAR / CELL), 0, -1)
    h = h * free
    n, label, stats, _ = cv2.connectedComponentsWithStats((h > 0).astype(np.uint8), connectivity=8)
    small = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] < SPECK]
    return np.where(np.isin(label, small), 0, h)


def boxes(h: np.ndarray, corner: tuple[int, int]) -> list[list[float]]:
    """Junta os quadrados da mesma altura em retângulos: [x, z, largura, fundo, altura], com (x, z) no canto."""
    h = np.where(h >= WALL, WALL, np.floor(h / 0.2 + 1e-6) * 0.2)
    left, out = h.copy(), []
    for j, i in zip(*np.nonzero(h)):
        v = left[j, i]
        if not v:
            continue
        w = 1
        while i + w < h.shape[1] and left[j, i + w] == v:
            w += 1
        d = 1
        while j + d < h.shape[0] and (left[j + d, i:i + w] == v).all():
            d += 1
        left[j:j + d, i:i + w] = 0
        out.append([round(float(n), 2) for n in ((corner[0] + i) * CELL, (corner[1] + j) * CELL, w * CELL, d * CELL, v)])
    return out


class Walls:
    """Calcula em segundo plano as gravações que ainda não têm volume e responde com as caixas de cada piso."""

    def __init__(self, vps: VPS, depth=None, photos: Path | None = None, structure=None):
        """photos: pasta das fotos, se não estiverem com as nuvens (ver fitting.py)."""
        self.vps, self.depth, self.photos = vps, depth or Depth(), photos or vps.root
        self.structure = structure  # ver structure.py: aproveita as distâncias já calculadas
        self.lock, self.wake, self.failed, self.checked = threading.Lock(), threading.Event(), set(), {}
        self.cache: tuple[object, dict] = (None, {})
        self.thread: threading.Thread | None = None

    # ---------- uma gravação ----------
    def views(self, folder: Path) -> list[dict]:
        """As fotos da gravação com a distância de cada pixel em metros (só as que se conseguem acertar)."""
        with np.load(folder / "cloud.npz") as z:
            pts, desc, flip, views = z["pts"], z["desc"], bool(z["flip"]), []
        metas = json.loads((folder / "meta.json").read_text())
        for i, m in enumerate(metas):
            raw = (self.photos / folder.name / f"{i:03d}.jpg").read_bytes()
            f, img = Frame(decode(raw), m, flip), cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
            img = np.ascontiguousarray(img[::-1] if flip else img)
            turned = f.R[1, 1] > 0  # telemóvel ao contrário: o modelo precisa da foto direita
            d = self.depth(np.ascontiguousarray(img[::-1, ::-1]) if turned else img)
            d = np.ascontiguousarray(d[::-1, ::-1]) if turned else d
            sx, sy = img.shape[1] / d.shape[1], img.shape[0] / d.shape[0]
            uv, dist = known_points(f, pts, desc, img.shape[:2])
            if not len(uv):
                continue
            at = np.clip((uv / [sx, sy]).astype(int), 0, [d.shape[1] - 1, d.shape[0] - 1])
            s = fit_scale(d[at[:, 1], at[:, 0]], dist)
            if s is not None:
                views.append({"i": i, "f": f, "z": 1 / np.maximum(s[0] * d + s[1], 1 / 12), "sx": sx, "sy": sy})
        return views

    def compute(self, folder: Path) -> bool:
        views, metas = self.views(folder), json.loads((folder / "meta.json").read_text())
        if self.structure:
            self.structure.save(folder, views)
        floor = floor_height(views) if len(views) >= 4 else None
        if floor is None:
            return False
        total, weight, corner, votes = fuse(views, floor, self.depth.device)
        cams = np.array([m["m"] for m in metas], float)[:, [12, 14]]
        tmp = folder / "walls.tmp.npz"
        np.savez_compressed(tmp, total=total.astype(np.float16), weight=weight.astype(np.float16), votes=votes.astype(np.uint8), corner=corner, cams=cams)
        tmp.replace(folder / "walls.npz")
        return True

    # ---------- segundo plano ----------
    def waiting(self) -> list[str]:
        need = ["walls.npz"] + ["estrutura.npz"] * bool(self.structure)
        return [k for k in list(self.vps.clouds) if self.stamp(k) not in self.failed
                and not (all((self.vps.root / k / f).exists() for f in need) and self.current(k))]

    def current(self, name: str) -> bool:
        """As paredes desta gravação já têm os votos de cada foto (VOTES)? As de antes calculam-se outra vez, sozinhas."""
        f = self.vps.root / name / "walls.npz"
        key = (name, f.stat().st_mtime_ns)
        if key not in self.checked:
            try:
                with np.load(f) as z:
                    self.checked[key] = "votes" in z.files
            except Exception:
                self.checked[key] = False
        return self.checked[key]

    def stamp(self, name: str):
        f = self.vps.root / name / "cloud.npz"
        return name, f.stat().st_mtime_ns if f.exists() else 0

    def refresh(self):
        """Há gravações novas: calcula-as assim que puder."""
        if self.thread is None:
            self.thread = threading.Thread(target=self._work, daemon=True)
            self.thread.start()
        self.wake.set()

    def _work(self):
        while True:
            self.wake.wait()
            self.wake.clear()
            while todo := self.waiting():
                stamp = self.stamp(todo[0])
                try:
                    ok = self.compute(self.vps.root / todo[0])
                except Exception as e:  # apagada a meio, sem modelo...: a app funciona na mesma, sem esconder a linha
                    ok = False
                    print(f"[paredes] {todo[0]}: {type(e).__name__} {str(e)[:200]}")
                if not ok and todo[0] in self.vps.clouds:  # apagada a meio não é falha: se voltar, tenta-se outra vez
                    self.failed.add(stamp)
                print(f"[paredes] {todo[0]}: {'calculadas' if ok else 'não deu'}", flush=True)
            if torch.cuda.is_available():
                torch.cuda.empty_cache()  # ver structure.tidy

    # ---------- resposta ----------
    def plan(self, floor_of: dict[str, int], paths: dict[int, list]) -> dict[int, list]:
        """floor_of: piso de cada gravação; paths: pontos por onde se anda, por piso (ficam sempre livres)."""
        names = [k for k in sorted(floor_of) if (self.vps.root / k / "walls.npz").exists()]
        key = json.dumps([[*self.stamp(k), floor_of[k]] for k in names]) + json.dumps(paths)
        with self.lock:
            if self.cache[0] == key:
                return self.cache[1]
            out = {}
            for floor in sorted({floor_of[k] for k in names}):
                vols = []
                for k in (k for k in names if floor_of[k] == floor):
                    with np.load(self.vps.root / k / "walls.npz") as z:
                        vols.append({n: z[n] for n in z.files})
                lo = np.min([v["corner"] for v in vols], 0)
                hi = np.max([v["corner"] + np.array(v["total"].shape)[[2, 1]] for v in vols], 0)
                total, weight, votes = (np.zeros((len(LEVELS), hi[1] - lo[1], hi[0] - lo[0]), np.float32) for _ in range(3))
                for v in vols:
                    i, j = v["corner"] - lo
                    part = np.s_[:, j:j + v["total"].shape[1], i:i + v["total"].shape[2]]
                    total[part] += v["total"]
                    weight[part] += v["weight"]
                    votes[part] += v["votes"] if "votes" in v else VOTES  # gravações antigas: como antes
                walked = np.concatenate([v["cams"] for v in vols] + [np.array(paths.get(floor) or np.zeros((0, 2)), float).reshape(-1, 2)])
                out[floor] = boxes(clear_path(heights(total, weight, votes), tuple(lo), walked), tuple(lo))
            self.cache = (key, out)
            return out
