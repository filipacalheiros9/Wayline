// O AR às vezes perde-se e, quando volta, usa outra referência: a posição salta metros e a direção roda, sem o
// telemóvel se ter mexido (visto no M21: 6 m, 1,4 m em altura e 124° de uma foto para a outra).
import { Alignment, angleDiff, rotate } from '../core/geometry.js';

const WALK = 2, SLACK = 0.4; // ninguém anda a mais de 2 m/s; folga para o tremor (m)
const RISE = 0.5;            // subir ou descer isto de repente (m)
const TURN = 400, TURN_SLACK = 25; // graus/s a rodar o telemóvel muito depressa, e folga

export class JumpWatch {
  constructor() { this.reset(); this.frames = []; this.lostAt = null; this.lostFor = 0; }
  reset() { this.last = null; }
  // Para o registo: como corriam os fotogramas nos 5 s antes (fps, a pior pausa) e quanto tempo esteve perdido logo antes.
  health(now) {
    const f = this.frames.filter((t) => t > now - 5000), gaps = f.slice(1).map((t, i) => t - f[i]);
    const span = f.length > 1 ? (f.at(-1) - f[0]) / 1000 : 1;
    return { fps: (f.length - 1) / span, gap: Math.round(Math.max(0, ...gaps)), lost: this.lostFor / 1000 };
  }

  // Chamar em cada frame. pose: camPose(scene); ok: o tracking está bom; now em ms. Devolve null, ou { kind, before, after }:
  //   'reset'  mudou de referência: a posição e a direção deixam de ser de confiança
  //   'height' só acertou a altura do chão (acontece no arranque): o resto continua certo
  //   'blink'  foi uma falha curta e já recuperou
  update(pose, ok, now) {
    this.frames.push(now); if (this.frames.length > 400) this.frames.splice(0, 100);
    if (!ok) { this.lostAt ??= now; return null; } // enquanto está perdido, a posição é só uma estimativa
    if (this.lostAt !== null) { this.lostFor = now - this.lostAt; this.lostAt = null; } else if (this.last && now - this.last.t > 1000) this.lostFor = 0;
    const before = this.last;
    this.last = { x: pose.x, y: pose.y, z: pose.z, q: pose.q, t: now };
    if (!before) return null;
    const dt = (now - before.t) / 1000, d = Math.hypot(pose.x - before.x, pose.z - before.z), turn = spin(before.q, pose.q);
    const reset = d > SLACK + WALK * dt || turn > TURN_SLACK + TURN * dt, height = Math.abs(pose.y - before.y) > RISE + 0.8 * Math.max(0, dt - 0.5);
    const kind = reset ? 'reset' : height ? 'height' : d > SLACK ? 'blink' : null;
    if (!kind) return null;
    const out = { kind, before, after: this.last, dt, ...(kind === 'reset' ? this.health(now) : {}) };
    this.lostFor = 0; // já contado: o salto seguinte não o repete
    return out;
  }
}

// Uma linha para o registo: o que se passava quando o AR saltou (para perceber porquê)
export const describeJump = (j, extra = '') => `${(j.dt * 1000).toFixed(0)} ms entre fotogramas, perdido ${j.lost.toFixed(1)} s antes, ${j.fps.toFixed(0)} fps, pior pausa ${j.gap} ms${extra}`;

// Quantos graus o telemóvel rodou entre duas orientações [x, y, z, w], em qualquer direção.
export function spin(a, b) { return (2 * Math.acos(Math.min(1, Math.abs(a.reduce((s, v, i) => s + v * b[i], 0)))) * 180) / Math.PI; }
// Quanto a referência rodou à volta da vertical (as duas sabem onde é "para baixo"), no sentido dos ponteiros.
export function yawChange([ax, ay, az, aw], [x, y, z, w]) { // b · a⁻¹
  const dy = -w * ay + y * aw + x * az - z * ax, dw = w * aw + x * ax + y * ay + z * az;
  return angleDiff(-(2 * Math.atan2(dy, dw) * 180) / Math.PI, 0);
}

// Passa um ponto da referência antiga para a nova. moved: quanto o telemóvel se mexeu mesmo entretanto, pelos sensores, nas
// coordenadas antigas ({ x, z, turn }); sem isso, parte do princípio de que quase não se mexeu.
export function bridge(before, after, moved = { x: 0, z: 0, turn: 0 }) {
  const turn = angleDiff(yawChange(before.q, after.q), moved.turn);
  const point = (q) => { const v = rotate({ x: q.x - before.x - moved.x, z: q.z - before.z - moved.z }, turn); return { x: after.x + v.x, z: after.z + v.z }; };
  // carry: passa a pose de uma foto (matriz 4x4 do WebXR, por colunas) para a referência nova, da mesma maneira
  const o = point(before), ex = point({ x: before.x + 1, z: before.z }), ez = point({ x: before.x, z: before.z + 1 });
  const A = [ex.x - o.x, ez.x - o.x, ex.z - o.z, ez.z - o.z], rise = after.y - before.y;
  const tx = o.x - A[0] * before.x - A[1] * before.z, tz = o.z - A[2] * before.x - A[3] * before.z;
  const carry = (m) => { const r = m.slice(); for (let c = 0; c < 4; c++) { const x = m[4 * c], z = m[4 * c + 2], w = m[4 * c + 3];
    r[4 * c] = A[0] * x + A[1] * z + tx * w; r[4 * c + 1] = m[4 * c + 1] + rise * w; r[4 * c + 2] = A[2] * x + A[3] * z + tz * w; } return r; };
  return { turn, rise, point, carry, align: (a) => new Alignment(a.P, point(a.C), -(a.delta + turn)) };
}
