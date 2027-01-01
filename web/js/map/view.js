// O mapa como se mostra a quem o gere. No mapa guardado, um caminho é uma fila de pontos de passagem;
// aqui é uma coisa só, de um local (ou cruzamento) ao seguinte, com o estado: gravado, só na ida, linha reta...
import { angleDiff, angleOf, dist } from '../core/geometry.js';
import { floorOf } from './floors.js';
import { byId, hasPos } from './graph.js';
import { qrAnchors } from '../qr/anchors.js';

export const WEAK = 2000; // pontos 3D: abaixo disto o local reconhece-se mal (o Quarto, escuro, teve 6500)

// Caminhos: cada um é a lista de ids entre dois locais, cruzamentos ou pontas soltas.
export function chains(map) {
  const N = byId(map), near = {};
  for (const [a, b] of map.edges) { if (hasPos(N[a]) && hasPos(N[b])) { (near[a] ||= []).push(b); (near[b] ||= []).push(a); } }
  const stop = (id) => !N[id].waypoint || near[id].length !== 2, seen = new Set(), out = [], key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const follow = (from, to) => {
    const ids = [from, to]; seen.add(key(from, to));
    while (!stop(ids.at(-1))) {
      const next = near[ids.at(-1)].find((id) => !seen.has(key(ids.at(-1), id)));
      if (!next) break;
      seen.add(key(ids.at(-1), next)); ids.push(next);
    }
    return ids;
  };
  for (const id of Object.keys(near)) if (stop(id)) for (const to of near[id]) if (!seen.has(key(id, to))) out.push(follow(id, to));
  for (const [a, b] of map.edges) if (near[a]?.includes(b) && !seen.has(key(a, b))) out.push(follow(a, b)); // anel sem nenhum local
  return out;
}

// Que parte do caminho tem fotos tiradas a andar neste sentido (0 a 1)? pts: posições; cams: [[x, z, direção]]
export function coverage(pts, cams) {
  let all = 0, good = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = dist(a, b), way = angleOf(b.x - a.x, b.z - a.z), n = Math.max(1, Math.round(L / 0.5));
    for (let k = 0; k < n; k++) {
      const p = { x: a.x + ((b.x - a.x) * (k + 0.5)) / n, z: a.z + ((b.z - a.z) * (k + 0.5)) / n };
      all += L / n;
      if (cams.some(([x, z, h]) => Math.hypot(x - p.x, z - p.z) < 1 && Math.abs(angleDiff(h, way)) < 60)) good += L / n;
    }
  }
  return all ? good / all : 1;
}

// Para que lado fica o nome, para não tapar as linhas: direita, por cima ou por baixo.
function labelSide(n, around) {
  const ways = around.map((o) => angleOf(o.x - n.x, o.z - n.z)), free = (dir) => ways.every((w) => Math.abs(angleDiff(w, dir)) > 50);
  return free(90) ? null : free(0) ? 'above' : free(180) ? 'below' : null;
}

// clouds: { id: pontos }, trails: [{ floor, cams }]. Devolve { floors (de cima para baixo), nodes, edges }.
export function viewOf(map, clouds, trails) {
  const N = byId(map), list = chains(map), marks = {}, ends = {};
  for (const [a, b, m] of map.edges) marks[a + '|' + b] = marks[b + '|' + a] = m || null;
  const edges = list.map((ids) => {
    const own = ids.slice(1).map((id, i) => marks[ids[i] + '|' + id]), a = ids[0], b = ids.at(-1), up = floorOf(N[a]) !== floorOf(N[b]);
    ends[a] = (ends[a] || 0) + 1; ends[b] = (ends[b] || 0) + 1;
    const e = { a, b, ids, pts: ids.map((id) => [N[id].x, N[id].z]), rec: up || own.every(Boolean), hand: own.includes('hand'), one: false, from: a, to: b };
    if (e.rec && !up && !e.hand) { // falta gravar num dos sentidos?
      const cams = trails.filter((t) => t.floor === floorOf(N[a])).flatMap((t) => t.cams || []), pts = ids.map((id) => N[id]);
      const go = coverage(pts, cams) >= 0.5, back = coverage([...pts].reverse(), cams) >= 0.5;
      e.one = !(go && back); e.none = !go && !back;
      if (go && !back) { e.from = b; e.to = a; }
    }
    return e;
  });
  const nodes = map.nodes.filter((n) => hasPos(n) && (!n.waypoint || ends[n.id])).map((n) => ({
    id: n.id, floor: floorOf(n), x: n.x, z: n.z, way: n.waypoint, icon: n.icon ?? null, stairs: n.link === 'stairs', dest: n.destination !== false && !n.link && !n.waypoint,
    name: n.waypoint ? '' : n.name, tag: ends[n.id] > 1 ? 'cruzamento' : 'fim do caminho', points: clouds[n.id] || 0, qr: n.qr,
    scan: !clouds[n.id] ? null : n.moved || clouds[n.id] < WEAK ? 'weak' : 'ok', moved: !!n.moved,
    side: labelSide(n, map.edges.filter((e) => e[0] === n.id || e[1] === n.id).map((e) => N[e[0] === n.id ? e[1] : e[0]]).filter((o) => hasPos(o) && floorOf(o) === floorOf(n))),
  }));
  const anchors = qrAnchors(map);
  return { floors: [...new Set([...(map.floors?.length ? map.floors : [0]), ...nodes.map((n) => n.floor), ...anchors.map((q) => q.floor)])].sort((a, b) => b - a), nodes, edges, qrAnchors: anchors };
}
