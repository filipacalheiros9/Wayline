// Localização visual, o método principal: fotos da câmara tiradas DENTRO do AR, cada uma com a
// posição e direção exatas. O servidor compara-as com os pontos 3D do local (server/app/positioning.py).
import { api } from '../core/api.js';
import { Alignment, angleDiff } from '../core/geometry.js';
import { gyroRate } from '../sensors/gyro.js';
import { flaw, judge } from './quality.js';

const LONG = 640; // lado maior das fotos enviadas
export const SECTORS = 24;
export const LOWEST = -45; // inclinação (graus) abaixo da qual só se vê chão: igual em todo o lado, não serve para reconhecer

// Para o registo: quantas fotos se tiraram nos últimos 5 s e quanto tempo parou o desenho a pior delas (ms)
const grabs = [];
export function grabLoad(now = performance.now()) {
  const g = grabs.filter((x) => x.t > now - 5000);
  return { n: g.length, worst: Math.round(Math.max(0, ...g.map((x) => x.ms))) };
}

// O que demora numa foto (endireitar, ver se presta, JPEG) faz-se noutro fio, para o AR não esperar.
// Medido no M21 antes (15/12): cada foto parava o desenho 40–70 ms, e a andar o AR descia de 24–27 para 19 fps.
let worker = null, asked = 0;
const waiting = new Map();
function helper() {
  if (worker === null) {
    try {
      worker = new Worker(new URL('./photo-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => { const done = waiting.get(data.id); waiting.delete(data.id); done?.(data); };
      worker.onerror = () => { worker = false; for (const done of waiting.values()) done({ error: 'worker' }); waiting.clear(); };
    } catch { worker = false; }
  }
  return worker || null;
}
function inWorker(pixels, w, h) {
  const id = ++asked;
  return new Promise((ok) => { waiting.set(id, ok); helper().postMessage({ id, pixels: pixels.buffer, w, h }, [pixels.buffer]); });
}

// Lê a imagem da câmara do AR (WebXR "camera-access") para um JPEG.
export class CameraGrabber {
  // long: lado maior da foto; acima de LONG nunca se amplia o que a câmara dá (native: o tamanho que ela dá)
  constructor(scene, long = LONG) { this.scene = scene; this.long = long; this.busy = false; this.native = null; }
  get available() {
    try { return [...(this.scene.renderer.xr.getSession()?.enabledFeatures || [])].includes('camera-access'); } catch { return false; }
  }
  // Chamar dentro do tick. Devolve uma promessa { blob, meta, detail, light } ou null se não houver imagem neste frame.
  grab() {
    const T = window.AFRAME.THREE, r = this.scene.renderer, frame = this.scene.frame, ref = r.xr.getReferenceSpace();
    const view = frame && ref && frame.getViewerPose(ref)?.views[0];
    const tex = view?.camera && r.xr.getCameraTexture(view.camera);
    if (!tex || this.busy) return null;
    const t0 = performance.now();
    const most = Math.max(view.camera.width, view.camera.height), k = (this.long > LONG ? Math.min(this.long, most) : this.long) / most;
    this.native = `${view.camera.width}x${view.camera.height}`;
    const w = Math.round(view.camera.width * k), h = Math.round(view.camera.height * k);
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new T.WebGLRenderTarget(w, h, { depthBuffer: false });
      this.mat = new T.ShaderMaterial({
        uniforms: { map: { value: null } }, depthTest: false, depthWrite: false,
        vertexShader: 'varying vec2 p; void main() { p = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'uniform sampler2D map; varying vec2 p; void main() { gl_FragColor = vec4(texture2D(map, p).rgb, 1.0); }',
      });
      const quad = new T.Mesh(new T.PlaneGeometry(2, 2), this.mat);
      quad.frustumCulled = false;
      this.quadScene = new T.Scene(); this.quadScene.add(quad);
      this.cam = new T.Camera();
      this.buf = new Uint8Array(w * h * 4);
    }
    // copia a câmara para uma textura pequena, sem estragar o desenho do AR
    const target = r.getRenderTarget(), xr = r.xr.enabled;
    this.mat.uniforms.map.value = tex;
    r.xr.enabled = false;
    r.setRenderTarget(this.rt);
    r.render(this.quadScene, this.cam);
    const P = view.projectionMatrix;
    const meta = {
      fx: (P[0] * w) / 2, fy: (P[5] * h) / 2, cx: ((1 - P[8]) * w) / 2, cy: ((1 + P[9]) * h) / 2,
      m: Array.from(view.transform.matrix),
    };
    if (r.readRenderTargetPixelsAsync && helper()) {
      // a placa copia a imagem quando puder (sem parar o desenho) e o resto faz-se noutro fio
      const buf = new Uint8Array(w * h * 4), read = r.readRenderTargetPixelsAsync(this.rt, 0, 0, w, h, buf);
      r.setRenderTarget(target);
      r.xr.enabled = xr;
      grabs.push({ t: t0, ms: performance.now() - t0 }); if (grabs.length > 200) grabs.splice(0, 50);
      this.busy = true;
      return read.then(() => inWorker(buf, w, h)).then((s) => {
        this.busy = false;
        return s.error ? { blob: null, meta } : { blob: s.blob, meta, detail: s.detail, light: s.light };
      }, () => { this.busy = false; return { blob: null, meta }; });
    }
    r.readRenderTargetPixels(this.rt, 0, 0, w, h, this.buf);
    r.setRenderTarget(target);
    r.xr.enabled = xr;

    const img = new ImageData(w, h); // as linhas do WebGL vêm de baixo para cima
    for (let y = 0; y < h; y++) img.data.set(this.buf.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    const seen = judge(img.data, w, h); // { detail, light }: a foto presta?
    grabs.push({ t: t0, ms: performance.now() - t0 }); if (grabs.length > 200) grabs.splice(0, 50);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').putImageData(img, 0, 0);
    this.busy = true;
    return new Promise((ok) => cv.toBlob((blob) => { this.busy = false; ok({ blob, meta, ...seen }); }, 'image/jpeg', 0.85));
  }
}

// Nos primeiros segundos depois de o AR entrar ou recomeçar, o ARCore ainda acerta a orientação: no M21 rodou 55° e 34° em 3 s
// com o giroscópio a medir 10° e 14° (15/12). Fotos desse tempo ficam com a direção errada (deu 151° em vez de 141° no Quarto),
// por isso para reconhecer não se usam. Quem entra no AR ou vê o AR recomeçar chama arRestarted().
export const SETTLE = 5000;
let arFresh = -Infinity;
export function arRestarted(now = performance.now()) { arFresh = now; }
// Chamar em cada fotograma. Sem ver o espaço o AR não se acerta: a contagem fica em pausa até ele voltar. Devolve settleProgress
let frameAt = null;
export function settleTick(ok, now = performance.now()) {
  const dt = frameAt === null ? 0 : now - frameAt; frameAt = now;
  if (!ok && now - arFresh < SETTLE) arFresh = Math.min(now, arFresh + dt);
  return settleProgress(now);
}
// Quanto da espera já passou (0 a 1), para a barra do ecrã de calibração. A bússola só se lê no fim (COMPASS), com a direção já quieta
export const COMPASS = 0.7;
export const settleProgress = (now = performance.now()) => Math.max(0, Math.min(1, (now - arFresh) / SETTLE));

// Como as câmaras dos telemóveis: a gravar, só se dispara com o telemóvel quieto (giroscópio abaixo de STEADY graus/s) e
// tira-se uma rajada de BURST fotos seguidas, ficando a mais nítida (o "detalhe" de quality.judge). Cada foto leva a sua pose,
// por isso qualquer uma serve. Com a captura assíncrona, a rajada quase não pesa no AR.
export const STEADY = 15, BURST = 3, BURST_MS = 600;
export class Burst {
  constructor(cam) { this.source = typeof cam === 'function' ? cam : () => cam; this.on = false; this.run = 0; } // cam: a câmara, ou quem a dá
  get cam() { return this.source(); }
  start(now = performance.now()) { this.on = true; this.got = []; this.waiting = 0; this.until = now + BURST_MS; this.run++; }
  stop() { this.on = false; this.run++; }
  // Chamar em cada fotograma. Quando acaba devolve { shot } (a mais nítida, ou null se nenhuma saiu); antes disso, null.
  tick(now = performance.now()) {
    if (!this.on) return null;
    if (this.got.length + this.waiting < BURST && now < this.until && !this.cam.busy) {
      const job = this.cam.grab(), run = this.run;
      if (job) { this.waiting++; job.then((s) => { if (run !== this.run) return; this.waiting--; if (s.blob) this.got.push(s); }); }
    }
    if ((this.got.length >= BURST || now >= this.until) && this.waiting === 0) {
      this.on = false;
      return { shot: this.got.reduce((a, b) => (!a || (b.detail ?? 0) > (a.detail ?? 0) ? b : a), null) };
    }
    return null;
  }
}
// O telemóvel está a rodar demais para uma foto nítida? (sem giroscópio, não se sabe: deixa tirar)
export const shaky = (limit = STEADY) => { const g = gyroRate(); return g !== null && g > limit; };

// Junta fotos enquanto o utilizador roda: uma nova quando se mexe 10 cm ou roda 10°, e nunca a meio de um safanão.
export class PhotoScanner {
  // strict: ao varrer um local, uma foto tremida deita-se fora e tenta-se outra vez; se à 3.ª ainda sair tremida, salta-se
  // esse ângulo (antes guardava-se: fotos tremidas da sala baralharam o encaixe, 15/12). Uma parede lisa vista sem rodar
  // depressa dá 'plain', não 'blur' (quality.flaw), e guarda-se.
  // gap: ms mínimos entre fotos. A andar, cada foto pára o desenho uns 50 ms: no M21 tirava 5 por segundo e o AR descia
  // de 24-27 para 19 fps (registo de 15/12). Só se usam as últimas 5 a 10, por isso 2,5 por segundo chegam.
  // settle: não tira fotos nos primeiros SETTLE ms do AR (ver arRestarted)
  // A varrer (strict) usa o disparo quieto e a rajada (Burst); a reconhecer não, para o visitante não ter de parar.
  constructor(scene, { strict = false, gap = 0, settle = false } = {}) { this.scene = scene; this.strict = strict; this.gap = gap; this.settle = settle; this.settling = false; this.at = 0; this.cam = new CameraGrabber(scene); this.burst = new Burst(() => this.cam); this.reset(); }
  reset() { this.burst?.stop(); this.shaky = false; this.bad = null; this.again = 0; this.shots = []; this.sectors = new Set(); this.last = null; this.prev = null; this.fast = false; this.low = false; this.run = (this.run || 0) + 1; }
  get available() { return this.cam.available; }
  get coverage() { return this.sectors.size / SECTORS; }
  update(pose) { // pose: camPose(scene)
    const now = performance.now(), diff = (a, b) => Math.abs(angleDiff(a, b));
    this.settling = this.settle && now - arFresh < SETTLE;
    if (this.settling) return;
    const p = this.prev; this.prev = { t: now, angle: pose.angle };
    if (p && now > p.t) this.speed = (this.speed ?? 0) * 0.7 + 0.3 * (diff(pose.angle, p.angle) / ((now - p.t) / 1000));
    this.fast = this.speed > 45; // graus/s: a imagem sai tremida
    this.low = pose.pitch < LOWEST;
    if (this.strict) {
      const done = this.burst.tick(now);
      if (done) this.keep(done.shot, this.pending);
      if (this.burst.on) return;
    }
    if (this.fast || this.low || this.cam.busy || this.shots.length >= 50) return;
    const l = this.last;
    if (l && diff(pose.angle, l.angle) < 10 && Math.hypot(pose.x - l.x, pose.y - l.y, pose.z - l.z) < 0.1) return;
    if (now - this.at < this.gap) return;
    if (this.strict) {
      this.shaky = shaky();
      if (this.shaky) return;
      this.pending = { pose, l, speed: this.speed ?? 0, sector: Math.floor((((pose.angle % 360) + 360) % 360) / (360 / SECTORS)) };
      this.last = pose; this.at = now; this.burst.start(now);
      return;
    }
    const job = this.cam.grab(), { run, speed = 0 } = this;
    if (!job) return;
    this.last = pose; this.at = now;
    const sector = Math.floor((((pose.angle % 360) + 360) % 360) / (360 / SECTORS));
    job.then((s) => {
      if (!s.blob || run !== this.run) return;
      this.bad = flaw(s, speed);
      this.shots.push(s); this.sectors.add(sector);
    });
  }
  // A melhor foto da rajada (a varrer): se ainda saiu tremida, tenta-se outra vez esse ângulo, até 3 vezes; depois salta-se.
  keep(s, { pose, l, speed, sector }) {
    if (!s) { if (this.last === pose) this.last = l; return; }
    this.bad = flaw(s, speed);
    if (this.bad === 'blur') { if (this.again++ < 3) { if (this.last === pose) this.last = l; } else this.again = 0; return; }
    this.again = 0;
    this.shots.push(s); this.sectors.add(sector);
  }
}

// Que fotos enviar. À procura (searching), 12 espalhadas por tudo o que já se viu: se mudaram os móveis, o que ficou igual pode
// estar do outro lado da divisão (medido: reconhece 78% das tentativas, contra 45% com as últimas 5). A andar bastam as últimas
// 5, que são as mais certas, ou 10 se a tentativa anterior falhou.
const KEEP = 40; // fotos que se guardam enquanto se procura
export function chooseShots(shots, searching, misses = 0) {
  if (!searching) return shots.slice(misses ? -10 : -5);
  const n = Math.min(12, shots.length);
  return Array.from({ length: n }, (_, i) => shots[n < 2 ? 0 : Math.round((i * (shots.length - 1)) / (n - 1))]);
}

// Depois de algumas falhas, o servidor tenta também pela estrutura da divisão (janelas, armários, portas): demora uns segundos.
// Com poucas fotos não vale a pena, e a andar só quando já se falhou várias vezes seguidas.
export const goDeep = (count, searching, misses) => count >= 6 && misses >= (searching ? 1 : 4);

function form(shots, extra = {}) {
  const fd = new FormData();
  shots.forEach((s, i) => fd.append('files', s.blob, `${i}.jpg`));
  fd.append('meta', JSON.stringify({ shots: shots.map((s) => s.meta), ...extra }));
  return fd;
}
// Guarda as fotos de um local ('clouds/<id>') ou de um troço de caminho ('trails').
// O servidor passa as posições do AR para o mapa com este alinhamento.
export function savePhotos(where, shots, align, extra = {}) {
  return api.form('/api/' + where, form(shots, { ...knownAlign(align), ...extra }));
}
// O alinhamento como o servidor o recebe: mapa = rodar(ar - center, yaw) + pos
export const knownAlign = (align) => ({ yaw: -align.delta, pos: align.P, center: align.C });
// Com esta resposta, o telemóvel sabe mesmo onde está (e pode ensinar o servidor)? Muitos detalhes, ou uma correção quase nula
// (d em metros, turn em graus): mesmo com poucos detalhes, prova que a posição já estava certa.
export const confirms = (r, d, turn) => r.inliers >= 150 || (r.inliers >= 40 && d < 0.15 && turn < 2);

// Duas respostas dão o mesmo sítio? O mesmo ponto do AR tem de cair no mesmo sítio do mapa (40 cm, 5°).
export function agrees(p, r) {
  const a = new Alignment(p.pos, p.center, p.yaw).toMap(r.center);
  return Math.abs(angleDiff(p.yaw, r.yaw)) < 5 && Math.hypot(a.x - r.pos.x, a.z - r.pos.z) < 0.4;
}
// Uma resposta boa espera até 20 s por outra que concorde, mesmo com falhas pelo meio: as da estrutura vêm sempre separadas
// por tentativas falhadas do método rápido (no Quarto, 168 e 290 detalhes com o mesmo ângulo, e nenhuma contava).
const WAIT = 20000;

// Procura em todos os locais varridos até duas respostas concordarem.
export class VisualMatch {
  // opts.where(): { near: posição no mapa, floors: [pisos] } para limitar a procura; opts.interval: ms mínimos entre pedidos
  constructor(scene, opts = {}) {
    this.scanner = new PhotoScanner(scene, { gap: opts.interval ? 400 : 0, settle: true }); this.opts = opts; this.next = 0; this.misses = 0;
    this.prev = null; this.result = null; this.busy = false; this.sent = 0; this.message = ''; this.warn = null; this.warnAt = 0; this.t0 = performance.now(); this.epoch = 0;
  }
  // O AR mudou de referência: as fotos e respostas de antes já não servem
  restart() { this.scanner.reset(); this.sent = 0; this.prev = null; this.result = null; this.misses = 0; this.next = 0; this.epoch++; }
  async ask() {
    this.busy = true;
    const { shots } = this.scanner, { epoch } = this;
    this.sent = shots.length;
    try {
      const searching = !this.opts.interval, some = chooseShots(shots, searching, this.misses), deep = goDeep(some.length, searching, this.misses);
      if (deep) this.message = 'a olhar com mais atenção';
      const r = await api.form('/api/vps', form(some, { ...this.opts.where?.(), deep }));
      if (this.stopped || epoch !== this.epoch) return;
      this.message = r.ok ? 'a confirmar...' : r.reason;
      const now = performance.now(), p = this.prev && now - this.prev.at < WAIT ? this.prev : null;
      if (r.ok) this.prev = { ...r, at: now };
      this.misses = r.ok ? 0 : this.misses + 1;
      // Todas precisam de uma segunda que concorde, também as da estrutura: acertam no sítio mas podem errar a direção uns 10°
      // (Quarto, 15/12 16:16: 205 detalhes em 5 fotos a dizer 150°, e a seguir cinco respostas a dizer 139–141°).
      // o servidor já a confirmou com duas metades das fotos (as primeiras e as últimas): não é preciso esperar por outra
      if (r.ok && (r.confirmed || (p && agrees(p, r)))) this.result = { ...r, align: new Alignment(r.pos, r.center, r.yaw) };
    } catch (e) { this.message = e.message; } finally {
      this.busy = false;
      // longe de locais varridos não vale a pena perguntar tantas vezes
      this.next = performance.now() + (this.opts.interval || 0) * (this.misses > 3 ? 2 : 1);
    }
  }
  tick(_floorY, _heading, pose) {
    if (this.result) return this.result;
    this.scanner.update(pose);
    // nos primeiros segundos do AR não se tiram fotos (SETTLE): o ecrã diz porquê
    if (this.scanner.settling) this.message = 'a preparar a câmara';
    else if (this.message === 'a preparar a câmara') this.message = '';
    // o que há a corrigir (ver ui/aviso.js): sai pouco depois de se corrigir, sem esperar pela resposta do servidor
    const now = performance.now(), wrong = this.scanner.settling ? null : this.scanner.fast ? 'fast' : this.scanner.low ? 'low' : null;
    if (wrong) { this.warn = wrong; this.warnAt = now; } else if (now - this.warnAt > 1200) this.warn = null;
    if (!this.busy && performance.now() >= this.next && this.scanner.shots.length >= Math.max(3, this.sent + 2)) this.ask();
    const extra = this.scanner.shots.length - KEEP;
    if (extra > 0) { this.scanner.shots = this.scanner.shots.slice(extra); this.sent = Math.max(0, this.sent - extra); }
    return null;
  }
  get seconds() { return (performance.now() - this.t0) / 1000; }
  // modo contínuo: devolve o resultado e continua à procura
  take() { const r = this.result; this.result = null; return r; }
  stop() { this.stopped = true; }
}
