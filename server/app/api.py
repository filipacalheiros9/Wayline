"""Pedidos da app (/api/...) e ficheiros da pasta web."""

from __future__ import annotations

import json
import shutil
import threading
import time

import cv2
import numpy as np
import torch
from fastapi import Body, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import UUID4

from . import qr, storage
from .auth import COOKIE, Pin
from .config import CLOUDS, DATA, FAILED, FITTED, HTTPS_PORT, LEARNED, PIN_FILE, QR_FILE, REMOVED, WEB
from .fitting import Fitting
from .https import local_ips
from .positioning import VPS, decode, session_to_map
from .qr_trails import QrTrails, Trail
from .structure import HALF, Structure
from .walls import Walls

app = FastAPI(title="Wayline")
vps = VPS(CLOUDS, REMOVED)
structure = Structure(CLOUDS, LEARNED)
walls = Walls(vps, structure=structure)


def floor_of(m: dict | None = None) -> dict[str, int]:
    """Piso de cada gravação que conta. Um local mudado de sítio à mão deixa de contar até ser varrido outra vez."""
    nodes = {n["id"]: n for n in (m or storage.load_map())["nodes"] if n["x"] is not None}
    return {k: vps.trails[k]["floor"] if k in vps.trails else nodes[k]["floor"] for k in list(vps.clouds)
            if k in vps.trails or k in nodes and not nodes[k]["moved"]}


fitting = Fitting(vps, walls, FITTED, floor_of)


def recordings_changed():
    """Chamar sempre que se grava, apaga ou repõe: as paredes e o encaixe refazem-se sozinhos, em segundo plano."""
    walls.refresh()
    fitting.refresh()


recordings_changed()


models = "a carregar"  # ou "prontos", ou "falharam": mostra-se em /gestao, Sistema


def get_ready():
    """Deixa os modelos prontos, sem atrasar o arranque. Se algum faltar, o método rápido continua a funcionar."""
    global models
    try:
        t = time.monotonic()
        walls.depth(np.zeros((640, 295, 3), np.uint8))
        structure.warm_up()  # (devolve também a cache das duas)
        models = "prontos"
        print(f"Modelos prontos em {time.monotonic() - t:.0f} s", flush=True)
    except Exception as e:
        models = "falharam"
        print(f"Os modelos não carregaram ({type(e).__name__}: {str(e)[:150]}). Sem eles não há segunda tentativa.", flush=True)


threading.Thread(target=get_ready, daemon=True).start()
pin = Pin(PIN_FILE)
qr_numbers = qr.Numbers(QR_FILE)
qr_trails = QrTrails(DATA / "percursos-qr")
MAX_QR = 40  # de uma vez: 20 folhas
print(f"{len(vps.clouds)} locais e caminhos reconhecíveis. Contas em: {walls.depth.device}"
      f"{' (' + torch.cuda.get_device_name(0) + ', meia precisão: ' + ('sim' if HALF else 'não') + ')' if torch.cuda.is_available() else ''}")


PAGES = {"/", "/index.html", "/gestao", "/gestao.html", "/js/navigation/navigator.js", "/js/mapping/mapper.js"}


@app.middleware("http")
async def guard(request: Request, call_next):
    if not pin.allows(request.method, request.url.path, request.cookies.get(COOKIE)):
        return JSONResponse({"detail": "É preciso entrar na gestão com o PIN"}, 401)
    if request.url.path in PAGES:  # para saber se o telemóvel tem o código novo (recarregou a página)
        print(f"[pagina] {request.url.path} pedida por {request.headers.get('user-agent', '?')[:60]}", flush=True)
    resp = await call_next(request)
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.post("/api/log")
def client_log(msg: str = Body(..., embed=True)):
    """Mensagens do telemóvel (para perceber falhas sem ter de o ligar ao PC)."""
    print("[telemovel]", msg[:500].encode("ascii", "replace").decode())
    return {"ok": True}


# ---------------- gestão ----------------
@app.get("/gestao")
def gestao():
    return FileResponse(WEB / "gestao.html")


@app.get("/api/gestao")
def session(request: Request):
    return {"defined": pin.defined, "inside": pin.valid(request.cookies.get(COOKIE)), "address": f"https://{local_ips()[0]}:{HTTPS_PORT}/gestao"}


@app.get("/api/estado")
def state(request: Request):
    """Como está o computador, para o ecrã Sistema da gestão."""
    if not pin.valid(request.cookies.get(COOKIE)):
        raise HTTPException(401, "É preciso entrar na gestão com o PIN")
    return {"models": models, "gpu": torch.cuda.get_device_name(0) if walls.depth.device == "cuda" else None}


