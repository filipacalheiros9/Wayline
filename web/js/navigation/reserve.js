// Posição de reserva: enquanto o AR está perdido, quem navega continua a ser seguido pelos passos e pelo giroscópio.
// O caminho serve de carril: os passos dizem quanto se andou ao longo dele e a rotação diz em que sentido, e quando se virou.
import { angleDiff, angleOf, dist, projectOnSegment, rotate } from '../core/geometry.js';

const SLACK = 2.5;         // m antes de um canto em que já se aceita que se virou (os passos não são exatos)
const CORNER = 40;         // graus: abaixo disto o corredor só faz uma curva leve
const DRIFT = 0.12;        // erro por metro andado (parte)
const MAX = 3;             // m de incerteza a partir dos quais já não se dizem metros
const FAR = 1.8;           // longe do caminho isto (m): não há carril, só se soma o movimento

const rad = Math.PI / 180;

export class Reserve {
  // pts: caminho deste piso (mapa); m: onde se estava; heading: para onde se olhava (graus, mapa); steps e yaw: contadores nesse momento
  constructor(pts, m, heading, steps, yaw, error = 0.3) {
    this.pts = pts; this.from = m; this.heading0 = heading; this.heading = heading; this.yaw0 = yaw; this.steps0 = this.steps = steps;
    this.at = [0]; for (let i = 1; i < pts.length; i++) this.at.push(this.at[i - 1] + dist(pts[i - 1], pts[i]));
    this.total = this.at.at(-1); this.free = { x: 0, z: 0 }; this.walked = 0; this.error = error;
    let best = { d: Infinity, s: 0 };
    for (let i = 1; i < pts.length; i++) { const p = projectOnSegment(m, pts[i - 1], pts[i]); if (p.d < best.d) best = { d: p.d, s: this.at[i - 1] + p.t * p.len }; }
    this.s0 = this.s = best.s; this.rail = best.d < FAR && this.total > 0.5;
    this.corners = this.at.slice(1, -1).filter((s) => Math.abs(angleDiff(this.way(s + 0.9), this.way(s - 0.9))) > CORNER);
  }
  point(s) {
    const { pts, at } = this, v = Math.max(0, Math.min(this.total, s)); let i = 1;
    while (i < pts.length - 1 && at[i] < v) i++;
    const L = at[i] - at[i - 1] || 1, t = (v - at[i - 1]) / L;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t };
  }
  way(s) { const a = this.point(s - 0.3), b = this.point(s + 0.3); return angleOf(b.x - a.x, b.z - a.z); }

  // steps e yaw: contadores de agora (sensors/motion.js); stride: comprimento do passo (m)
  update(steps, yaw, stride) {
    this.heading = this.heading0 + (yaw - this.yaw0);
    const L = (steps - this.steps) * stride; this.steps = steps;
    const off = (way) => Math.abs(angleDiff(this.heading, way));
    // virou um pouco antes de onde os passos diziam: o canto é aqui
    const c = this.corners.find((x) => x >= this.s - 0.05);
    if (this.rail && c !== undefined && c - this.s <= Math.max(SLACK, this.error) && this.walked > 0 && off(this.way(c + 0.9)) < 35 && off(this.way(c - 0.9)) > 50) { this.s = c + 0.1; this.error = Math.min(this.error, 0.8); }
    if (L <= 0) return;
    this.walked += L; this.error += L * DRIFT;
    this.free.x += Math.sin(this.heading * rad) * L; this.free.z -= Math.cos(this.heading * rad) * L;
    if (!this.rail) { this.error += L * DRIFT; return; }
    const stop = this.corners.find((x) => x >= this.s - 0.05) ?? this.total, turn = off(this.way(Math.min(this.s + 0.3, stop - 0.3)));
    if (turn < 60) { const to = this.s + L; this.s = Math.min(to, stop); this.error += Math.max(0, to - stop) * 0.5; } // passou do canto sem virar: espera lá
    else if (turn > 120) this.s = Math.max(0, this.s - L);
    else this.error += L * 0.5; // a andar de lado para o caminho
  }
  get sure() { return this.rail && this.error < MAX; }
  // Onde se está, no mapa
  get here() { const d = this.moved; return { x: this.from.x + d.x, z: this.from.z + d.z }; }
  // Quanto se andou desde que o AR se perdeu (m, no mapa): ao longo do caminho, ou livre se se estava fora dele
  get moved() { if (!this.rail) return this.free; const a = this.point(this.s0), b = this.point(this.s); return { x: b.x - a.x, z: b.z - a.z }; }
  get next() { const i = this.at.findIndex((a) => a > this.s + 0.3); return i < 1 ? this.pts.length - 1 : i; } // o ponto do caminho que vem a seguir
  get turn() { return this.heading - this.heading0; }

  // O AR voltou e diz que se andou ar.moved (m, mapa) e rodou ar.turn graus. Bate certo com os sensores?
  agrees(ar, { turn = 20, base = 1, share = 0.35 } = {}) {
    return Math.abs(angleDiff(ar.turn, this.turn)) < turn && Math.hypot(ar.moved.x - this.moved.x, ar.moved.z - this.moved.z) < base + this.walked * share;
  }
  // O mesmo movimento nas coordenadas do AR antigo, para a passagem de uma referência para a outra (ar/jump.js, bridge)
  motion(delta) { const v = rotate(this.moved, delta); return { x: v.x, z: v.z, turn: this.turn }; }
}
