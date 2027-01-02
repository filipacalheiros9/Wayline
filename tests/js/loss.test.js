import test from 'node:test';
import assert from 'node:assert/strict';
import { LossCheck } from '../../web/js/ar/loss.js';
import { JumpWatch, bridge } from '../../web/js/ar/jump.js';
import { Alignment } from '../../web/js/core/geometry.js';
import { Motion } from '../../web/js/sensors/motion.js';

const q = (deg) => { const r = (-deg * Math.PI) / 360; return [0, Math.sin(r), 0, Math.cos(r)]; };
// Roda 120°, anda para norte, e às cegas anda mais "blind" segundos (a virar "turn" graus). shift: o AR volta noutra referência
function trip({ blind = 5, turn = 0, speed = 1.2, sensors = true, shift = null }) {
  const m = new Motion({ addEventListener() {}, removeEventListener() {} }), c = new LossCheck(m), w = new JumpWatch(), old = new Alignment({ x: 0, z: 0 }, { x: 0, z: 0 }, 0);
  let deg = -120, x = 0, z = 0, out = null, seen = null, last = null;
  for (let t = 0; t <= 9000 + blind * 1000 + 100; t += 20) {
    const lost = t > 9000 && t < 9000 + blind * 1000, d = t < 4000 ? 30 : lost && t < 10000 ? turn : 0, v = t > 5000 ? speed : 0;
    deg += d * 0.02; x += Math.sin(deg * Math.PI / 180) * v * 0.02; z -= Math.cos(deg * Math.PI / 180) * v * 0.02;
    if (sensors) m.motion({ accelerationIncludingGravity: { x: 0, y: 9.8 + (v ? 2 * Math.sin(2 * Math.PI * t / 1000 * v / 0.65) : 0), z: 0 }, rotationRate: { alpha: 0, beta: -d, gamma: 0 } }, t);
    const a = shift && t > 9000 ? shift : old, p = a.toXR({ x, z }), pose = { ...p, y: 1.4, q: q(deg + a.delta), angle: deg + a.delta, pitch: 0 };
    const r = c.update(pose, !lost, t, w.update(pose, !lost, t)); if (r && !out) { out = r; seen = { x, z }; last = pose; }
  }
  return { out, seen, last, old };
}
const other = new Alignment({ x: 0, z: 0 }, { x: 3, z: -2 }, 140);

test('a mapear às cegas: se o AR volta ao mesmo sítio, continua; com outra referência, dá por isso', () => {
  for (const o of [{}, { turn: 90 }, { speed: 0 }, { blind: 1 }, { blind: 10 }]) assert.equal(trip(o).out.same, true, JSON.stringify(o));
  for (const o of [{}, { turn: 90 }, { speed: 0 }, { blind: 1 }]) {
    const { out, seen, last, old } = trip({ ...o, shift: other }); assert.equal(out.same, false); assert.equal(out.jump.kind, 'reset');
    const m = bridge(out.jump.before, out.jump.after, out.moved).align(old).toMap(last); // e já fica perto do sítio certo
    assert.ok(Math.hypot(m.x - seen.x, m.z - seen.z) < 1, `${JSON.stringify(o)} ${Math.hypot(m.x - seen.x, m.z - seen.z)}`);
  }
});

test('um desvio pequeno em que só a posição muda 2 m também conta', () => {
  assert.equal(trip({ speed: 0, shift: new Alignment({ x: 0, z: 0 }, { x: 2, z: 0 }, 0) }).out.same, false);
});

test('sem sensores só aceita a volta de quem ficou no sítio', () => {
  assert.equal(trip({ sensors: false, speed: 0 }).out.same, true);
  assert.equal(trip({ sensors: false }).out.same, false); // andou 6 m às cegas: não há como confirmar
  assert.equal(trip({ sensors: false, speed: 0, shift: other }).out.same, false);
});

