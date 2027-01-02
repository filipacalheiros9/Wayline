// Cena AR em A-Frame: pose do telemóvel, ciclo por frame e objetos desenhados no chão.
import { angleOf } from '../core/geometry.js';

const THREE = window.AFRAME.THREE;
const _p = new THREE.Vector3(), _d = new THREE.Vector3(), _q = new THREE.Quaternion();

// Posição da câmara (telemóvel) e para onde aponta, em coordenadas AR. q: orientação completa; "angle" não é
// de fiar com o telemóvel virado para o chão, onde qualquer tremor o faz rodar 180°.
export function camPose(sceneEl) {
  const cam = sceneEl.camera;
  cam.updateMatrixWorld(true);
  cam.getWorldPosition(_p);
  cam.getWorldDirection(_d); cam.getWorldQuaternion(_q);
  return { x: _p.x, y: _p.y, z: _p.z, q: _q.toArray(), angle: angleOf(_d.x, _d.z), pitch: Math.asin(Math.max(-1, Math.min(1, _d.y))) * 180 / Math.PI };
}

// Estado do tracking do ARCore: 'ok', 'lost' (posição estimada) ou 'none'.
export function trackingState(scene) {
  const frame = scene.frame, ref = scene.renderer.xr.getReferenceSpace();
  if (!frame || !ref) return 'none';
  let vp = null;
  try { vp = frame.getViewerPose(ref); } catch { return 'none'; }
  if (!vp) return 'lost';
  return vp.emulatedPosition ? 'lost' : 'ok';
}

export function sceneReady(scene) {
  return scene.hasLoaded ? Promise.resolve(scene) : new Promise((r) => scene.addEventListener('loaded', () => r(scene), { once: true }));
}

// Regista um componente com tick() e liga-o à cena (as cenas WebXR não usam requestAnimationFrame da janela).
export function onTick(scene, name, fn) {
  if (!window.AFRAME.components[name]) window.AFRAME.registerComponent(name, { tick(t, dt) { fn(t, dt); } });
  scene.setAttribute(name, '');
}

export async function enterAR(scene) {
  await sceneReady(scene);
  try { await scene.enterAR(); } catch (e) { throw new Error('Não foi possível iniciar o AR: ' + (e.message || e)); }
}

// ---------------- desenho ----------------
function ent(parent, attrs) {
  const e = document.createElement('a-entity');
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}

// Linha no chão a passar pelos pontos (coordenadas AR), com setas a indicar o sentido.
export function drawPath(parent, pts, y, color = '#2dd4bf') {
  const group = ent(parent, { class: 'path' });
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    if (L < 0.01) continue;
    const yawBox = Math.atan2(dx, dz) * 180 / Math.PI;
    ent(group, {
      geometry: `primitive: box; width: 0.1; height: 0.01; depth: ${L}`,
      material: `shader: flat; color: ${color}; opacity: 0.75; transparent: true`,
      position: `${(a.x + b.x) / 2} ${y} ${(a.z + b.z) / 2}`,
      rotation: `0 ${yawBox} 0`,
    });
    const yawArrow = Math.atan2(-dx, -dz) * 180 / Math.PI;
    for (let t = 0.5; t < L - 0.2; t += 0.7) {
      const holder = ent(group, { position: `${a.x + dx * t / L} ${y + 0.02} ${a.z + dz * t / L}`, rotation: `0 ${yawArrow} 0` });
      ent(holder, {
        geometry: 'primitive: cone; radiusBottom: 0.09; radiusTop: 0; height: 0.22; segmentsRadial: 3',
        material: `shader: flat; color: #ffffff; opacity: 0.9; transparent: true`,
        rotation: '-90 0 0', scale: '1 1 0.25',
      });
    }
  }
  return group;
}

// Pino vertical com nome (para locais do mapa e para o destino).
export function addPin(parent, p, y, label, color = '#f87171', big = false) {
  const h = big ? 1.2 : 0.5;
  const g = ent(parent, { position: `${p.x} ${y} ${p.z}`, class: 'pin' });
  ent(g, { geometry: `primitive: cylinder; radius: ${big ? 0.03 : 0.015}; height: ${h}`, material: `shader: flat; color: ${color}`, position: `0 ${h / 2} 0` });
  ent(g, { geometry: `primitive: sphere; radius: ${big ? 0.09 : 0.05}`, material: `shader: flat; color: ${color}`, position: `0 ${h} 0` });
  if (big) ent(g, { geometry: 'primitive: ring; radiusInner: 0.35; radiusOuter: 0.45', material: `shader: flat; color: ${color}; side: double; opacity: .8; transparent: true`, rotation: '-90 0 0', position: '0 0.01 0' });
  if (label) ent(g, { text: `value: ${label}; align: center; width: ${big ? 3 : 2}; color: #ffffff`, position: `0 ${h + 0.18} 0`, 'face-camera': '' });
  return g;
}

// Anel no chão à volta de um local (verde = já varrido).
export function addRing(parent, p, y, color = '#4ade80') {
  return ent(parent, {
    geometry: 'primitive: ring; radiusInner: 0.42; radiusOuter: 0.5',
    material: `shader: flat; color: ${color}; side: double; opacity: 0.85; transparent: true`,
    rotation: '-90 0 0', position: `${p.x} ${y + 0.01} ${p.z}`,
  });
}

// Componente: o texto roda sempre para a câmara (só em torno do eixo vertical).
if (!window.AFRAME.components['face-camera']) {
  window.AFRAME.registerComponent('face-camera', {
    tick() {
      const cam = this.el.sceneEl.camera;
      if (!cam) return;
      cam.getWorldPosition(_p);
      const wp = this.el.object3D.getWorldPosition(new THREE.Vector3());
      this.el.object3D.rotation.y = Math.atan2(_p.x - wp.x, _p.z - wp.z);
    },
  });
}

export function clearChildren(el) { while (el.firstChild) el.removeChild(el.firstChild); }
