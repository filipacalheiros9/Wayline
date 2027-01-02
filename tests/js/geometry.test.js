import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorldTransform } from '../../web/js/ar/world.js';
import { Alignment, angleDiff, angleOf, circularMean, dist, fitAlignment, rotate } from '../../web/js/core/geometry.js';
import { SessionAlignment } from '../../web/js/localization/session.js';
import { cameraHeading } from '../../web/js/sensors/compass.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} devia ser ${b} (±${tol})`);
const object3D = () => ({ position: { set() {} }, rotation: {} });

test('bússola: telemóvel na vertical virado para cada ponto cardeal', () => {
  for (const [alpha, heading] of [[0, 0], [270, 90], [180, 180], [90, 270]]) near(cameraHeading(alpha, 90, 0), heading);
});

test('ângulos: média e diferença passam bem pelo norte', () => {
  near(circularMean([350, 10]) % 360, 0);
  near(angleDiff(10, 350), 20); near(angleDiff(350, 10), -20);
});

test('alinhamento: mapa -> AR -> mapa dá o mesmo ponto', () => {
  const a = new Alignment({ x: 2, z: 3 }, { x: 10, z: 10 }, 90), p = { x: 2, z: 2 }, q = a.toXR(p);
  near(angleOf(q.x - 10, q.z - 10), 270); near(dist(a.toMap(q), p), 0);
});

test('locais a menos de 3 m não rodam o mapa; afastados corrigem a bússola', () => {
  const truth = new Alignment({ x: 0, z: 0 }, { x: 0, z: 0 }, 40);
  const pair = (p, ez = 0) => { const q = truth.toXR(p); return { map: p, xr: { x: q.x, z: q.z + ez } }; };
  const close = fitAlignment([pair({ x: 1.96, z: 0.16 }), pair({ x: 0.03, z: 0.13 }, 0.3)], 40);
  assert.equal(close.rotated, false); near(-close.align.delta, 40);
  const far = fitAlignment([pair({ x: 0, z: 0 }, 0.05), pair({ x: 6, z: 0 })], 15);
  assert.equal(far.rotated, true); near(-far.align.delta, 40, 1);
});

test('sessão de mapeamento: "Estou aqui" acerta a posição, um varrimento acerta tudo', () => {
  const truth = new Alignment({ x: 1, z: 1 }, { x: 4, z: -2 }, 70), s = new SessionAlignment(false);
  s.calibrate({ x: 0, z: 0 }, truth.toXR({ x: 0.5, z: 0 }), 50);
  assert.equal(s.oriented, false);
  s.confirm({ id: 'a', x: 0, z: 0 }, truth.toXR({ x: 0, z: 0 }));
  near(dist(s.align.toXR({ x: 0, z: 0 }), truth.toXR({ x: 0, z: 0 })), 0); assert.equal(s.oriented, false);
  const turned = s.confirm({ id: 'b', x: 5, z: 0 }, truth.toXR({ x: 5, z: 0 }));
  near(turned, 20); assert.equal(s.oriented, true);
  s.useScan({ kind: 'full', align: truth, score: 0.9 });
  assert.equal(s.align, truth); assert.equal(s.pairs.length, 0);
});

test('correção da cena: desliza até ao alinhamento certo, e juntar a correção não mexe em nada', () => {
  for (const [from, to] of [[40, 52], [350, 15], [10, 170]]) {
    const align = new Alignment({ x: 1, z: 2 }, { x: 0, z: 0 }, from), target = new Alignment({ x: 0.4, z: 2.5 }, { x: 0.3, z: 0.2 }, to);
    const w = new WorldTransform(object3D()), p = { x: 5, z: -4 };
    const shown = () => { const q = rotate(align.toXR(p), w.psi); return { x: q.x + w.off.x, z: q.z + w.off.z }; };
    for (let i = 0; i < 180; i++) w.glide(align, target, { x: i * 0.03, z: -i * 0.02 }, 1 / 30);
    near(dist(shown(), target.toXR(p)), 0, 0.005);
    near(dist(w.toScene(shown()), align.toXR(p)), 0);
    const before = shown(), folded = w.fold(align);
    near(dist(folded.toXR(p), before), 0); assert.equal(w.psi, 0);
  }
});

test('correção fraca: a linha só vai uma parte do caminho, sem perder o que já estava corrigido', async () => {
  const { WorldTransform } = await import('../../web/js/ar/world.js'), { Alignment: Al, blendAlign: blend } = await import('../../web/js/core/geometry.js');
  const w = new WorldTransform({ position: { set() {} }, rotation: {} }), align = new Al({ x: 1, z: 2 }, { x: 0.5, z: -0.3 }, 25), u = { x: 2, z: -3 };
  w.rotateAround(8, { x: 1, z: 1 }); w.shift({ x: 0.2, z: -0.1 });
  const now = w.combined(align), before = w.off, here = align.toMap(w.toScene(u));
  assert.deepEqual(w.off, before); // só lê
  assert.ok(Math.hypot(now.toMap(u).x - here.x, now.toMap(u).z - here.z) < 1e-9);
  const fix = new Al({ x: here.x + 0.2, z: here.z }, u, -now.delta + 4), part = blend(now, fix, 0.35, u).toMap(u);
  assert.ok(Math.abs(part.x - here.x - 0.07) < 1e-9 && Math.abs(part.z - here.z) < 1e-9);
});
