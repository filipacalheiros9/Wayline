// Rota a partir de onde se está, e indicações de viragem tiradas da forma do caminho. Tudo em coordenadas do mapa.
import { angleDiff, angleOf, dist, projectOnSegment } from '../core/geometry.js';
import { onFloor } from '../map/floors.js';
import { astar, byId, routeCost } from '../map/graph.js';

const REACH = 3;   // ir ter com o caminho custa mais do que segui-lo
const CLOSE = 1;   // m: só se entra num caminho quase tão perto como o mais perto, para não atravessar paredes
const TURN = 40;   // graus: abaixo disto o corredor só faz uma curva leve
const LOOK = 1;    // m antes e depois de um canto, para medir a viragem

// Melhor rota de um ponto do mapa até um local. Entra no caminho no sítio mais perto, mesmo a meio de um corredor.
// Devolve { start: {x, z}, ids } ou null.
export function routeFromHere(map, m, floor, dest) {
  const N = byId(map), part = onFloor(map, floor), routes = {};
  const from = (id) => (id in routes ? routes[id] : (routes[id] = astar(map, id, dest)));
  let best = null;
  const near = Math.min(...part.edges.map(([a, b]) => projectOnSegment(m, N[a], N[b]).d), ...part.nodes.map((n) => dist(n, m)));
  const offer = (start, id, d) => {
    if (d > near + CLOSE) return;
    const ids = from(id);
    if (!ids) return;
    const cost = d * REACH + dist(start, N[id]) + routeCost(map, ids);
    if (!best || cost < best.cost) best = { cost, start, ids };
  };
  for (const [a, b] of part.edges) { const p = projectOnSegment(m, N[a], N[b]); offer(p.s, a, p.d); offer(p.s, b, p.d); }
  for (const n of part.nodes) offer({ x: n.x, z: n.z }, n.id, dist(n, m));
  return best && { start: best.start, ids: best.ids };
}

// Ponto a d metros do vértice i, para a frente (way = 1) ou para trás (-1), ao longo do caminho.
function along(pts, i, d, way) {
  let at = pts[i];
  for (let k = i + way; k >= 0 && k < pts.length; k += way) {
    const L = dist(at, pts[k]);
    if (L >= d) return { x: at.x + ((pts[k].x - at.x) * d) / L, z: at.z + ((pts[k].z - at.z) * d) / L };
    d -= L; at = pts[k];
  }
  return at;
}

// Viragens que faltam, por ordem. pts: caminho do piso; next: índice do próximo ponto; m: onde se está.
// Devolve [{ kind: 'left' | 'right', metres }] e, no fim, { kind: 'end', metres }.
export function stepsAhead(pts, next, m) {
  const out = [];
  let d = dist(m, pts[next]), skip = -1;
  for (let i = next; i < pts.length - 1; i++) {
    if (i > 0 && d > skip) {
      const a = along(pts, i, LOOK, -1), b = along(pts, i, LOOK, 1), turn = angleDiff(angleOf(b.x - pts[i].x, b.z - pts[i].z), angleOf(pts[i].x - a.x, pts[i].z - a.z));
      if (Math.abs(turn) > TURN) { out.push({ kind: turn > 0 ? 'right' : 'left', metres: d }); skip = d + LOOK * 1.2; } // dois pontos juntos são o mesmo canto
    }
    d += dist(pts[i], pts[i + 1]);
  }
  out.push({ kind: 'end', metres: d });
  return out;
}

// Para que lado se deve olhar agora: direção de quem está em m para um pouco mais à frente no caminho.
export function wayAhead(pts, next, m) {
  const L = dist(m, pts[next]);
  const p = L >= LOOK * 1.5 ? pts[next] : along([m, ...pts.slice(next)], 0, LOOK * 1.5, 1);
  return angleOf(p.x - m.x, p.z - m.z);
}

// Cantos redondos (raio r), para a linha no chão não fazer bicos.
export function roundCorners(pts, r = 0.7, steps = 8) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]], cut = (p) => { const L = dist(p, b) || 1, k = Math.min(r, L / 2) / L; return { x: b.x + (p.x - b.x) * k, z: b.z + (p.z - b.z) * k }; };
    const s = cut(a), e = cut(c);
    for (let k = 0; k <= steps; k++) { const t = k / steps, u = 1 - t; out.push({ x: u * u * s.x + 2 * u * t * b.x + t * t * e.x, z: u * u * s.z + 2 * u * t * b.z + t * t * e.z }); }
  }
  if (pts.length > 1) out.push(pts.at(-1));
  return out;
}
