import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document ??= { createElement() {} };
const { projectToFloor, STEEP } = await import('../../web/js/ar/floor.js');
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} != ${b}`);

test('sem chão detetado, o anel calcula-se pela altura e pela inclinação do telemóvel', () => {
  const p = projectToFloor({ x: 1, y: 1.35, z: 2, angle: 90, pitch: -45 }, 0); // a apontar para este
  near(p.x, 2.35); near(p.z, 2); near(p.y, 0); assert.equal(p.estimated, true);
  const ahead = projectToFloor({ x: 0, y: 1.35, z: 0, angle: 0, pitch: -60 }, 0); near(ahead.x, 0); near(ahead.z, -1.35 / Math.tan(Math.PI / 3));
});

test('só com o telemóvel bem inclinado: aí um erro de 15 cm na altura desvia o anel 15 cm ou menos', () => {
  assert.equal(STEEP, -45);
  assert.equal(projectToFloor({ x: 0, y: 1.35, z: 0, angle: 0, pitch: -30 }, 0), null);
  for (const pitch of [-45, -60, -80]) {
    const a = projectToFloor({ x: 0, y: 1.35, z: 0, angle: 0, pitch }, 0), b = projectToFloor({ x: 0, y: 1.5, z: 0, angle: 0, pitch }, 0);
    assert.ok(Math.abs(a.z - b.z) <= 0.15 + 1e-9, `${pitch}: ${Math.abs(a.z - b.z)}`);
  }
  assert.equal(projectToFloor({ x: 0, y: 0.3, z: 0, angle: 0, pitch: -60 }, 0), null); // a altura não faz sentido
  assert.equal(projectToFloor({ x: 0, y: NaN, z: 0, angle: 0, pitch: -60 }, 0), null);
});
