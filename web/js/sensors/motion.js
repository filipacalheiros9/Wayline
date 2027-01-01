// Passos e viragens medidos pelo telemóvel, para quando o AR se perde (ver navigation/reserve.js). O AR continua a mandar:
// enquanto está bom, é ele que ensina a esta classe o comprimento do passo e qual das leituras de rotação está certa.
import { angleDiff } from '../core/geometry.js';
import { yawChange } from '../ar/jump.js';
import { cameraHeading } from './compass.js';

const HIT = 0.6;                       // m/s² acima da média: o embate de um passo
const FASTEST = 0.28, SLOWEST = 1.2;   // s entre dois passos
const RHYTHM = 3;                      // passos seguidos até se acreditar que se está a andar (mexer o telemóvel não é andar)
const STRIDE = 0.65, SHORT = 0.5, LONG = 0.85; // comprimento do passo (m): o de partida e os limites
const WINDOW = 500;                    // ms em que se compara a rotação do AR com a dos sensores
const LEARN = 25, AGREE = 0.35;        // graus que é preciso rodar para escolher a leitura, e o erro que se aceita
const HOLE = 300;                      // ms sem leituras: o que se mediu entretanto não presta

// Conta passos a partir do tamanho da aceleração, que não depende de como se segura o telemóvel.
export class StepCounter {
  constructor() { this.count = 0; this.fast = null; this.slow = null; this.up = false; this.at = -Infinity; this.run = 0; this.t = null; }
  add(size, now) { // size: m/s², com a gravidade; devolve quantos passos se somaram
    const dt = this.t === null ? 0 : Math.min(0.2, (now - this.t) / 1000); this.t = now;
    if (this.fast === null) { this.fast = this.slow = size; return 0; }
    this.fast += (size - this.fast) * (1 - Math.exp(-dt / 0.06)); this.slow += (size - this.slow) * (1 - Math.exp(-dt / 1));
    const high = this.fast - this.slow;
    if (this.up) { if (high < 0) this.up = false; return 0; }
    if (high < HIT) return 0;
    const gap = (now - this.at) / 1000;
    if (gap < FASTEST) return 0;
    this.up = true; this.at = now; this.run = gap > SLOWEST ? 1 : this.run + 1;
    const n = this.run < RHYTHM ? 0 : this.run === RHYTHM ? RHYTHM : 1; // os primeiros contam-se quando o ritmo se confirma
    this.count += n;
    return n;
  }
}

// A rotação chega de três formas, e a ordem dos eixos e o sinal mudam de browser para browser: guarda-se a que o AR confirmar.
const SOURCES = ['giroscopio xyz', 'giroscopio zxy', 'orientacao'];

export class Motion {
  constructor(target = globalThis.window) {
    this.target = target;
    this.onMotion = (e) => this.motion(e, performance.now()); this.onTurn = (e) => this.orientation(e);
    this.clear();
  }
  clear() {
    this.walk = new StepCounter(); this.up = null; this.t = null; this.holeAt = -Infinity; this.facing = null;
    this.yaw = [0, 0, 0]; this.errors = [0, 0, 0, 0, 0, 0]; this.turned = 0; this.going = false; this.stride = STRIDE; this.learnt = 0; this.walkedAR = 0; this.stepsAR = 0; this.restart();
  }
  // O AR saltou ou perdeu-se: a comparação com ele recomeça
  restart() { this.prev = null; this.part = null; this.stretch = null; }
  start() { this.clear(); this.target.addEventListener('devicemotion', this.onMotion); this.target.addEventListener('deviceorientation', this.onTurn); }
  stop() { this.target.removeEventListener('devicemotion', this.onMotion); this.target.removeEventListener('deviceorientation', this.onTurn); }

