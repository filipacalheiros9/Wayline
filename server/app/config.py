"""Pastas e portas."""

import os
from pathlib import Path

SERVER = Path(__file__).resolve().parent.parent
WEB = SERVER.parent / "web"
DATA = Path(os.environ.get("NAV_DATA", SERVER / "data"))  # NAV_DATA: outra pasta, para experiências
MAP_FILE = DATA / "map.json"
CLOUDS = DATA / "clouds"  # fotos e pontos 3D de cada local (localização visual)
CERT_DIR = DATA / "cert"
BACKUPS = DATA / "backups"  # cópias do mapa, varrimentos e caminhos
FITTED = DATA / "encaixe"   # gravações encaixadas umas nas outras, para o visitante (calculado, pode apagar-se)
LEARNED = DATA / "aprendidas"  # vistas que a app guardou sozinha quando sabia onde estava (ver structure.py)
FAILED = DATA / "falhas"    # fotos das últimas tentativas em que não se reconheceu o sítio, para estudar
REMOVED = DATA / "apagados"  # o que se apagou por último, para se poder desfazer
PIN_FILE = DATA / "pin.json"
QR_FILE = DATA / "qr.json"  # o próximo número de QR code

HTTPS_PORT = 8443  # telemóveis
HTTP_PORT = 8000   # só no próprio PC

for folder in (DATA, CLOUDS, CERT_DIR, BACKUPS, REMOVED, FITTED, FAILED, LEARNED):
    folder.mkdir(parents=True, exist_ok=True)