@app.post("/api/gestao/entrar")
def enter(code: str = Body(..., embed=True, alias="pin")):
    try:
        key = pin.enter(code)
    except ValueError as e:
        raise HTTPException(403, str(e)) from e
    return inside(key)


def inside(key: str) -> JSONResponse:
    r = JSONResponse({"ok": True})
    r.set_cookie(COOKIE, key, max_age=30 * 86400, httponly=True, samesite="strict")
    return r


@app.post("/api/gestao/pin")
def change_pin(old: str = Body(...), new: str = Body(...)):
    try:
        return inside(pin.change(old, new))
    except ValueError as e:
        raise HTTPException(403, str(e)) from e


@app.post("/api/gestao/sair")
def leave():
    r = JSONResponse({"ok": True})
    r.delete_cookie(COOKIE)
    return r


@app.get("/api/backups")
def list_backups():
    return storage.backups()


@app.post("/api/backups")
def make_backup():
    storage.backup()
    return storage.backups()


@app.post("/api/backups/{name}/repor")
def restore_backup(name: str):
    if name not in {b["name"] for b in storage.backups()}:
        raise HTTPException(404, "Esta cópia não existe")
    storage.backup()  # o que havia também fica guardado
    storage.restore(name)
    vps.load()
    recordings_changed()
    return storage.load_map()


@app.post("/api/recomecar")
def start_over(what: str = Body(..., embed=True)):
    """'posicoes': ficam os nomes; 'tudo': fica vazio. Guarda sempre uma cópia antes."""
    if what not in ("posicoes", "tudo"):
        raise HTTPException(400, "Pedido inválido")
    storage.backup()
    structure.forget()  # o que aprendeu estava nas posições antigas
    names = [] if what == "tudo" else [{**n, "x": None, "z": None} for n in storage.load_map()["nodes"] if not n["waypoint"] and not n["link"]]
    return put_map({"nodes": names, "edges": [], "floors": [0]})


# ---------------- mapa ----------------
@app.get("/api/map")
def get_map():
    return storage.load_map()


@app.put("/api/map")
def put_map(m: dict = Body(...)):
    undo = m.get("undo")  # voltar atrás: nomes dos varrimentos e caminhos que existiam nesse momento
    try:
        m = storage.validate_map(m)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    # sem posição no mapa, os varrimentos deixam de ter referência
    positioned = storage.positioned_ids(m)
    floors = {n["floor"] for n in m["nodes"] if n["id"] in positioned}
    if isinstance(undo, list):
        vps.undo_remove(lambda name, trail: name in undo and (trail["floor"] in floors if trail else name in positioned))
        recordings_changed()
    for place in vps.counts():  # um troço de caminho fica enquanto o seu piso tiver locais
        if vps.trails[place]["floor"] not in floors if place in vps.trails else place not in positioned:
            vps.remove(place)
    storage.save_map(m)
    fitting.refresh()  # pode ter mudado o que conta: um local apagado, ou mudado de sítio
    return m


def require_positioned(place: str):
    if place not in storage.positioned_ids(storage.load_map()):
        raise HTTPException(404, "Local sem posição no mapa")


# ---------------- localização visual (fotos com posição) ----------------
@app.get("/api/clouds")
def clouds():
    return vps.counts()


@app.post("/api/clouds/{place}")
async def put_cloud(place: str, files: list[UploadFile] = File(...), meta: str = Form(...)):
    require_positioned(place)
    m = json.loads(meta)
    if len(files) != len(m["shots"]) or not 6 <= len(files) <= 60:
        raise HTTPException(400, "São precisas entre 6 e 60 fotos")
    shots = session_to_map(m["shots"], m["yaw"], m["pos"], m["center"])
    seams = [int(s) for s in m.get("seams", []) if isinstance(s, (int, float))][:20]  # fotos onde o AR saltou (ver seams.py)
    photos = [await f.read() for f in files]
    r = await run_in_threadpool(vps.build, place, photos, shots, None, seams)
    print(f"[varrer] {r}")
    if r.get("reason") == "salto":  # para estudar os saltos que as imagens não confirmaram
        keep_failure(photos, {**m, "shots": shots, "place": place}, r)
    if r["ok"]:
        structure.forget(place)  # gravação nova: o que se aprendeu antes deste local pode já não bater certo
        recordings_changed()
        full = storage.load_map()
        node = next(n for n in full["nodes"] if n["id"] == place)
        if node["moved"]:  # já foi varrido no sítio novo
            node["moved"] = False
            storage.save_map(full)
    return r


# ---------------- caminhos: fotos tiradas a andar ----------------
@app.get("/api/trails")
def trails():
    n = vps.counts()
    return [{"id": k, "points": n.get(k, 0), **v} for k, v in vps.trails.items()]


