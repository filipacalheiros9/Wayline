import test from 'node:test';
import assert from 'node:assert/strict';
import { QrLook, alignFromQr, qrAlignment, qrInMap, sideText, standing } from '../../web/js/qr/look.js';
import { Alignment, dist } from '../../web/js/core/geometry.js';
import { SessionAlignment } from '../../web/js/localization/session.js';
import { QrMarker } from '../../web/js/qr/marker.js';
import { QrTrail, trailLength } from '../../web/js/qr/trail.js';
import { findQr, QrAgreement, qrAnchors, registerQr, removeQr } from '../../web/js/qr/anchors.js';
import { viewOf } from '../../web/js/map/view.js';

const look = (x) => ({ uv: [], m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1.4, 0, 1] });

test('só junta fotos tiradas de sítios diferentes, e poucas', () => {
  const l = new QrLook();
  l.add('A', look(0)); l.add('A', look(0.01)); l.add('A', look(0.1));
  assert.equal(l.list.length, 2);
  for (let i = 2; i < 30; i++) l.add('A', look(i / 10));
  assert.equal(l.list.length, 11);
  assert.equal(l.list.at(-1).m[12], 2.9);
});
test('outro QR recomeça do zero', () => {
  const l = new QrLook(); l.add('A', look(0)); l.add('B', look(1));
  assert.deepEqual(l.list.map((x) => x.name), ['B']);
});
test('registo automático exige leituras compatíveis e descarta a confirmação após reset', () => {
  const c = new QrAgreement(), seen = { name: 'QR-01', pos: { x: 1, z: 2 }, facing: 20, ready: true };
  assert.equal(c.accept(seen, 0), false);
  assert.equal(c.accept({ ...seen, pos: { x: 3, z: 2 } }, 500), false);
  assert.equal(c.accept(seen, 1000), false);
  assert.equal(c.accept(seen, 1500), true);
  c.reset(); assert.equal(c.accept(seen, 2000), false);
  assert.equal(c.accept(seen, 8000), false);
});
test('QR independentes e antigos coexistem, sem duplicar referências nem destinos', () => {
  const old = { id: 'a', name: 'Sala', x: 0, z: 0, floor: 0, qr: { name: 'QR-01', x: 1, z: 2, facing: 0 } };
  const map = { nodes: [old], edges: [], floors: [0] };
  const align = new Alignment({ x: 0, z: 0 }, { x: 0, z: 0 }, 0);
  const seen = { name: 'QR-02', pos: { x: 4, z: 2 }, facing: 0, ready: true };
  assert.ok(registerQr(map, seen, align, 0));
  assert.equal(registerQr(map, seen, align, 0), null);
  assert.equal(registerQr(map, { ...seen, name: 'QR-01' }, align, 0), null);
  assert.equal(findQr(map, 'QR-02').floor, 0);
  const view = viewOf(map, {}, []); assert.equal(view.nodes.length, 1); assert.equal(view.edges.length, 0); assert.equal(view.qrAnchors.length, 2);
  removeQr(map, 'QR-02'); assert.equal(qrAnchors(map).length, 1); assert.equal(map.nodes[0].qr.name, 'QR-01');
});
test('de que lado se está', () => {
  assert.equal(sideText(12.4), '12° dir.'); assert.equal(sideText(-3.6), '4° esq.'); assert.equal(sideText(-0.3), '0°');
});
test('onde se está em relação ao QR, pela pose do AR', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
  const a = standing({ pos: { x: 0, y: 1.5, z: -1 }, facing: 0 }, { x: 0.5, y: 1.5, z: 0 }); // parede virada para +z
  near(a.front, 1); near(a.side, 0.5); near(a.distance, Math.hypot(1, 0.5));
  const b = standing({ pos: { x: 2, y: 1.5, z: 3 }, facing: 90 }, { x: 3, y: 1.5, z: 2.5 }); // virada para +x: a direita é -z
  near(b.front, 1); near(b.side, 0.5);
});