test('o AR volta à mesma pose: é a mesma referência, mesmo que os sensores digam que se rodou', () => {
  // M21, 18/12: câmara tapada 5 s, AR 0,0 m e 1°, sensores -29° com 25% de erro. Antes parava a gravação e recomeçava o mapa
  const m = new Motion({ addEventListener() {}, removeEventListener() {} }), c = new LossCheck(m), pose = { x: 1, y: 1.4, z: 2, q: q(40), angle: 40, pitch: -10 };
  for (let t = 0; t < 3000; t += 20) c.update(pose, true, t);
  for (let t = 3000; t < 8000; t += 20) { m.yaw = m.yaw.map((y) => y - 0.12); c.update(pose, false, t); } // os sensores derivam 30°
  m.errors = [10, 50, 50, 90, 90, 90]; m.turned = 100; m.t = 8000; // e já estavam "confirmados", com 10% de erro
  const r = c.update({ ...pose, q: q(41), angle: 41 }, true, 8000);
  assert.equal(r.same, true);
});

test('carry passa a pose de uma foto para a referência nova como point passa um ponto', async () => {
  const { bridge } = await import('../../web/js/ar/jump.js');
  const before = { x: 1, y: 1.4, z: 2, q: q(10) }, after = { x: -3, y: 1.6, z: 0.5, q: q(50) }, j = bridge(before, after);
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 1.3, 3, 1]; // foto em (2, 1.3, 3), sem rodar
  const r = j.carry(m), p = j.point({ x: 2, z: 3 });
  assert.ok(Math.abs(r[12] - p.x) < 1e-9 && Math.abs(r[14] - p.z) < 1e-9 && Math.abs(r[13] - 1.5) < 1e-9);
  const ax = j.point({ x: 3, z: 3 }); // o eixo x da câmara roda como a referência
  assert.ok(Math.abs(r[0] - (ax.x - p.x)) < 1e-9 && Math.abs(r[2] - (ax.z - p.z)) < 1e-9);
});

test('mend: o AR de agora passa a dar o mesmo que o servidor deu às fotos corrigidas', async () => {
  const { SessionAlignment } = await import('../../web/js/localization/session.js');
  const { Alignment, rotate } = await import('../../web/js/core/geometry.js');
  const s = new SessionAlignment(false); s.align = new Alignment({ x: 4, z: -1 }, { x: 0.5, z: 0.2 }, 30);
  const pivot = { x: 3, z: 0 }, turn = 12, q0 = { x: 2, z: -1.5 }, before = s.align.toMap(q0);
  s.mend({ turn, pivot });
  // o servidor: rot_y(turn) à volta do pivot, ou seja rotate(·, -turn)
  const v = rotate({ x: before.x - pivot.x, z: before.z - pivot.z }, -turn), want = { x: pivot.x + v.x, z: pivot.z + v.z }, got = s.align.toMap(q0);
  assert.ok(Math.hypot(got.x - want.x, got.z - want.z) < 1e-9, JSON.stringify({ got, want }));
});

test('carry: uma foto tirada na direção do telemóvel fica na direção nova do AR (o anel da volta roda igual)', async () => {
  const { bridge } = await import('../../web/js/ar/jump.js');
  const { angleOf } = await import('../../web/js/core/geometry.js');
  const look = (m) => angleOf(-m[8], -m[10]);
  const rotY = (deg) => { const r = (-deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 1.4, 0, 1]; };
  for (const [a, b] of [[10, 50], [30, -149], [200, 21]]) { // o telemóvel parado; o AR passa de dizer a para dizer b
    const j = bridge({ x: 0, y: 1.4, z: 0, q: q(a) }, { x: 0.9, y: 2.7, z: 0, q: q(b) });
    assert.ok(Math.abs(look(rotY(a)) - ((a % 360) + 360) % 360) < 1e-6);
    const d = ((look(j.carry(rotY(a))) - b) % 360 + 540) % 360 - 180;
    assert.ok(Math.abs(d) < 1e-6, `${a} -> ${b}: ${look(j.carry(rotY(a)))}`);
  }
});
