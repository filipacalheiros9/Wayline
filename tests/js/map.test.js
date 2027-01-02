import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, astar, pathLength } from '../../web/js/map/graph.js';
import { canLink, onFloor, splitLegs } from '../../web/js/map/floors.js';
import { addTrailToMap } from '../../web/js/map/trail.js';
import { nearestLeg, remainingLength } from '../../web/js/navigation/route.js';
import { random } from './random.js';

const place = (id, x, z) => ({ id, name: id, x, z, destination: true });
const square = () => ({ nodes: [place('a', 0, 0), place('b', 3, 0), place('c', 3, 4), place('d', 0, 4)], edges: [['a', 'b'], ['b', 'c'], ['c', 'd']] });

test('rota mais curta e comprimento', () => {
  const m = square();
  assert.deepEqual(astar(m, 'a', 'd'), ['a', 'b', 'c', 'd']);
  assert.equal(pathLength(m, ['a', 'b', 'c', 'd']), 10);
  assert.equal(astar({ ...m, edges: [] }, 'a', 'd'), null);
});

test('locais com o mesmo nome recebem ids diferentes', () => {
  const m = { nodes: [], edges: [] };
  assert.deepEqual([addPlace(m, 'Casa de banho').id, addPlace(m, 'Casa de Banho').id, addPlace(m, 'Átrio').id], ['casa-de-banho', 'casa-de-banho-2', 'atrio']);
});

test('progresso na rota e rota a partir de onde o utilizador está', () => {
  const m = square(), N = Object.fromEntries(m.nodes.map((n) => [n.id, n])), route = ['a', 'b', 'c', 'd'];
  assert.equal(nearestLeg(N, route, { x: 3.2, z: 2 }).next, 2);
  assert.ok(Math.abs(nearestLeg(N, route, { x: 3.2, z: 2 }).d - 0.2) < 1e-9);
  assert.equal(remainingLength(m.nodes, 1, { x: 1, z: 0 }), 2 + 4 + 3);
});

test('caminho gravado: cria a curva e o cruzamento, e voltar pelo mesmo caminho não duplica', () => {
  const rnd = random(5), jit = () => (rnd() - 0.5) * 0.08;
  const walk = (...pts) => pts.slice(1).flatMap((b, i) => {
    const a = pts[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25);
    return Array.from({ length: n + 1 }, (_, k) => ({ x: a[0] + ((b[0] - a[0]) * k) / n + jit(), z: a[1] + ((b[1] - a[1]) * k) / n + jit() }));
  });
  const m = { nodes: [place('sala', 0, 0), place('cozinha', 4, -5)], edges: [] };
  assert.equal(addTrailToMap(m, walk([0, 0], [4, 0], [4, -5]), { startId: 'sala', endId: 'cozinha' }).added, 1);
  m.nodes.push(place('quarto', 6, -2.5));
  assert.equal(addTrailToMap(m, walk([2, -2.5], [6, -2.5]), { endId: 'quarto' }).added, 2);
  assert.deepEqual(addTrailToMap(m, walk([4, -5], [4, 0], [0, 0]), { startId: 'cozinha', endId: 'sala' }), { added: 0, edges: 0, last: 'sala' });
  assert.equal(astar(m, 'sala', 'quarto').length, 4); // sala -> curva -> cruzamento -> quarto
});

