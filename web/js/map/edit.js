// Alterações ao mapa feitas à mão, na gestão. Mexem no mapa que recebem; quem chama guarda-o no servidor.
import { canLink, floorOf } from './floors.js';
import { addPlace, byId, linked } from './graph.js';
import { chains } from './view.js';

const touches = (e, id) => e[0] === id || e[1] === id;
const r2 = (v) => Math.round(v * 100) / 100;
const freeWaypoint = (map) => { let k = 1; while (map.nodes.some((n) => n.id === 'p' + k)) k++; return 'p' + k; };
const dropLonely = (map, ids) => { map.nodes = map.nodes.filter((n) => !(n.waypoint && ids.includes(n.id) && !map.edges.some((e) => touches(e, n.id)))); };

// Mudar de piso ou de tipo pode deixar ligações impossíveis: devolve quantas se apagaram.
export function tidy(map) {
  const N = byId(map), before = map.edges.length;
  map.edges = map.edges.filter(([a, b]) => canLink(N[a], N[b]));
  return before - map.edges.length;
}

export function newPlace(map, name, floor, p) {
  const n = addPlace(map, name);
  Object.assign(n, { x: r2(p.x), z: r2(p.z), floor });
  return n;
}
export const ABSORB = 0.7; // metros
// Um local marcado em cima de um ponto de passagem toma o lugar dele, para não ficarem dois caminhos lado a lado.
export function absorb(map, id) {
  const n = byId(map)[id];
  for (const w of map.nodes.filter((k) => k.waypoint && floorOf(k) === floorOf(n) && Math.hypot(k.x - n.x, k.z - n.z) < ABSORB)) {
    const seen = new Set();
    map.edges = map.edges.map((e) => [e[0] === w.id ? id : e[0], e[1] === w.id ? id : e[1], ...e.slice(2)]).filter((e) => {
      const key = [e[0], e[1]].sort().join('|');
      return e[0] !== e[1] && !seen.has(key) && seen.add(key);
    });
    map.nodes = map.nodes.filter((k) => k !== w);
  }
}
// Mudar de sítio um local já varrido deixa os pontos 3D para trás: fica marcado para se varrer outra vez.
export function move(map, id, p, scanned = false) {
  const n = byId(map)[id];
  n.x = r2(p.x); n.z = r2(p.z);
  if (scanned) { n.moved = true; for (const q of map.qrAnchors || []) if (q.placeId === id) delete q.placeId; }
}
export function setFloor(map, id, floor, scanned = false) {
  const n = byId(map)[id];
  if (floorOf(n) !== floor) { delete n.qr; for (const q of map.qrAnchors || []) if (q.placeId === id) delete q.placeId; }
  n.floor = floor;
  if (scanned) n.moved = true;
  return tidy(map);
}
// kind: 'dest' (aparece ao visitante), 'pass' (só passagem) ou 'stairs' (liga pisos)
export function setKind(map, id, kind) {
  const n = byId(map)[id];
  n.link = kind === 'stairs' ? 'stairs' : null; n.destination = kind === 'dest';
  return tidy(map);
}
export function connect(map, a, b) {
  const N = byId(map);
  if (a === b || linked(map, a, b) || !canLink(N[a], N[b])) return false;
  map.edges.push([a, b]);
  return true;
}
// Apaga um local. Se um caminho passa por ele, o caminho fica: o local dá lugar a um ponto de passagem.
export function removePlace(map, id) {
  for (const q of map.qrAnchors || []) if (q.placeId === id) delete q.placeId;
  const n = byId(map)[id], on = map.edges.filter((e) => touches(e, id)), N = byId(map);
  const through = on.filter((e) => e[2] && floorOf(N[e[0]]) === floorOf(N[e[1]]));
  if (through.length >= 2) {
    const way = freeWaypoint(map);
    map.nodes.push({ id: way, name: 'Passagem', x: n.x, z: n.z, floor: floorOf(n), link: null, destination: false, waypoint: true });
    map.edges = map.edges.filter((e) => !touches(e, id) || through.includes(e)).map((e) => [e[0] === id ? way : e[0], e[1] === id ? way : e[1], ...e.slice(2)]);
  } else {
    for (const ids of chains(map).filter((c) => c[0] === id || c.at(-1) === id)) removePath(map, ids); // e as pontas que ficavam soltas
  }
  map.nodes = map.nodes.filter((k) => k.id !== id);
}
const along = (ids) => { const set = new Set(); ids.slice(1).forEach((id, i) => { set.add(ids[i] + '|' + id); set.add(id + '|' + ids[i]); }); return (e) => set.has(e[0] + '|' + e[1]); };
export function removePath(map, ids) {
  const on = along(ids);
  map.edges = map.edges.filter((e) => !on(e));
  dropLonely(map, ids);
}
// Desenhar à mão: a linha reta passa a caminho, para se lhe poderem pôr curvas
export function drawByHand(map, ids) { const on = along(ids); for (const e of map.edges) if (on(e)) e[2] = 'hand'; }
// Curva nova a meio de um troço. Devolve o id do ponto de passagem.
export function addBend(map, a, b, p) {
  const i = map.edges.findIndex((e) => touches(e, a) && touches(e, b)), id = freeWaypoint(map), mark = map.edges[i][2] || 'hand';
  map.nodes.push({ id, name: 'Passagem', x: r2(p.x), z: r2(p.z), floor: floorOf(byId(map)[a]), link: null, destination: false, waypoint: true });
  map.edges.splice(i, 1, [a, id, mark], [id, b, mark]);
  return id;
}
export function addFloor(map, f) { map.floors = [...new Set([...(map.floors || []), f])].sort((a, b) => a - b); }
export function removeFloor(map, f) {
  const gone = new Set(map.nodes.filter((n) => floorOf(n) === f && n.x !== null).map((n) => n.id));
  map.nodes = map.nodes.filter((n) => !gone.has(n.id));
  map.edges = map.edges.filter((e) => !gone.has(e[0]) && !gone.has(e[1]));
  map.floors = (map.floors || []).filter((g) => g !== f);
  if (map.qrAnchors) map.qrAnchors = map.qrAnchors.filter((q) => q.floor !== f);
}