  motion(e, now) {
    const a = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!a || !Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(a.z)) return;
    const dt = this.t === null ? 0 : (now - this.t) / 1000;
    if (this.t !== null && now - this.t > HOLE) this.holeAt = now;
    this.t = now; this.walk.add(Math.hypot(a.x, a.y, a.z), now);
    const k = this.up ? 1 - Math.exp(-dt / 0.4) : 1; this.up ||= { x: 0, y: 0, z: 0 };
    for (const c of ['x', 'y', 'z']) this.up[c] += (a[c] - this.up[c]) * k; // para onde é "para cima" no telemóvel
    if (!r || !Number.isFinite(r.alpha) || !Number.isFinite(r.beta) || !Number.isFinite(r.gamma) || dt * 1000 > HOLE) return;
    const { x, y, z } = this.up, L = Math.hypot(x, y, z) || 1;
    this.yaw[0] -= ((r.alpha * x + r.beta * y + r.gamma * z) / L) * dt; // no sentido dos ponteiros, como todos os ângulos da app
    this.yaw[1] -= ((r.beta * x + r.gamma * y + r.alpha * z) / L) * dt;
  }
  orientation(e) {
    if (!Number.isFinite(e.alpha) || !Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    const h = cameraHeading(e.alpha, e.beta, e.gamma);
    if (this.facing !== null) this.yaw[2] += angleDiff(h, this.facing);
    this.facing = h;
  }

  // Chamar em cada fotograma com o AR bom. pose: camPose(scene)
  learn(pose, now) {
    const p = this.prev; this.prev = pose;
    if (!p) { this.part = { t: now, ar: 0, yaw: [...this.yaw] }; this.stretch = { steps: this.walk.count, metres: 0 }; return; }
    const { part } = this;
    if (Math.abs(pose.pitch) > 60) { this.part = { t: now, ar: 0, yaw: [...this.yaw] }; } // a apontar para o chão a direção da câmara não presta: não compara
    else part.ar += yawChange(p.q, pose.q);
    if (this.part === part && now - part.t >= WINDOW) {
      part.yaw.forEach((y, i) => { const d = this.yaw[i] - y; this.errors[i] += Math.abs(part.ar - d); this.errors[i + 3] += Math.abs(part.ar + d); });
      this.turned += Math.abs(part.ar);
      if (this.turned > 360) { this.turned /= 2; this.errors = this.errors.map((v) => v / 2); } // conta mais o que é recente
      this.part = { t: now, ar: 0, yaw: [...this.yaw] };
    }
    // o comprimento do passo: metros do AR a dividir por passos, de 8 em 8 passos. Tira-se o tremor: só conta de 25 em 25 cm
    const going = this.walk.run >= RHYTHM && now - this.walk.at < SLOWEST * 1000;
    if (!going || !this.going) { this.going = going; this.stretch = { steps: this.walk.count, metres: 0, from: pose }; return; } // só conta com o ritmo já certo
    const s = this.stretch; s.from ||= pose;
    const d = Math.hypot(pose.x - s.from.x, pose.z - s.from.z);
    if (d > 0.25) { s.metres += d; s.from = pose; }
    const n = this.walk.count - s.steps;
    if (n >= 8) {
      s.metres += Math.hypot(pose.x - s.from.x, pose.z - s.from.z); s.from = pose; // o que faltava para os 25 cm
      const one = s.metres / n;
      if (one > 0.35 && one < 1.1) { this.stride += (Math.min(LONG, Math.max(SHORT, one)) - this.stride) * (this.learnt ? 0.3 : 1); this.learnt++; }
      this.walkedAR += s.metres; this.stepsAR += n;
      this.stretch = { steps: this.walk.count, metres: 0, from: s.from };
    }
  }
  // A leitura de rotação que o AR confirmou: { i, sign, error }, ou null se ainda não rodou o bastante ou nenhuma concorda
  get best() {
    if (this.turned < LEARN) return null;
    const least = Math.min(...this.errors), e = this.errors, close = (j) => e[j] < least + 0.08 * this.turned;
    const i = close(2) ? 2 : close(5) ? 5 : e.indexOf(least), error = e[i] / this.turned; // quase iguais: a orientação, que não perde nada se faltarem leituras
    return error < AGREE ? { i: i % 3, sign: i < 3 ? 1 : -1, error } : null;
  }
  // Graus rodados desde sempre (sentido dos ponteiros): só interessam diferenças. null sem leitura de confiança
  heading(best = this.best) { return best && this.yaw[best.i] * best.sign; }
  ready(now) { return this.t !== null && now - this.t < HOLE && !!this.best; }
  // Para o registo
  summary() {
    const b = this.best;
    return `passos ${this.walk.count}, passo ${this.stride.toFixed(2)} m (${this.learnt ? `${this.walkedAR.toFixed(1)} m do AR em ${this.stepsAR} passos` : 'por aprender'}), rotacao ${b ? `${SOURCES[b.i]}${b.sign < 0 ? ' ao contrario' : ''}, erro ${(b.error * 100).toFixed(0)}%` : 'por confirmar'} [rodou ${this.turned.toFixed(0)}, erros ${this.errors.map((v) => v.toFixed(0)).join(' ')}]`;
  }
}