@app.post("/api/trails")
async def add_trail(files: list[UploadFile] = File(...), meta: str = Form(...)):
    m = json.loads(meta)
    if len(files) != len(m["shots"]) or not 6 <= len(files) <= 60:
        raise HTTPException(400, "São precisas entre 6 e 60 fotos")
    shots = session_to_map(m["shots"], m["yaw"], m["pos"], m["center"])
    r = await run_in_threadpool(vps.build_trail, [await f.read() for f in files], shots, int(m.get("floor", 0)))
    recordings_changed()
    print(f"[caminho] {({k: v for k, v in r.items() if k != 'cams'})}")
    return r


@app.delete("/api/trails/{trail}")
def delete_trail(trail: str):
    if trail not in vps.trails:
        raise HTTPException(404, "Este troço não existe")
    vps.remove(trail)
    recordings_changed()
    return {"ok": True}


# ---------------- o que o visitante usa ----------------
def walls_plan(m: dict, source: Walls, floors: dict[str, int]) -> dict[int, list]:
    """Paredes que tapam a linha: caixas por piso, [x, z, largura, fundo, altura]."""
    nodes = {n["id"]: n for n in m["nodes"] if n["x"] is not None}
    paths: dict[int, list] = {}
    for a, b, *kind in m["edges"]:  # caminhos gravados a andar: ninguém atravessou paredes
        if kind == ["walk"] and a in nodes and b in nodes and nodes[a]["floor"] == nodes[b]["floor"]:
            p, q = ([nodes[k]["x"], nodes[k]["z"]] for k in (a, b))
            steps = max(2, int(np.hypot(q[0] - p[0], q[1] - p[1]) / 0.1))
            paths.setdefault(nodes[a]["floor"], []).extend(np.linspace(p, q, steps).round(2).tolist())
    return source.plan({k: f for k, f in floors.items() if k in source.vps.clouds}, paths)


@app.get("/api/visitante")
def visitor_data():
    """Tudo de uma vez e da mesma versão: com as gravações encaixadas, se já estiverem, ou tal como se gravaram."""
    m = storage.load_map()
    layer, floors = fitting.current(), floor_of(m)
    source = layer.vps if layer else vps
    m2 = layer.nodes(m) if layer else m
    return {"version": layer.version if layer else None, "map": m2, "clouds": {k: n for k, n in source.counts().items() if k in floors},
            "trails": [{"id": k, "points": len(source.clouds[k][0]), **v} for k, v in source.trails.items() if k in floors],
            "walls": walls_plan(m2, layer.walls if layer else walls, floors)}


@app.get("/api/encaixe")
def fitting_state():
    return fitting.report()


learning = {"busy": False, "at": 0.0}
LEARN_EVERY = 8  # segundos entre tentativas de aprender: chega e não ocupa a placa gráfica


def learn(source: VPS, photos: list[bytes], metas: list[dict], order: list[str]):
    if learning["busy"] or time.monotonic() - learning["at"] < LEARN_EVERY:
        return
    learning.update(busy=True, at=time.monotonic())

    def work():
        try:
            t = time.monotonic()
            print(f"[aprender] {structure.learn(source, photos, metas, order, walls.depth)} ({time.monotonic() - t:.1f} s)", flush=True)
        except Exception as e:
            print(f"[aprender] erro: {type(e).__name__}: {str(e)[:200]}", flush=True)
        finally:
            learning["busy"] = False
    threading.Thread(target=work, daemon=True).start()


def keep_failure(photos: list[bytes], meta: dict, result: dict, most: int = 30):
    """Guarda as fotos de uma tentativa falhada (só as últimas), para se poder repetir e perceber porquê."""
    d = FAILED / f"{time.strftime('%Y%m%d-%H%M%S')}-{time.time_ns() % 1000:03d}"
    d.mkdir(exist_ok=True)
    for i, b in enumerate(photos):
        (d / f"{i:03d}.jpg").write_bytes(b)
    (d / "pedido.json").write_text(json.dumps({**meta, "result": result}), encoding="utf-8")
    for old in sorted(FAILED.iterdir())[:-most]:
        shutil.rmtree(old, ignore_errors=True)


