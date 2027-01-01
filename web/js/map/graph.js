// O mapa como grafo: { nodes: [{ id, name, x, z, floor, link, destination, waypoint, icon, moved }], edges: [[id, id, 'walk'?]] }.
// 'walk': caminho gravado a andar; sem isso é uma linha reta, que pode atravessar paredes.
// floor: piso (0, 1, -1...). link: 'stairs' ou 'lift' nos locais que ligam pisos.
import { dist } from '../core/geometry.js';

export const hasPos = (n) => n && n.x !== null && n.z !== null && n.x !== undefined;
export const byId = (map) => Object.fromEntries(map.nodes.map((n) => [n.id, n]));

// Custo de ir de um local a outro ligado, em metros equivalentes: mudar de piso custa tempo.
function cost(a, b) {
  const floors = Math.abs((a.floor ?? 0) - (b.floor ?? 0));
  return dist(a, b) + (floors ? (a.link === 'lift' ? 15 + 3 * floors : 10 * floors) : 0);
}

// A* sobre o grafo (só nós com posição). Devolve lista de ids ou null.
// opts.avoidStairs: rota acessível, só muda de piso por elevador.
export function astar(map, startId, goalId, opts = {}) {
  const N = byId(map);
  const start = N[startId], goal = N[goalId];
  if (!hasPos(start) || !hasPos(goal)) return null;
  const adj = {};
  for (const [a, b] of map.edges) {
    if (!hasPos(N[a]) || !hasPos(N[b])) continue;
    if (opts.avoidStairs && (N[a].floor ?? 0) !== (N[b].floor ?? 0) && N[a].link === 'stairs') continue;
    (adj[a] ||= []).push(b);
    (adj[b] ||= []).push(a);
  }
  const g = { [startId]: 0 }, came = {};
  const open = new Set([startId]);
  const f = (id) => g[id] + dist(N[id], goal);
  while (open.size) {
    let cur = null;
    for (const id of open) if (cur === null || f(id) < f(cur)) cur = id;
    if (cur === goalId) {
      const path = [cur];
      while (came[path[0]]) path.unshift(came[path[0]]);
      return path;
    }
    open.delete(cur);
    for (const nb of adj[cur] || []) {
      const ng = g[cur] + cost(N[cur], N[nb]);
      if (g[nb] === undefined || ng < g[nb]) { g[nb] = ng; came[nb] = cur; open.add(nb); }
    }
  }
  return null;
}
// Custo total de uma rota (metros equivalentes, com as mudanças de piso).
export function routeCost(map, ids) {
  const N = byId(map);
  return ids.slice(1).reduce((sum, id, i) => sum + cost(N[ids[i]], N[id]), 0);
}
// Metros a andar (na horizontal).
export function pathLength(map, ids) {
  const N = byId(map);
  let L = 0;
  for (let i = 1; i < ids.length; i++) L += dist(N[ids[i - 1]], N[ids[i]]);
  return L;
}


export const slug = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'local';

// Cria um local ainda sem posição, com um id que não existe no mapa.
export function addPlace(map, name) {
  let id = slug(name), k = 2;
  while (map.nodes.some((n) => n.id === id)) id = slug(name) + '-' + k++;
  const node = { id, name, x: null, z: null, floor: 0, link: null, destination: true };
  map.nodes.push(node);
  return node;
}

export const linked = (map, a, b) => map.edges.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
