import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roundCorners, routeFromHere, stepsAhead, wayAhead } from '../../web/js/navigation/steps.js';

const P = (id, x, z, o = {}) => ({ id, name: id, x, z, floor: 0, link: null, destination: true, waypoint: false, ...o });
// entrada (0,0) -- canto (0,-9) -- sala (6,-9); escadas a meio do 2.º corredor, com o bar no piso 1
const map = () => ({
  nodes: [P('entrada', 0, 0), P('canto', 0, -9, { waypoint: true }), P('escadas', 3, -9, { link: 'stairs' }), P('sala', 6, -9), P('escadas1', 3, -9, { floor: 1, link: 'stairs' }), P('bar', 3, -4, { floor: 1 })],
  edges: [['entrada', 'canto', 'walk'], ['canto', 'escadas', 'walk'], ['escadas', 'sala', 'walk'], ['escadas', 'escadas1'], ['escadas1', 'bar', 'walk']],
});
const r1 = (v) => Math.round(v * 10) / 10;

test('a rota começa a meio do corredor, no sítio onde se está', () => {
  const r = routeFromHere(map(), { x: 0.4, z: -4 }, 0, 'sala');
  assert.deepEqual([r1(r.start.x), r1(r.start.z), r.ids], [0, -4, ['canto', 'escadas', 'sala']]); // não volta atrás à entrada
  assert.deepEqual(routeFromHere(map(), { x: 0.4, z: -4 }, 0, 'entrada').ids, ['entrada']);
  assert.deepEqual(routeFromHere(map(), { x: 0, z: -4 }, 0, 'bar').ids, ['canto', 'escadas', 'escadas1', 'bar']);
  assert.equal(routeFromHere({ ...map(), edges: [] }, { x: 0, z: 0 }, 0, 'sala'), null);
});

test('viragens: lado certo, metros certos, e o fim', () => {
  const go = [{ x: 0, z: 0 }, { x: 0, z: -9 }, { x: 6, z: -9 }];
  assert.deepEqual(stepsAhead(go, 1, { x: 0, z: -4 }).map((s) => [s.kind, r1(s.metres)]), [['right', 5], ['end', 11]]);
  assert.deepEqual(stepsAhead([...go].reverse(), 1, { x: 6, z: -9 }).map((s) => s.kind), ['left', 'end']);
  assert.deepEqual(stepsAhead(go, 2, { x: 2, z: -9 }).map((s) => [s.kind, r1(s.metres)]), [['end', 4]]);
});

test('um canto com dois pontos juntos é uma só viragem; uma curva leve não é nenhuma', () => {
  const cut = [{ x: 0, z: 0 }, { x: 0, z: -8.6 }, { x: 0.4, z: -9 }, { x: 6, z: -9 }];
  assert.deepEqual(stepsAhead(cut, 1, { x: 0, z: 0 }).map((s) => s.kind), ['right', 'end']);
  assert.deepEqual(stepsAhead([{ x: 0, z: 0 }, { x: 0, z: -5 }, { x: 1.5, z: -10 }], 1, { x: 0, z: 0 }).map((s) => s.kind), ['end']);
});

test('para onde olhar, e cantos redondos', () => {
  const go = [{ x: 0, z: 0 }, { x: 0, z: -9 }, { x: 6, z: -9 }];
  assert.equal(r1(wayAhead(go, 1, { x: 0, z: -4 })), 0);
  assert.ok(wayAhead(go, 1, { x: 0, z: -8.9 }) > 60); // quase no canto, já aponta para o corredor seguinte
  const soft = roundCorners(go, 0.7);
  assert.deepEqual([soft[0], soft.at(-1)], [go[0], go[2]]);
  assert.ok(soft.every((p) => Math.hypot(p.x, p.z + 9) > 0.2)); // o bico desapareceu
});
