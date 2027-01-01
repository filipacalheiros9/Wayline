import { angleDiff, dist, projectOnSegment } from '../core/geometry.js';
import { qrAlignment } from './look.js';

const STEP = 0.2, MIN_LEG = 1.5, MAX_POINTS = 1500;
const NEAR_START = 1.0, MAX_QR_DRIFT = 0.4, MAX_QR_TURN = 12;

export const trailLength = (points) => points.slice(1).reduce((sum, p, i) => sum + dist(p, points[i]), 0);

function follows(leg, other) {
  const near = leg.filter((p) => other.some((q, i) => i > 0 && projectOnSegment(p, other[i - 1], q).d <= 0.9));
  return near.length >= leg.length * 0.8;
}

export class QrTrail {
  constructor(qr, pose) {
    this.qr = { name: qr.name, pos: { ...qr.pos }, facing: qr.facing };
    this.alignment = qrAlignment(this.qr);
    this.phase = 'out';
    this.out = [this.local(pose)];
    this.back = [];
    this.metres = 0;
  }

  local(pose) {
    const p = this.alignment.toMap(pose);
    return { x: +p.x.toFixed(3), z: +p.z.toFixed(3) };
  }

  sample(pose, force = false) {
    if (this.phase === 'check') return true;
    const leg = this[this.phase], p = this.local(pose), moved = dist(p, leg.at(-1));
    if (moved < (force ? 0.01 : STEP)) return true;
    if (leg.length >= MAX_POINTS) return false;
    leg.push(p);
    this.metres += moved;
    return true;
  }

  canTurn(pose) { return dist(this.local(pose), this.out[0]) >= MIN_LEG; }
  canCheck(pose) {
    return this.metres >= MIN_LEG && dist(this.local(pose), this.out[0]) <= NEAR_START;
  }

  turn() {
    this.back = [this.out.at(-1)];
    this.phase = 'back';
    this.metres = 0;
  }

  verify(qr, pose) {
    if (qr.name !== this.qr.name) return 'Aponta para o QR inicial.';
    if (dist(this.local(pose), this.out[0]) > NEAR_START) return 'Aproxima-te do ponto onde começaste.';
    if (dist(qr.pos, this.qr.pos) > MAX_QR_DRIFT || Math.abs(angleDiff(qr.facing, this.qr.facing)) > MAX_QR_TURN)
      return 'O AR deixou de estar alinhado com o QR. Cancela e volta a gravar.';
    if (!follows(this.out, this.back) || !follows(this.back, this.out))
      return 'A ida e a volta ficaram demasiado afastadas. Cancela e volta pelo mesmo caminho.';
    return '';
  }

  draft(id) { return { id, qr: this.qr.name, out: this.out, back: this.back }; }
}
