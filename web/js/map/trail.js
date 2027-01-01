// Caminho gravado a andar -> pontos de passagem + ligações do mapa.
import { projectOnSegment } from '../core/geometry.js';
import { floorOf } from './floors.js';
import { byId, hasPos } from './graph.js';

// Ramer–Douglas–Peucker: fica só com os vértices onde o caminho muda de direção.
export function simplifyPath(pts, eps, keep = new Set()) {
  if (pts.length < 3) return pts.map((_, i) => i);
  const out = new Set([0, pts.length - 1, ...keep]);
  const rec = (i, j) => {
    let best = -1, bd = 0;
    for (let k = i + 1; k < j; k++) {
      const d = projectOnSegment(pts[k], pts[i], pts[j]).d;
      if (d > bd) { bd = d; best = k; }
    }
    if (bd > eps) { out.add(best); rec(i, best); rec(best, j); }
  };
  const ks = [...out].sort((a, b) => a - b);
  for (let i = 1; i < ks.length; i++) rec(ks[i - 1], ks[i]);
  return [...out].sort((a, b) => a - b);
}

function segIntersect(p, p2, q, q2) {
  const rx = p2.x - p.x, rz = p2.z - p.z, sx = q2.x - q.x, sz = q2.z - q.z;
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((q.x - p.x) * sz - (q.z - p.z) * sx) / den;
  const u = ((q.x - p.x) * rz - (q.z - p.z) * rx) / den;
  if (t <= 0.05 || t >= 0.95 || u <= 0.05 || u >= 0.95) return null;
  return { x: p.x + rx * t, z: p.z + rz * t, t };
}

// Acrescenta ao mapa (in place) um caminho gravado. pts: posições no mapa por ordem.
// opts.startId / opts.endId: nós onde o caminho começa/acaba (ex.: o local que acabaste de marcar).
// opts.floor: piso do caminho; só se junta e cruza com locais e ligações desse piso.
// As ligações por onde se andou ficam marcadas, [a, b, 'walk']. As linhas retas (sem marca) são só palpites:
// o caminho não se junta a elas, e a que houver entre o início e o fim sai.
// Devolve { added, edges, last } (nº de pontos de passagem criados, ligações novas e o nó onde o caminho acaba).
export function addTrailToMap(map, pts, opts = {}) {
  const { eps = 0.35, snap = 0.7, edgeSnap = 0.5, floor = 0 } = opts;
  const here = (n) => hasPos(n) && floorOf(n) === floor;
  if (pts.length < 2 && !(opts.startId && opts.endId)) return { added: 0, edges: 0, last: opts.startId ?? null };
  const N = () => byId(map);
  let wp = map.nodes.filter((n) => n.waypoint).length + 1;
  const uid = () => { let id; do { id = 'p' + wp++; } while (map.nodes.some((n) => n.id === id)); return id; };
  const newNode = (p) => { const n = { id: uid(), name: 'Passagem', x: +p.x.toFixed(2), z: +p.z.toFixed(2), floor, link: null, destination: false, waypoint: true }; map.nodes.push(n); added++; return n; };
  const findEdge = (a, b) => map.edges.find(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const addEdge = (a, b) => {
    if (a === b) return;
    const old = findEdge(a, b);
    if (!old) { map.edges.push([a, b, 'walk']); edges++; } else old[2] = 'walk';
  };
  const removeEdge = (a, b) => { map.edges = map.edges.filter(([x, y]) => !((x === a && y === b) || (x === b && y === a))); };
  let added = 0, edges = 0;
  if (opts.startId && opts.endId && findEdge(opts.startId, opts.endId)?.[2] !== 'walk') removeEdge(opts.startId, opts.endId);

  // nó já existente perto de p (o mais perto até "snap" metros)
  const nearNode = (p, exclude) => {
    let best = null, bd = snap;
    for (const n of map.nodes) {
      if (!here(n) || n.id === exclude) continue;
      const d = Math.hypot(n.x - p.x, n.z - p.z);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  };
  // ligação existente que passa perto de p (para criar um cruzamento a meio dela)
  const nearEdge = (p) => {
    const M = N(); let best = null, bd = edgeSnap;
    for (const [a, b, mark] of map.edges) {
      if (!mark || !here(M[a]) || !here(M[b])) continue;
      const r = projectOnSegment(p, M[a], M[b]);
      if (r.t > 0.1 && r.t < 0.9 && r.d < bd) { bd = r.d; best = { a, b, s: r.s }; }
    }
    return best;
  };
  const splitEdge = (a, b, node) => { removeEdge(a, b); addEdge(a, node.id); addEdge(node.id, b); };

  // 1) vértices importantes do caminho
  const idx = simplifyPath(pts, eps);
  const verts = idx.map((i) => pts[i]);

  // 2) cada vértice vira um nó: reutiliza um nó perto, ou corta uma ligação perto, ou cria um ponto de passagem
  const ids = [];
  verts.forEach((p, k) => {
    if (k === 0 && opts.startId) { ids.push(opts.startId); return; }
    if (k === verts.length - 1 && opts.endId) { ids.push(opts.endId); return; }
    const n = nearNode(p);
    if (n) { ids.push(n.id); return; }
    const e = nearEdge(p);
    if (e) { const j = newNode(e.s); splitEdge(e.a, e.b, j); ids.push(j.id); return; }
    ids.push(newNode(p).id);
  });
  if (opts.endId && ids[ids.length - 1] !== opts.endId) ids.push(opts.endId);

  // 3) liga os vértices seguidos; se um troço novo cruzar uma ligação antiga, cria lá um cruzamento
  // troços que passam por cima de nós existentes são partidos nesses nós (evita ligações duplicadas)
  const chain = [ids[0]];
  for (let k = 1; k < ids.length; k++) {
    const M = N(), a = M[chain[chain.length - 1]], b = M[ids[k]];
    if (a.id !== b.id) {
      const on = map.nodes.filter((n) => here(n) && n.id !== a.id && n.id !== b.id)
        .map((n) => ({ n, r: projectOnSegment(n, a, b) }))
        .filter(({ r }) => r.d < edgeSnap && r.t > 0.05 && r.t < 0.95)
        .sort((u, v) => u.r.t - v.r.t);
      for (const { n } of on) chain.push(n.id);
    }
    chain.push(ids[k]);
  }
  for (let k = 1; k < chain.length; k++) {
    let from = chain[k - 1];
    const to = chain[k];
    if (from === to) continue;
    const M = N();
    const crossings = [];
    for (const [a, b, mark] of map.edges) {
      if (!mark || [a, b].includes(from) || [a, b].includes(to) || !here(M[a]) || !here(M[b])) continue;
      const x = segIntersect(M[from], M[to], M[a], M[b]);
      if (x) crossings.push({ ...x, a, b });
    }
    crossings.sort((u, v) => u.t - v.t);
    for (const c of crossings) {
      const j = newNode(c); splitEdge(c.a, c.b, j);
      addEdge(from, j.id); from = j.id;
    }
    addEdge(from, to);
  }
  return { added, edges, last: ids.at(-1) };
}
