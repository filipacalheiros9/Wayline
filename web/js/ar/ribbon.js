// A linha do visitante: uma fita larga no chão, na cor do piso, com margem branca, cantos redondos e setas no sentido do
// percurso. É uma só malha por cor, para pesar pouco no telemóvel.
import { roundCorners } from '../navigation/steps.js';

const WIDE = 0.15, EDGE = 0.19; // metade da largura da cor e da margem (m)
const ARROW = 0.9;              // m entre setas

const mesh = (pos, idx, color, opacity = 1) => {
  const T = window.AFRAME.THREE, g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  return new T.Mesh(g, new T.MeshBasicMaterial({ color, side: T.DoubleSide, transparent: opacity < 1, opacity }));
};
function band(pts, half, y) { // fita ao longo dos pontos
  const pos = [], idx = [];
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], L = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = (-(b.z - a.z) / L) * half, nz = ((b.x - a.x) / L) * half;
    pos.push(p.x + nx, y, p.z + nz, p.x - nx, y, p.z - nz);
    if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
  });
  return [pos, idx];
}
function arrows(pts, y) {
  const pos = [], idx = [];
  let run = 0, next = 0.6;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b.x - a.x, b.z - a.z);
    if (!L) continue;
    const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
    for (; next <= run + L; next += ARROW) {
      const d = next - run, cx = a.x + ux * d, cz = a.z + uz * d, at = (f, s) => pos.push(cx + ux * f - uz * s, y, cz + uz * f + ux * s), k = pos.length / 3;
      at(-0.08, -0.09); at(0, -0.09); at(0.04, 0); at(0.12, 0); at(-0.08, 0.09); at(0, 0.09);
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, k + 4, k + 2, k + 5, k + 5, k + 2, k + 3);
    }
    run += L;
  }
  return [pos, idx];
}

// pts: posições no AR; y: altura do chão. Devolve a entidade, já dentro de parent.
export function drawRibbon(parent, pts, y, { color, on }) {
  const e = document.createElement('a-entity'), T = window.AFRAME.THREE, group = new T.Group(), smooth = roundCorners(pts);
  group.add(mesh(...band(smooth, EDGE, y), '#ffffff', 0.92), mesh(...band(smooth, WIDE, y + 0.004), color), mesh(...arrows(smooth, y + 0.008), on, 0.75));
  e.setObject3D('mesh', group); parent.appendChild(e);
  return e;
}
// Alvo no sítio de chegada (ou no fundo das escadas)
export function drawTarget(parent, p, y, { color, on }) {
  const e = document.createElement('a-entity'), T = window.AFRAME.THREE, group = new T.Group();
  [['#ffffff', 0.42], [color, 0.37], [on, 0.12]].forEach(([c, r], i) => { const m = new T.Mesh(new T.CircleGeometry(r, 40), new T.MeshBasicMaterial({ color: c, side: T.DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.y = 0.01 + i * 0.004; group.add(m); });
  e.setAttribute('class', 'target'); e.setAttribute('position', `${p.x} ${y} ${p.z}`); e.setObject3D('mesh', group); parent.appendChild(e);
  return e;
}
