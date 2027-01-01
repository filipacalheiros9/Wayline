import { api } from '../core/api.js';
import { Alignment, angleDiff } from '../core/geometry.js';

export const QR_CAMERA_SIZE = 1280;
export const QR_ANGLE_ERROR = 1.5;

export function readQr(shot, seen) {
  const fd = new FormData();
  fd.append('file', shot.blob, 'qr.jpg');
  fd.append('meta', JSON.stringify({ shot: shot.meta, seen }));
  return api.form('/api/qr', fd);
}

// O centro do QR é a origem, +x é a direita e +z aponta para fora da parede.
export const qrAlignment = ({ pos, facing }) => new Alignment({ x: 0, z: 0 }, pos, facing);

export function qrInMap(seen, alignment) {
  const { x, z } = alignment.toMap(seen.pos);
  return { name: seen.name, x, z, facing: angleDiff(seen.facing + alignment.delta, 0) };
}

export const alignFromQr = (anchor, seen) => new Alignment(anchor, seen.pos, angleDiff(seen.facing, anchor.facing));

// As fotos em que se viu o mesmo QR. Só vale a pena juntar fotos de sítios diferentes: é ao mudar de sítio que o ângulo se acerta.
const MOST = 11, APART = 0.04; // fotos guardadas; metros entre elas

export class QrLook {
  constructor() { this.clear(); }
  clear() { this.name = null; this.list = []; }
  add(name, look) {
    if (name !== this.name) { this.clear(); this.name = name; }
    const p = this.list.at(-1), at = (l) => l.m.slice(12, 15);
    if (p && Math.hypot(...at(p).map((v, i) => v - at(look)[i])) < APART) return; // quase do mesmo sítio: não acrescenta nada
    this.list.push({ name, ...look }); if (this.list.length > MOST) this.list.shift();
  }
}
// Onde se está agora em relação ao QR: ele está parado na parede, por isso basta a pose do AR. Assim os números acompanham quem
// anda, sem esperar pela resposta à foto seguinte. qr: { pos, facing } no AR; p: pose do telemóvel.
export function standing({ pos, facing }, p) {
  const r = (facing * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), x = p.x - pos.x, z = p.z - pos.z;
  const side = x * c - z * s, front = x * s + z * c;
  return { side, front, distance: Math.hypot(x, p.y - pos.y, z), angle: (Math.atan2(side, front) * 180) / Math.PI };
}
// De que lado do QR se está, para quem olha para ele. Positivo é à direita.
export function sideText(angle) { const a = Math.round(angle); return a === 0 ? '0°' : `${Math.abs(a)}° ${a > 0 ? 'dir.' : 'esq.'}`; }
