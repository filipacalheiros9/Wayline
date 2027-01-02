// O AR esteve sem ver e voltou: voltou ao mesmo sítio? Para o mapeamento, onde um engano fica gravado (no visitante: navigator.js).
// O JumpWatch sozinho não chega: a tolerância dele cresce com o tempo, e ao fim de 5 s aceita 10 m e qualquer rotação.
import { Reserve } from '../navigation/reserve.js';
import { angleDiff } from '../core/geometry.js';
import { yawChange } from './jump.js';

const LOSS_MS = 300;                         // perdas mais curtas ficam para o JumpWatch
const SAME = { turn: 12, base: 0.6, share: 0.25 }; // com sensores: graus, m, e parte do que se andou
const BLIND = { turn: 30, base: 1 };         // sem sensores só se aceita quem quase não saiu do sítio
const STILL = { turn: 5, base: 0.3 };        // o AR voltou à mesma pose: um AR novo nunca começa exatamente onde o outro ficou
const TRUST = 0.15;                          // erro máximo dos sensores (parte do que rodam) para decidirem sozinhos

export class LossCheck {
  constructor(motion) { this.motion = motion; this.reset(); }
  reset() { this.good = null; this.missed = false; }
  // Chamar em cada fotograma, com o resultado do JumpWatch. Tudo em coordenadas AR.
  // Devolve null, ou { same, jump, moved, text }: same = a mesma referência; jump e moved são para o bridge (ar/jump.js)
  update(pose, ok, now, jump = null) {
    const { motion, good } = this;
    if (!ok) { this.missed = true; motion.restart(); return null; }
    const out = good && this.missed && now - good.t > LOSS_MS ? this.compare(pose, now, jump) : null;
    if (jump?.kind === 'reset' || out) motion.restart();
    motion.learn(pose, now);
    const yaw = [...motion.yaw], level = Math.abs(pose.pitch) < 60; // a apontar para o chão a direção não presta: vale a última
    this.good = { pose, t: now, steps: motion.walk.count, yaw, facing: level || !good || out ? { angle: pose.angle, yaw } : good.facing };
    this.missed = false;
    return out;
  }
  compare(pose, now, jump) {
    const { motion, good } = this, p = good.pose, b = motion.ready(now) ? motion.best : null;
    const ar = { moved: { x: pose.x - p.x, z: pose.z - p.z }, turn: yawChange(p.q, pose.q) }, far = Math.hypot(ar.moved.x, ar.moved.z);
    let same, moved, felt = 'sem sensores';
    const still = far < STILL.base && Math.abs(angleDiff(ar.turn, 0)) < STILL.turn;
    // M21, 18/12: câmara tapada 5 s sem sair do sítio, o AR voltou a 0,0 m e 1°, mas os sensores (erro de 25%) diziam -29°
    if (b && b.error < TRUST && !still && !(b.i < 2 && motion.holeAt > good.t)) {
      const yaw = b.sign * good.yaw[b.i], from = { x: p.x, z: p.z };
      const r = new Reserve([from, from], from, good.facing.angle + yaw - b.sign * good.facing.yaw[b.i], good.steps, yaw); // sem caminho: soma só o movimento
      r.update(motion.walk.count, motion.heading(b), motion.stride);
      same = r.agrees(ar, SAME); moved = r.motion(0); felt = `sensores ${r.walked.toFixed(1)} m e ${r.turn.toFixed(0)} graus`;
    } else same = still || far < BLIND.base && Math.abs(angleDiff(ar.turn, 0)) < BLIND.turn;
    if (jump?.kind === 'reset') same = false;
    const dt = (now - good.t) / 1000, full = { kind: 'reset', before: { ...p, t: good.t }, after: { ...pose, t: now }, dt, fps: 0, gap: 0, ...jump, lost: dt };
    return { same, moved, jump: same ? jump : { ...full, kind: 'reset', before: { ...p, t: good.t } }, text: `AR voltou apos ${dt.toFixed(1)} s: ${felt}, AR ${far.toFixed(1)} m e ${ar.turn.toFixed(0)} graus: ${same ? 'mesma referencia' : 'referencia nova'}` };
  }
}