test('a moldura fixa mantém a pose quando o tracking volta', () => {
  const document = {
    createElement() {
      return {
        ownerDocument: document, children: [], attrs: {},
        appendChild(el) { this.children.push(el); },
        setAttribute(name, value) { this.attrs[name] = value; },
      };
    },
  };
  const root = document.createElement();
  const marker = new QrMarker(root);
  const pos = { x: 2, y: 1.5, z: -3 };
  const pose = { name: 'TESTE', pos, facing: 70, roll: 1.5, size: 0.1 };
  marker.setTracking(true);
  marker.place(pose);
  const [frame] = root.children;
  assert.equal(frame.children.length, 8);
  assert.deepEqual(root.attrs.rotation, { x: 0, y: 70, z: 0 });
  assert.deepEqual(frame.attrs.rotation, { x: 0, y: 0, z: 1.5 });
  assert.deepEqual(frame.attrs.scale, { x: 0.1, y: 0.1, z: 0.1 });
  assert.equal(root.attrs.visible, true);

  marker.fixed = true;
  marker.place({ ...pose, pos: { ...pos, x: 3 } });
  marker.setTracking(false);
  assert.equal(root.attrs.visible, false);
  marker.setTracking(true);
  assert.equal(root.attrs.visible, true);
  assert.deepEqual(root.attrs.position, pos);

  marker.clear();
  marker.setTracking(true);
  assert.equal(root.attrs.visible, false);
  assert.equal(marker.fixed, false);
});

test('grava a ida e a volta em torno do QR, incluindo a curva', () => {
  const qr = { name: 'TESTE', pos: { x: 8, y: 1.4, z: -6 }, facing: 90 };
  const start = { x: 8.5, z: -6 }, corner = { x: 10, z: -6 }, end = { x: 10, z: -8 };
  const trail = new QrTrail(qr, start);
  assert.equal(trail.canTurn(start), false);
  trail.sample(corner);
  trail.sample(end);
  assert.equal(trail.canTurn(end), true);
  trail.turn();
  assert.equal(trail.canCheck(end), false);
  trail.sample(corner);
  trail.sample(start);
  assert.equal(trail.canCheck(start), true);
  assert.ok(trail.verify({ ...qr, name: 'OUTRO' }, start));
  assert.ok(trail.verify({ ...qr, pos: { ...qr.pos, x: 9 } }, start));
  assert.equal(trail.verify(qr, start), '');
  const { out, back } = trail.draft('id');
  assert.deepEqual(out, [{ x: 0, z: 0.5 }, { x: 0, z: 2 }, { x: 2, z: 2 }]);
  assert.deepEqual(back, [...out].reverse());
  assert.equal(trailLength(out), 3.5);
});

test('uma volta por outro caminho é recusada', () => {
  const qr = { name: 'TESTE', pos: { x: 0, z: 0 }, facing: 0 };
  const start = { x: 0, z: 0.5 }, end = { x: 4, z: 4 };
  const trail = new QrTrail(qr, start);
  trail.sample({ x: 0, z: 4 });
  trail.sample(end);
  trail.turn();
  trail.sample({ x: 4, z: 0.5 });
  trail.sample(start);
  assert.match(trail.verify(qr, start), /demasiado afastadas/);
});

test('um percurso gravado volta a alinhar com o mesmo QR noutra sessão AR', () => {
  const first = { name: 'TESTE', pos: { x: 8, z: -6 }, facing: 90 };
  const trail = new QrTrail(first, { x: 8.5, z: -6 });
  trail.sample({ x: 10, z: -6 });
  trail.sample({ x: 10, z: -8 });
  const other = qrAlignment({ pos: { x: -3, z: 4 }, facing: -90 });
  const points = trail.out.map((p) => {
    const q = other.toXR(p);
    return { x: +q.x.toFixed(3), z: +q.z.toFixed(3) };
  });
  assert.deepEqual(points, [{ x: -3.5, z: 4 }, { x: -5, z: 4 }, { x: -5, z: 6 }]);
});

test('o QR recupera a posição e a orientação do varrimento noutra sessão', () => {
  const first = new Alignment({ x: 5, z: 2 }, { x: 1, z: 2 }, -35);
  const seen = { name: 'TESTE', pos: { x: 2, z: -1 }, facing: 70 };
  const anchor = qrInMap(seen, first);
  const next = new Alignment({ x: -3, z: 4 }, { x: 10, z: -2 }, 130);
  const observed = { pos: next.toXR(anchor), facing: anchor.facing - next.delta };
  const session = new SessionAlignment(false);
  session.useQr(alignFromQr(anchor, observed));
  assert.equal(session.oriented, true);
  assert.equal(session.trusted, true);
  assert.ok(dist(session.align.toMap(next.toXR({ x: 12, z: 2 })), { x: 12, z: 2 }) < 1e-8);
});

