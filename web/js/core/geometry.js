// Geometria no plano do chão: ângulos, rotações, segmentos e alinhamento entre o mapa e a sessão AR.
// Convenção: x = direita/este, -z = frente/norte. Ângulos em graus, a partir de -z, no sentido dos ponteiros.

export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const norm360 = (a) => ((a % 360) + 360) % 360;
export function circularMean(degs) {
  let s = 0, c = 0;
  for (const d of degs) { s += Math.sin((d * Math.PI) / 180); c += Math.cos((d * Math.PI) / 180); }
  return norm360((Math.atan2(s, c) * 180) / Math.PI);
}
// Ângulo de uma direção (dx, dz) no plano do chão, medido a partir de -z no sentido dos ponteiros (como a bússola).
export const angleOf = (dx, dz) => norm360((Math.atan2(dx, -dz) * 180) / Math.PI);

// Diferença a − b entre dois ângulos, com sinal (−180 a 180).
export const angleDiff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

// Roda um vetor do chão no sentido dos ponteiros (visto de cima).
export function rotate(v, deg) {
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: v.x * c - v.z * s, z: v.z * c + v.x * s };
}

// O mapa tem sempre o norte em -z. Numa sessão AR, o "norte" está noutro ângulo (offset).
// mapAnchor (posição no mapa) corresponde a xrAnchor (posição no AR).
export class Alignment {
  constructor(mapAnchor, xrAnchor, xrNorthOffset) {
    this.P = mapAnchor; this.C = xrAnchor; this.delta = -xrNorthOffset;
  }
  toXR(p) { const v = rotate({ x: p.x - this.P.x, z: p.z - this.P.z }, this.delta); return { x: this.C.x + v.x, z: this.C.z + v.z }; }
  toMap(q) { const v = rotate({ x: q.x - this.C.x, z: q.z - this.C.z }, -this.delta); return { x: this.P.x + v.x, z: this.P.z + v.z }; }
  headingToMap(xrAngle) { return norm360(xrAngle - this.delta); }
}

// Alinhamento a meio caminho entre a (f = 0) e b (f = 1), acertado no ponto q do AR. Reparte o desvio do AR
// por um troço: no início ainda vale o alinhamento antigo, no fim já vale o corrigido.
export function blendAlign(a, b, f, q) {
  const A = a.toMap(q), B = b.toMap(q);
  return new Alignment({ x: A.x + (B.x - A.x) * f, z: A.z + (B.z - A.z) * f }, { x: q.x, z: q.z }, norm360(-a.delta + angleDiff(-b.delta, -a.delta) * f));
}

// Ponto mais perto de p num segmento a-b. t = 0 no início, 1 no fim.
export function projectOnSegment(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2));
  const s = { x: a.x + dx * t, z: a.z + dz * t };
  const L = Math.sqrt(L2);
  return { t, s, d: Math.hypot(p.x - s.x, p.z - s.z), dir: { x: dx / L, z: dz / L }, len: L };
}

// Melhor rotação + translação (sem escala) que leva os pontos do mapa aos pontos do AR — mínimos quadrados (Umeyama 2D).
// pairs: [{ map:{x,z}, xr:{x,z} }]. Com 1 par usa fallbackOffset (bússola) para a rotação.
// Devolve { align, rms } — rms = erro médio (m) entre onde o mapa diz e onde o AR viu.
// opts.minBaseline: só calcula a rotação se os pontos estiverem pelo menos a esta distância (m) uns dos outros —
//   com pontos perto, um erro pequeno na mira dá uma rotação grande (30 cm em 1,9 m ≈ 9°).
// A posição fica acertada pelo ÚLTIMO par (é a melhor estimativa do desvio no sítio onde estás agora).
export function fitAlignment(pairs, fallbackOffset, opts = {}) {
  const { minBaseline = 3 } = opts;
  if (!pairs.length) return null;
  const n = pairs.length;
  const Pm = { x: pairs.reduce((s, p) => s + p.map.x, 0) / n, z: pairs.reduce((s, p) => s + p.map.z, 0) / n };
  const Qm = { x: pairs.reduce((s, p) => s + p.xr.x, 0) / n, z: pairs.reduce((s, p) => s + p.xr.z, 0) / n };
  let spread = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    spread = Math.max(spread, Math.hypot(pairs[i].map.x - pairs[j].map.x, pairs[i].map.z - pairs[j].map.z));
  }
  let offset = fallbackOffset, rotated = false;
  if (n >= 2 && spread >= minBaseline) {
    rotated = true;
    let sc = 0, ss = 0;
    for (const { map: p, xr: q } of pairs) {
      const px = p.x - Pm.x, pz = p.z - Pm.z, qx = q.x - Qm.x, qz = q.z - Qm.z;
      sc += px * qx + pz * qz;
      ss += px * qz - pz * qx;
    }
    const theta = (Math.atan2(ss, sc) * 180) / Math.PI; // rotação mapa -> AR
    offset = norm360(-theta);
  }
  const last = pairs[n - 1];
  const align = new Alignment(last.map, last.xr, offset);
  const rms = Math.sqrt(pairs.reduce((s, { map: p, xr: q }) => { const r = align.toXR(p); return s + (r.x - q.x) ** 2 + (r.z - q.z) ** 2; }, 0) / n);
  return { align, rms, rotated, spread };
}
