import assert from 'node:assert/strict';
import { test } from 'node:test';
import { absorb, addBend, addFloor, connect, drawByHand, move, removeFloor, removePath, removePlace, setFloor, setKind } from '../../web/js/map/edit.js';
import { chains, coverage, viewOf } from '../../web/js/map/view.js';

const P = (id, x, z, o = {}) => ({ id, name: id, x, z, floor: 0, link: null, destination: true, waypoint: false, ...o });
const W = (id, x, z) => P(id, x, z, { waypoint: true, destination: false });
// sala -- p1 -- p2 (cruzamento) -- cozinha ; p2 -- p3 -- bar ; bar -- sala em linha reta
const home = () => ({
  nodes: [P('sala', 0, 0), W('p1', 0, -4), W('p2', 3, -4), P('cozinha', 6, -4), W('p3', 3, -7), P('bar', 5, -7)], floors: [0],
  edges: [['sala', 'p1', 'walk'], ['p1', 'p2', 'walk'], ['p2', 'cozinha', 'walk'], ['p2', 'p3', 'walk'], ['p3', 'bar', 'walk'], ['bar', 'sala']],
});
const walk = (ids, map, step = 0.3) => { // fotos de quem anda por ali, a olhar em frente
  const N = Object.fromEntries(map.nodes.map((n) => [n.id, n])), cams = [];
  for (let i = 1; i < ids.length; i++) {
    const a = N[ids[i - 1]], b = N[ids[i]], L = Math.hypot(b.x - a.x, b.z - a.z), h = (Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI;
    for (let d = 0; d < L; d += step) cams.push([a.x + ((b.x - a.x) * d) / L, a.z + ((b.z - a.z) * d) / L, h]);
  }
  return { floor: 0, cams };
};
const find = (v, a, b) => v.edges.find((e) => [e.a, e.b].sort().join() === [a, b].sort().join());

test('caminhos: de local a local ou cruzamento, com os pontos de passagem lá dentro', () => {
  const list = chains(home()).map((c) => (c[0] < c.at(-1) ? c : [...c].reverse()).join('-')).sort();
  assert.deepEqual(list, ['bar-p3-p2', 'bar-sala', 'cozinha-p2', 'p2-p1-sala']);
  const ring = { nodes: [W('a', 0, 0), W('b', 1, 0), W('c', 1, 1)], edges: [['a', 'b'], ['b', 'c'], ['c', 'a']] };
  assert.equal(chains(ring).length, 1);
});

test('estado dos caminhos: linha reta, só num sentido, dois sentidos', () => {
  const map = home(), go = walk(['sala', 'p1', 'p2', 'cozinha'], map), back = walk(['p2', 'p1', 'sala'], map);
  const v = viewOf(map, { sala: 9000, cozinha: 800 }, [go, back]);
  assert.equal(find(v, 'bar', 'sala').rec, false);
  assert.equal(find(v, 'sala', 'p2').one, false);
  const one = find(v, 'p2', 'cozinha');
  assert.deepEqual([one.one, one.from, one.to], [true, 'cozinha', 'p2']); // falta gravar da cozinha para cá
  assert.equal(find(v, 'p2', 'bar').none, true);
  assert.deepEqual(v.nodes.map((n) => [n.id, n.scan]), [['sala', 'ok'], ['p2', null], ['cozinha', 'weak'], ['bar', null]]);
  assert.equal(v.nodes.find((n) => n.id === 'p2').tag, 'cruzamento');
  assert.equal(coverage([{ x: 0, z: 0 }, { x: 0, z: -4 }], go.cams) > 0.9, true);
  assert.equal(coverage([{ x: 0, z: -4 }, { x: 0, z: 0 }], go.cams), 0);
});

test('apagar um local no meio de um caminho não corta o caminho', () => {
  const map = { nodes: [P('a', 0, 0), P('b', 2, 0), P('c', 4, 0)], edges: [['a', 'b', 'walk'], ['b', 'c', 'walk']], floors: [0] };
  removePlace(map, 'b');
  assert.deepEqual(chains(map), [['a', 'p1', 'c']]);
  removePlace(map, 'c');
  assert.deepEqual(map.nodes.map((n) => n.id), ['a']); // a ponta que sobrava sai também
});

test('curvas: criar, mover e apagar o caminho', () => {
  const map = { nodes: [P('a', 0, 0), P('b', 4, 0)], edges: [], floors: [0] };
  assert.equal(connect(map, 'a', 'b'), true); assert.equal(connect(map, 'b', 'a'), false);
  drawByHand(map, ['a', 'b']);
  const id = addBend(map, 'a', 'b', { x: 2, z: 1 });
  move(map, id, { x: 2, z: 2 });
  const [e] = viewOf(map, {}, []).edges;
  assert.deepEqual([e.pts, e.hand, e.rec], [[[0, 0], [2, 2], [4, 0]], true, true]);
  removePath(map, e.ids);
  assert.deepEqual([map.edges, map.nodes.length], [[], 2]);
});

test('mudar de sítio um local varrido pede novo varrimento; pisos e tipos', () => {
  const map = home(); addFloor(map, 1);
  move(map, 'sala', { x: 1, z: 1 }, true);
  assert.equal(viewOf(map, { sala: 9000 }, []).nodes[0].scan, 'weak');
  assert.equal(setFloor(map, 'bar', 1), 2); // as ligações ao piso 0 já não são possíveis
  setKind(map, 'cozinha', 'stairs');
  assert.deepEqual(viewOf(map, {}, []).floors, [1, 0]);
  removeFloor(map, 1);
  assert.deepEqual([map.floors, map.nodes.some((n) => n.id === 'bar')], [[0], false]);
});

test('um local marcado em cima de um ponto de passagem toma o lugar dele', () => {
  const map = home(); map.nodes.push(P('escadas', 0.1, -4.1)); map.edges.push(['sala', 'escadas', 'walk']);
  absorb(map, 'escadas');
  assert.equal(map.nodes.some((n) => n.id === 'p1'), false);
  assert.deepEqual(chains(map).map((c) => (c[0] < c.at(-1) ? c : [...c].reverse()).join('-')).sort(), ['bar-p3-p2', 'bar-sala', 'cozinha-p2', 'escadas-p2', 'escadas-sala']);
});
