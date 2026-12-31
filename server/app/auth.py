"""PIN da gestão. Quem só navega não precisa dele: só os pedidos que mudam dados o exigem.

O PIN define-se na primeira vez que se abre /gestao e guarda-se cifrado em data/pin.json (fora do código).
Muda-se em /gestao, Sistema. Quem se esquecer dele apaga esse ficheiro no PC e escolhe outro.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import time
from pathlib import Path

COOKIE = "gestao"
OPEN = {"/api/vps", "/api/qr", "/api/log", "/api/gestao/entrar"}  # o visitante usa estes
TRIES, WAIT = 5, 30  # tentativas seguidas, e segundos de espera depois delas


class Pin:
    def __init__(self, file: Path):
        self.file, self.fails, self.until = file, 0, 0.0
        self.data = json.loads(file.read_text()) if file.exists() else None

    @property
    def defined(self) -> bool:
        return self.data is not None

    @staticmethod
    def _hash(pin: str, salt: str) -> str:
        return hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), 200_000).hex()

    def enter(self, pin: str) -> str:
        """Devolve a chave da sessão. Sem PIN definido, este passa a ser o PIN."""
        if not re.fullmatch(r"\d{4}", pin):
            raise ValueError("O PIN tem 4 algarismos")
        if time.monotonic() < self.until:
            raise ValueError(f"Demasiadas tentativas. Espera {int(self.until - time.monotonic()) + 1} segundos")
        if not self.defined:
            self._set(pin)
        if not hmac.compare_digest(self._hash(pin, self.data["salt"]), self.data["hash"]):
            self.fails += 1
            if self.fails >= TRIES:
                self.fails, self.until = 0, time.monotonic() + WAIT
            raise ValueError("PIN errado")
        self.fails = 0
        return self.data["key"]

    def _set(self, pin: str):
        salt = secrets.token_hex(16)
        self.data = {"salt": salt, "hash": self._hash(pin, salt), "key": secrets.token_hex(32)}
        self.file.write_text(json.dumps(self.data))

    def change(self, old: str, new: str) -> str:
        """Muda o PIN. Os outros aparelhos que estavam dentro têm de o escrever outra vez. Devolve a chave nova."""
        self.enter(old)
        if not re.fullmatch(r"\d{4}", new):
            raise ValueError("O PIN tem 4 algarismos")
        self._set(new)
        return self.data["key"]

    def valid(self, key: str | None) -> bool:
        return self.defined and key is not None and hmac.compare_digest(key, self.data["key"])

    def allows(self, method: str, path: str, key: str | None) -> bool:
        return method in ("GET", "HEAD", "OPTIONS") or not path.startswith("/api/") or path in OPEN or self.valid(key)
