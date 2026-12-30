# Só as bibliotecas: o código, a página e os dados montam-se do disco (docker-compose.yml),
# por isso mudar o código não obriga a reconstruir, e as fotos da casa nunca entram na imagem.
FROM python:3.14-slim
ENV PYTHONUNBUFFERED=1 PYTHONIOENCODING=utf-8 PIP_NO_CACHE_DIR=1
COPY server/requirements.txt /tmp/requirements.txt
RUN pip install -r /tmp/requirements.txt && rm /tmp/requirements.txt
WORKDIR /app/server
CMD ["python", "-u", "server.py"]
