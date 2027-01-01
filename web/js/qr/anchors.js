// Referências QR fixas; não são vértices do grafo nem destinos navegáveis.
import { angleDiff, dist } from '../core/geometry.js';
import { floorOf } from '../map/floors.js';
import { hasPos } from '../map/graph.js';
import { alignFromQr, qrInMap } from './look.js';

export function qrAnchors(map, invalid = false) {
  return [...(map.qrAnchors || []), ...map.nodes.filter((n) => hasPos(n) && n.qr && (invalid || !n.moved))
    .map((n) => ({ ...n.qr, floor: floorOf(n), placeId: n.id }))];
}
export const findQr = (map, name, invalid = false) => qrAnchors(map, invalid).find((q) => q.name === name);
export function registerQr(map, seen, align, floor, placeId = null) {
  if (!seen?.ready || findQr(map, seen.name, true)) return null;
  const q = { ...qrInMap(seen, align), floor, ...(placeId ? { placeId } : {}) };
  if (!/^[A-Z0-9-]{1,12}$/.test(q.name) || ![q.x, q.z, q.facing].every(Number.isFinite) || !Number.isInteger(floor)) return null;
  (map.qrAnchors ||= []).push(q);
  return q;
}
// O QR põe-nos longe de onde já se sabia estar? Então é mais provável a folha ter mudado de sítio, ou haver um número repetido.
const QR_FAR = 1.5, QR_TURNED = 20; // metros e graus: os limites das correções pela câmara ao mapear
export function qrTooFar(anchor, seen, align, at) {
  const mapped = alignFromQr(anchor, seen);
  return dist(align.toMap(at), mapped.toMap(at)) > QR_FAR || Math.abs(angleDiff(align.delta, mapped.delta)) > QR_TURNED;
}
export function removeQr(map, name) {
  if (map.qrAnchors) map.qrAnchors = map.qrAnchors.filter((q) => q.name !== name);
  for (const n of map.nodes) if (n.qr?.name === name) delete n.qr;
}

// Novos QR: duas leituras compatíveis antes de fixar a posição. Nunca junta referências de sessões AR diferentes.
export class QrAgreement {
  constructor() { this.reset(); }
  reset() { this.previous = null; }
  accept(seen, now) {
    if (!seen?.ready) return false;
    const old = this.previous;
    this.previous = { seen, now };
    return !!old && now - old.now <= 5000 && old.seen.name === seen.name && dist(old.seen.pos, seen.pos) <= 0.25 && Math.abs(angleDiff(old.seen.facing, seen.facing)) <= 8;
  }
}
