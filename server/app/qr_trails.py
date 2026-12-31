"""Percursos pedonais em metros, no plano do chão e com origem no QR inicial."""

import json
import math
import threading
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

from pydantic import UUID4, BaseModel, Field


class Point(BaseModel):
    x: float = Field(ge=-1000, le=1000)
    z: float = Field(ge=-1000, le=1000)


def distance(a: Point, b: Point) -> float:
    return math.hypot(a.x - b.x, a.z - b.z)


def length(points: list[Point]) -> float:
    return sum(distance(a, b) for a, b in zip(points, points[1:]))


class Trail(BaseModel):
    qr: str = Field(pattern=r"^[A-Z0-9-]{1,12}$")
    out: list[Point] = Field(min_length=2, max_length=1500)
    back: list[Point] = Field(min_length=2, max_length=1500)

    def summary(self) -> dict:
        if distance(self.out[0], self.out[-1]) < 1.49 or length(self.back) < 1.49:
            raise ValueError("Grava pelo menos 1,5 m de ida e de volta")
        if distance(self.out[-1], self.back[0]) > 0.02 or distance(self.out[0], self.back[-1]) > 1.01:
            raise ValueError("A volta tem de ligar o fim da ida ao ponto de partida")
        return {"outMetres": round(length(self.out), 2), "backMetres": round(length(self.back), 2)}


class QrTrails:
    def __init__(self, folder: Path):
        self.folder = folder
        self.lock = threading.Lock()

    def get(self, trail_id: UUID4) -> dict | None:
        try:
            return json.loads((self.folder / f"{trail_id}.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def save(self, trail_id: UUID4, trail: Trail) -> dict:
        summary = trail.summary()
        payload = trail.model_dump()
        with self.lock:
            old = self.get(trail_id)
            if old:
                if all(old.get(k) == payload.get(k) for k in Trail.model_fields):
                    return old
                raise FileExistsError("Já existe outro percurso com este identificador")
            self.folder.mkdir(parents=True, exist_ok=True)
            record = {"id": str(trail_id), "created": datetime.now(timezone.utc).isoformat(), **payload, **summary}
            file = NamedTemporaryFile(dir=self.folder, suffix=".tmp", delete=False, mode="w", encoding="utf-8")
            tmp = Path(file.name)
            try:
                with file:
                    json.dump(record, file, allow_nan=False)
                tmp.replace(self.folder / f"{trail_id}.json")
            finally:
                tmp.unlink(missing_ok=True)
            return record