@app.post("/api/vps")
async def locate_vps(files: list[UploadFile] = File(...), meta: str = Form(...)):
    m = json.loads(meta)
    shots, near, floors, order = m["shots"], m.get("near"), m.get("floors"), None
    if len(files) != len(shots) or not 1 <= len(files) <= 12:
        raise HTTPException(400, "Fotos e poses não batem certo")
    fitting.seen = time.monotonic()
    raw = storage.load_map()
    layer, valid = fitting.layer(m.get("version")), floor_of(raw)
    source, full = (layer.vps, layer.nodes(raw)) if layer else (vps, raw)
    order = [k for k in source.clouds if k in valid]
    if near or floors is not None:  # já se sabe mais ou menos onde está: só os locais à volta, o mais perto primeiro
        spots = [n for n in full["nodes"] if n["id"] in order] + [{"id": k, **v} for k, v in source.trails.items() if k in order]
        nodes = [n for n in spots if floors is None or n["floor"] in floors]
        d = {n["id"]: np.hypot(n["x"] - near["x"], n["z"] - near["z"]) if near else 0 for n in nodes}
        order = sorted((k for k in d if d[k] < 12), key=d.get)
    photos = [await f.read() for f in files]
    r = await run_in_threadpool(source.locate, photos, shots, order)
    if not r["ok"] and m.get("deep"):  # já falhou algumas vezes: talvez a divisão tenha mudado
        t = time.monotonic()
        better = await run_in_threadpool(structure.locate, source, photos, shots, order)
        print(f"[estrutura] {'reconheceu' if better else 'também não'} em {time.monotonic() - t:.1f} s", flush=True)
        r = better or r
    if not r["ok"]:
        keep_failure(photos, m, r)
    if k := m.get("known"):  # o telemóvel sabe onde está: talvez haja vistas novas a aprender (em segundo plano, não atrasa a resposta)
        try:
            mapped = session_to_map(shots, float(k["yaw"]), {"x": float(k["pos"]["x"]), "z": float(k["pos"]["z"])},
                                    {"x": float(k["center"]["x"]), "z": float(k["center"]["z"])})
        except (KeyError, TypeError, ValueError):
            mapped = None
        if mapped:
            learn(source, photos, mapped, order)
    if r.get("place"):  # o piso vem do local ou do troço reconhecido
        spot = source.trails.get(r["place"]) or next((n for n in raw["nodes"] if n["id"] == r["place"]), None)
        r["floor"] = spot["floor"] if spot else 0
    print(f"[localizar] {r}")
    return r


# ---------------- QR codes ----------------
def look_qr(photo: bytes, shot: dict, seen: list[dict]) -> dict:
    r = qr.read(decode(photo))
    if r is None:
        return {"ok": False}
    name, uv, _ = r
    look = {**{k: shot[k] for k in ("fx", "fy", "cx", "cy", "m")}, "uv": uv.round(2).tolist()}
    looks = [qr.Look(look)]
    return {"ok": True, "name": name, "look": look, "one": qr.place(looks),
            "all": qr.place([qr.Look(s) for s in seen if s.get("name") == name] + looks)}


@app.post("/api/qr")
async def read_qr(file: UploadFile = File(...), meta: str = Form(...)):
    """Uma foto do AR: que QR se vê, e onde está. seen: o que as fotos anteriores viram ({ name, ...look }), para juntar tudo."""
    photo = await file.read()
    try:
        m = json.loads(meta)
        return await run_in_threadpool(look_qr, photo, m["shot"], list(m.get("seen", []))[-11:])
    except (KeyError, TypeError, ValueError, AttributeError, np.linalg.LinAlgError, cv2.error) as e:
        raise HTTPException(400, "Foto ou pose inválida") from e


@app.put("/api/qr/percursos/{trail_id}")
def save_qr_trail(trail_id: UUID4, trail: Trail):
    try:
        record = qr_trails.save(trail_id, trail)
    except FileExistsError as e:
        raise HTTPException(409, str(e)) from e
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    print(f"[qr] percurso {record['id']} desde {record['qr']}: {record['outMetres']} m ida, {record['backMetres']} m volta", flush=True)
    return record


@app.get("/qr/folha/{name}")
def qr_sheet(name: str):
    try:
        return HTMLResponse(qr.sheets([name]))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e


@app.get("/api/qr/folhas")
def qr_next():
    return {"next": qr_numbers.next}


@app.post("/api/qr/folhas")
def new_sheets(count: int = Body(..., embed=True)):
    """Reserva os números seguintes. Desenhar as folhas é outro pedido: abri-las outra vez não gasta números."""
    if not 2 <= count <= MAX_QR or count % 2:
        raise HTTPException(400, f"Escolhe um número par, até {MAX_QR}")
    first, last = qr_numbers.take(count)
    print(f"[qr] folhas novas: {qr.numbered(first)} a {qr.numbered(last)}", flush=True)
    return {"from": first, "to": last, "next": last + 1}


@app.get("/qr/folhas")
def qr_sheets(de: int, ate: int):
    if not 1 <= de <= ate < qr_numbers.next:  # um número por criar ainda vai ser dado a outro QR
        raise HTTPException(400, "Só se podem imprimir QR codes já criados")
    if ate - de >= MAX_QR:
        raise HTTPException(400, f"No máximo {MAX_QR} QR codes de uma vez")
    return HTMLResponse(qr.sheets([qr.numbered(n) for n in range(de, ate + 1)]))


app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
