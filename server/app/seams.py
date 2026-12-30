"""Saltos do AR a meio de uma volta: as imagens dizem quanto o AR rodou.

Quando o AR salta a varrer (num corredor estreito e liso, 18/12), a app já não deita a volta fora: marca a foto onde
o salto aconteceu ("costura") e continua. As fotos de antes estão certas no mapa; as de depois podem estar rodadas.
Aqui comparam-se fotos de um lado e do outro da costura: duas fotos da volta são tiradas quase do mesmo ponto, por isso
a rotação entre elas sai das direções dos pontos em comum, sem precisar de distâncias.

Medido no PC com as voltas dos Labs 3.1, 3.2 e 3.5 da ESTG e saltos simulados: quando responde, erra 0,2 a 2°
(pior 4°). Se não houver fotos com detalhes em comum dos dois lados, não responde, e a volta tem de se repetir:
uma volta torta por dentro estraga o reconhecimento sem dar sinal (o servidor não o via na "consistência").
"""

from __future__ import annotations

import cv2
import numpy as np

from .positioning import Frame, pair_matches, rot_y

MIN_MATCHES = 25   # pontos em comum para um par de fotos contar
AGREE = 3.0        # graus: as estimativas têm de concordar entre si
MIN_PAIRS = 2      # pares de fotos que concordam, no mínimo
WINDOW = 40.0      # graus: só se comparam fotos que, pelo AR, olham para lados parecidos
MAX_PAIRS = 40     # pares por costura (cada um leva uns milissegundos na placa gráfica)


def _mat(meta: dict) -> np.ndarray:
    return np.array(meta["m"], np.float64).reshape(4, 4).T


def _bearings(f: Frame, idx: np.ndarray) -> np.ndarray:
    b = np.c_[(f.uv[idx] - f.K[:2, 2]) / f.K[[0, 1], [0, 1]], np.ones(len(idx))]
    return b / np.linalg.norm(b, axis=1, keepdims=True)


def _kabsch(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    U, _, Vt = np.linalg.svd(b.T @ a)
    return U @ np.diag([1, 1, np.sign(np.linalg.det(U @ Vt))]) @ Vt


def rotation_only(f: Frame, g: Frame, m: np.ndarray) -> np.ndarray | None:
    """Rotação câmara f -> câmara g (OpenCV, x_g = R x_f) pelas direções dos pontos em comum, com RANSAC."""
    a, b = _bearings(f, m[:, 0]), _bearings(g, m[:, 1])
    rng = np.random.default_rng(0)
    best = None
    for _ in range(300):
        s = rng.choice(len(a), 3, replace=False)
        R = _kabsch(a[s], b[s])
        ok = ((a @ R.T) * b).sum(1) > np.cos(np.radians(0.5))
        if best is None or ok.sum() > best.sum():
            best = ok
    return _kabsch(a[best], b[best]) if best is not None and best.sum() >= MIN_MATCHES else None


def essential(f: Frame, g: Frame, m: np.ndarray) -> np.ndarray | None:
    """O mesmo pela matriz essencial (melhor quando as duas fotos estão mais afastadas)."""
    a, b = f.uv[m[:, 0]], g.uv[m[:, 1]]
    E, mask = cv2.findEssentialMat(a, b, f.K, cv2.RANSAC, 0.999, 1.0)
    if E is None or E.shape != (3, 3):
        return None
    n, R, _, _ = cv2.recoverPose(E, a, b, f.K, mask=mask)
    return R if n >= MIN_MATCHES else None


def seam_turn(frames: list[Frame], before: range, after: range, near: int = 6) -> tuple[float, int] | None:
    """Quanto é preciso rodar (graus, à volta da vertical) as fotos de 'after' para baterem certo com as de 'before'.
    Usa as fotos junto à costura e, no fim da volta, as que voltam a ver o princípio. None se as imagens não chegam."""
    # Pares de fotos que olham para o mesmo lado (pelo AR, que pode estar desacertado até uns 40°), os mais parecidos
    # primeiro; e as vizinhas da costura. Simulador, 18/12: logo a seguir ao salto ficaram 54° sem fotos, e as fotos que
    # viam o mesmo que as de antes vinham só no fim da volta.
    look = [np.degrees(np.arctan2(f.R_wc[0, 2], f.R_wc[2, 2])) for f in frames]
    diff = lambda i, j: abs((look[i] - look[j] + 180) % 360 - 180)  # noqa: E731
    pairs = sorted(((i, j) for i in before for j in after if diff(i, j) < WINDOW), key=lambda p: diff(*p))[:MAX_PAIRS]
    pairs += [(i, j) for i in before for j in after if j - i <= near and (i, j) not in pairs]
    est = []
    for i, j in pairs:
        f, g = frames[i], frames[j]
        m = pair_matches(f, g)
        if len(m) < MIN_MATCHES:
            continue
        for fn in (rotation_only, essential):
            R = fn(f, g, m)
            if R is None:
                continue
            Rwc_g = (f.R_wc @ R.T)            # câmara g -> mundo, pelas imagens
            D = Rwc_g @ g.R_wc.T              # o que falta rodar o mundo das fotos de depois
            if np.degrees(np.arccos(np.clip(D[1, 1], -1, 1))) > 5:  # o AR sabe onde é "para baixo": não pode inclinar
                continue
            est.append(np.degrees(np.arctan2(D[0, 2], D[0, 0])))
    if len(est) < MIN_PAIRS:
        return None
    est = np.array(est)
    mid = float(np.median(est))
    agree = np.abs(est - mid) < AGREE
    if agree.sum() < MIN_PAIRS or agree.mean() < 0.5:
        return None
    return float(np.mean(est[agree])), int(agree.sum())


def mend(frames: list[Frame], metas: list[dict], seams: list[int]) -> tuple[list[dict], list[dict]] | None:
    """Corrige as fotos depois de cada costura (roda-as à volta da 1.ª foto depois do salto). Mexe também nas poses dos
    'frames'. Devolve (metas corrigidas, o que se fez em cada costura), ou None se alguma costura não se confirma."""
    metas = [dict(m) for m in metas]
    cuts = sorted({int(s) for s in seams if 0 < int(s) < len(frames)})
    done = []
    for k, h in enumerate(cuts):
        end = cuts[k + 1] if k + 1 < len(cuts) else len(frames)
        r = seam_turn(frames, range(0, h), range(h, end))
        if r is None:
            return None
        turn, pairs = r
        W = np.eye(4)
        W[:3, :3] = rot_y(np.radians(turn))
        pivot = _mat(metas[h])[:3, 3].copy()
        W[:3, 3] = pivot - W[:3, :3] @ pivot
        W[1, 3] = 0.0
        for i in range(h, len(frames)):
            metas[i] = {**metas[i], "m": (W @ _mat(metas[i])).T.ravel().tolist()}
            frames[i].set_pose(metas[i])
        done.append({"at": h, "turn": round(turn, 1), "pairs": pairs, "pivot": {"x": round(float(pivot[0]), 3), "z": round(float(pivot[2]), 3)}})
    return metas, done