test('o caminho gravado toma o lugar da linha reta, mas não de outro caminho gravado', () => {
  const pts = (...c) => c.slice(1).flatMap((b, i) => Array.from({ length: 13 }, (_, k) => ({ x: c[i][0] + ((b[0] - c[i][0]) * k) / 12, z: c[i][1] + ((b[1] - c[i][1]) * k) / 12 })));
  const m = { nodes: [place('a', 0, 0), place('b', 4, 4)], edges: [['a', 'b']] };
  addTrailToMap(m, pts([0, 0], [4, 0], [4, 4]), { startId: 'a', endId: 'b' });
  assert.deepEqual(m.edges, [['a', 'p1', 'walk'], ['p1', 'b', 'walk']]); // deixou de atravessar a parede
  const s = { nodes: [place('a', 0, 0), place('b', 4, 4)], edges: [['a', 'b']] };
  addTrailToMap(s, pts([0, 0], [4, 4]), { startId: 'a', endId: 'b' }); // andou-se mesmo a direito
  addTrailToMap(s, pts([0, 0], [4, 0], [4, 4]), { startId: 'a', endId: 'b' }); // e depois por outro lado
  const x = { nodes: [place('a', 0, 0), place('b', 4, 4), place('c', 4, 0), place('d', 0, 4)], edges: [['c', 'd'], ['a', 'b']] };
  addTrailToMap(x, pts([0, 0], [4, 4]), { startId: 'a', endId: 'b' }); // uma linha reta que se cruza é só um palpite: não se corta
  assert.deepEqual(x.edges, [['c', 'd'], ['a', 'b', 'walk']]);
  assert.ok(s.edges.some((e) => e.join() === 'a,b,walk')); assert.equal(s.edges.length, 3);
});

// Dois pisos com escadas (perto) e elevador (longe). Sala por baixo do gabinete.
const building = () => {
  const at = (id, x, z, floor, link = null) => ({ ...place(id, x, z), floor, link });
  return {
    nodes: [at('sala', 0, 0, 0), at('esc0', 5, 0, 0, 'stairs'), at('elev0', 20, 0, 0, 'lift'), at('gab', 0, 0, 1), at('esc1', 5, 0, 1, 'stairs'), at('elev1', 20, 0, 1, 'lift')],
    edges: [['sala', 'esc0'], ['esc0', 'elev0'], ['gab', 'esc1'], ['esc1', 'elev1'], ['esc0', 'esc1'], ['elev0', 'elev1']],
  };
};

test('pisos: a rota usa as escadas, ou o elevador se for preciso evitá-las', () => {
  const m = building(), N = Object.fromEntries(m.nodes.map((n) => [n.id, n]));
  const route = astar(m, 'sala', 'gab');
  assert.deepEqual(route, ['sala', 'esc0', 'esc1', 'gab']);
  assert.deepEqual(splitLegs(N, route), [{ floor: 0, ids: ['sala', 'esc0'] }, { floor: 1, ids: ['esc1', 'gab'] }]);
  assert.deepEqual(astar(m, 'sala', 'gab', { avoidStairs: true }), ['sala', 'esc0', 'elev0', 'elev1', 'esc1', 'gab']);
});

test('pisos: só escadas com escadas e elevador com elevador', () => {
  const N = Object.fromEntries(building().nodes.map((n) => [n.id, n]));
  assert.equal(canLink(N.sala, N.gab), false); assert.equal(canLink(N.esc0, N.elev1), false);
  assert.equal(canLink(N.esc0, N.esc1), true); assert.equal(canLink(N.sala, N.elev0), true);
});

test('pisos: um caminho gravado no piso 1 não se junta nem cruza com o piso 0', () => {
  const m = { nodes: [place('a', 0, 0), place('b', 4, 0)].map((n) => ({ ...n, floor: 0 })), edges: [['a', 'b', 'walk']] };
  const line = (x1, z1, x2, z2) => Array.from({ length: 17 }, (_, i) => ({ x: x1 + ((x2 - x1) * i) / 16, z: z1 + ((z2 - z1) * i) / 16 }));
  addTrailToMap(m, line(2, -2, 2, 2), { floor: 1 });
  assert.deepEqual(m.edges[0], ['a', 'b', 'walk']); assert.equal(m.edges.length, 2);
  assert.deepEqual(onFloor(m, 1).nodes.map((n) => n.floor), [1, 1]);
  addTrailToMap(m, line(3, -2, 3, 2), { floor: 0 }); // no mesmo piso, sim: cria um cruzamento
  assert.equal(onFloor(m, 0).nodes.length, 5); assert.equal(onFloor(m, 1).nodes.length, 2);
});
