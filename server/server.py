"""Arranca o servidor.

Correr:  .venv\\Scripts\\python.exe server.py      (ou, com Docker, na pasta de cima: docker compose up)
Depois abrir no telemóvel o endereço https://<IP-do-PC>:8443 que aparece no terminal.
"""

import asyncio
import os

import uvicorn

from app.api import app
from app.config import HTTP_PORT, HTTPS_PORT
from app.https import ensure_cert, local_ips


async def serve(cert: str, key: str):
    https = uvicorn.Config(app, host="0.0.0.0", port=HTTPS_PORT, ssl_certfile=cert, ssl_keyfile=key, log_level="warning")
    # HTTP só no próprio PC (localhost já conta como "seguro" para câmara/sensores)
    http = uvicorn.Config(app, host="127.0.0.1", port=HTTP_PORT, log_level="warning")
    await asyncio.gather(uvicorn.Server(https).serve(), uvicorn.Server(http).serve())


async def serve_docker():
    """No Docker: só HTTP, aberto ao contentor do ngrok, que dá o HTTPS com certificado válido."""
    await uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=HTTP_PORT, log_level="warning")).serve()


if __name__ == "__main__":
    if os.environ.get("NAV_DOCKER"):
        print("\n=== No Docker: o endereço para o telemóvel aparece nos registos do ngrok (url=https://...) ===\n")
        asyncio.run(serve_docker())
        raise SystemExit
    ips = local_ips()
    cert, key = ensure_cert(ips)
    print("\n=== Abre no telemóvel (mesma rede Wi-Fi) ===")
    for ip in ips:
        print(f"   https://{ip}:{HTTPS_PORT}")
    print(f"   (no PC, sem aviso de certificado: http://localhost:{HTTP_PORT})")
    print("O telemóvel vai avisar que o certificado não é de confiança: 'Avançadas' -> 'Continuar'.\n")
    asyncio.run(serve(str(cert), str(key)))
