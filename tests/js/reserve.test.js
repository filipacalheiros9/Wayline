import test from 'node:test';
import assert from 'node:assert/strict';
import { bridge } from '../../web/js/ar/jump.js';
import { Alignment, angleDiff, rotate } from '../../web/js/core/geometry.js';
import { Reserve } from '../../web/js/navigation/reserve.js';
import { Motion, StepCounter } from '../../web/js/sensors/motion.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} != ${b} (±${e})`);
const q = (deg) => { const r = (-deg * Math.PI) / 360; return [0, Math.sin(r), 0, Math.cos(r)]; }; // a rodar no sentido dos ponteiros
const L = [{ x: 0, z: 0 }, { x: 0, z: -9 }, { x: 6, z: -9 }]; // 9 m para norte, depois 6 m para este

test('conta passos, e não conta o telemóvel parado nem um abanão', () => {
  const c = new StepCounter(); let t = 0;
  const run = (s, f) => { const n = c.count; for (const e = t + s * 1000; t < e; t += 16) c.add(f(t / 1000), t); return c.count - n; };
  assert.equal(run(5, (s) => 9.8 + 0.15 * Math.sin(40 * s)), 0);
  near(run(10, (s) => 9.8 + 2 * Math.sin(2 * Math.PI * 1.8 * s)), 18, 1);
  run(3, () => 9.8);
  assert.equal(run(2, (s) => 9.8 + (s % 2 < 0.1 ? 4 : 0)), 0);
});

test('o AR ensina qual é a leitura de rotação certa e o comprimento do passo', () => {
  for (const [rate, sign] of [[(w) => ({ alpha: 0, beta: -w, gamma: 0 }), 1], [(w) => ({ alpha: 0, beta: w, gamma: 0 }), -1], [(w) => ({ alpha: 0, beta: 0, gamma: -w }), 1]]) {
    const m = new Motion({ addEventListener() {}, removeEventListener() {} }); let deg = 0, z = 0;
    for (let t = 0; t < 20000; t += 16) {
      const w = t < 4000 ? 40 : 0, v = t > 6000 ? 1.26 : 0; deg += w * 0.016; z -= v * 0.016; // 1,8 passos/s de 70 cm
      m.motion({ accelerationIncludingGravity: { x: 0, y: 9.8 + (v ? 2 * Math.sin(2 * Math.PI * 1.8 * t / 1000) : 0), z: 0 }, rotationRate: rate(w) }, t);
      if (t % 32 === 0) m.learn({ x: 0, y: 1.4, z, q: q(deg) }, t);
    }
    assert.equal(m.best.sign, sign); near(m.heading(), deg, 4); near(m.stride, 0.7, 0.04);
  }
});

test('sem giroscópio não há posição de reserva', () => {
  const m = new Motion({ addEventListener() {}, removeEventListener() {} });
  for (let t = 0; t < 5000; t += 16) { m.motion({ accelerationIncludingGravity: { x: 0, y: 9.8, z: 0 }, rotationRate: { alpha: null, beta: null, gamma: null } }, t); m.learn({ x: 0, y: 1.4, z: 0, q: q(t / 50) }, t); }
  assert.equal(m.best, null); assert.equal(m.ready(5000), false);
});

test('sem AR: os passos andam pelo caminho, e o canto só se passa a virar', () => {
  const r = new Reserve(L, { x: 0, z: -4 }, 0, 100, 50);
  for (let n = 101; n <= 110; n++) r.update(n, 50, 0.6); // 6 m, mas o canto está a 5
  near(r.s, 9); assert.equal(r.next, 2);
  for (let n = 111; n <= 115; n++) r.update(n, 140, 0.6);
  near(r.moved.x, 3.1, 0.15); near(r.moved.z, -5, 1e-6); assert.ok(r.sure);
});

test('sem AR: virar antes de os passos chegarem ao canto acerta a posição', () => {
  const r = new Reserve(L, { x: 0, z: -4 }, 0, 0, 0);
  for (let n = 1; n <= 7; n++) r.update(n, 0, 0.5); // 3,5 m: ainda faltava 1,5 m
  r.update(7, 90, 0.5); near(r.s, 9.1, 0.01);
  const b = new Reserve(L, { x: 0, z: -6 }, 180, 0, 0); for (let n = 1; n <= 4; n++) b.update(n, 0, 0.5); near(b.s, 4); // de costas recua
});

test('sem AR: ao fim de muitos metros admite que já não sabe', () => {
  const r = new Reserve([{ x: 0, z: 0 }, { x: 0, z: -60 }], { x: 0, z: 0 }, 0, 0, 0); let at = null;
  for (let n = 1; n < 90; n++) { r.update(n, 0, 0.65); if (!r.sure) at ??= r.walked; }
  assert.ok(at > 15 && at < 30, `${at}`);
});

test('o AR volta com outra referência depois de se andar e virar às cegas: a posição no mapa está certa', () => {
  const old = new Alignment({ x: 1, z: 2 }, { x: 0.5, z: -0.3 }, 25), fresh = new Alignment({ x: -3, z: 1 }, { x: 7, z: 4 }, 190); // os dois, verdadeiros
  const from = { x: 0, z: -7 }, to = { x: 3, z: -9 }, pose = (a, m, h) => ({ ...a.toXR(m), y: 1.4, q: q(h + a.delta) });
  const r = new Reserve(L, from, 0, 0, 0); for (let n = 1; n <= 4; n++) r.update(n, 0, 0.5); for (let n = 5; n <= 10; n++) r.update(n, 90, 0.5);
  const before = pose(old, from, 0), after = pose(fresh, to, 90), got = bridge(before, after, r.motion(old.delta)).align(old);
  near(got.toMap(after).x, 3, 0.2); near(got.toMap(after).z, -9, 0.2); near(angleDiff(got.delta, fresh.delta), 0, 1e-6);
  // e distingue: na mesma referência bate certo, na outra não
  const ar = (p) => { const m = old.toMap(p); return { moved: { x: m.x - from.x, z: m.z - from.z }, turn: 90 }; };
  assert.ok(r.agrees(ar(pose(old, to, 90)))); assert.ok(!r.agrees(ar(after)));
  near(rotate({ x: 0, z: -1 }, 90).x, 1);
});
