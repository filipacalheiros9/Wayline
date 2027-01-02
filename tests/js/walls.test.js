import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeWall, wallsNear } from '../../web/js/ar/walls.js';
import { Alignment } from '../../web/js/core/geometry.js';

test('as paredes acompanham o mapa quando o AR está rodado', () => {
  const align = new Alignment({ x: 0, z: 0 }, { x: 5, z: 2 }, 70), b = [1, -3, 2, 0.1, 2.3], p = placeWall(b, align);
  // um canto da caixa, calculado pela rotação, tem de cair onde o mapa o põe
  const a = (p.turn * Math.PI) / 180, corner = { x: p.x - Math.cos(a) * 1 + Math.sin(a) * 0.05, z: p.z - Math.sin(a) * 1 - Math.cos(a) * 0.05 }, want = align.toXR({ x: 1, z: -3 });
  assert.ok(Math.hypot(corner.x - want.x, corner.z - want.z) < 1e-6);
});

test('só contam as paredes perto do percurso, e sem paredes não falha', () => {
  const pts = [{ x: 0, z: 0 }, { x: 0, z: -5 }];
  assert.equal(wallsNear([[1, -2, 0.1, 1, 2.3], [30, 0, 1, 1, 2.3]], pts).length, 1);
  assert.deepEqual(wallsNear(undefined, pts), []);
});
