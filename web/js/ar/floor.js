// Mira no chão (WebXR hit-test). Quando o ARCore não encontra o chão (na ESTG, a 16/12, nunca o encontrou: os 3 locais
// marcados foram todos com a posição calculada), calcula-se onde o centro do ecrã toca no chão.

// Onde o centro do ecrã toca no chão, pela altura do telemóvel e pela inclinação. pose: camPose(scene); floorY: altura do chão.
// Só com o telemóvel bem inclinado: a altura é estimada (HAND, ±15 cm), e esse erro passa para a frente como altura/tan(inclinação):
// 9 cm a -60°, 26 cm a -30°. A -45° ou mais, no máximo uns 15 cm.
export const STEEP = -45;
export function projectToFloor({ x, y, z, angle, pitch }, floorY) {
  if (![x, y, z, angle, pitch, floorY].every(Number.isFinite) || pitch > STEEP || pitch < -89) return null;
  const height = y - floorY;
  if (height < 0.6 || height > 2.2) return null;
  const rad = Math.PI / 180, reach = height / Math.tan(-pitch * rad);
  return { x: x + reach * Math.sin(angle * rad), y: floorY, z: z - reach * Math.cos(angle * rad), estimated: true };
}

// Aponta um raio do centro do ecrã e devolve o ponto do CHÃO onde bate (ignora paredes e mesas).
export class HitTester {
  constructor(scene) { this.scene = scene; this.src = null; this.point = null; this.ys = []; this.available = false; this.why = 'a arrancar'; this.count(); }
  // Para o registo: em quantos fotogramas houve chão, outra superfície (parede, mesa) ou nada
  count() { this.seen = { floor: 0, other: 0, none: 0 }; }
  async init() {
    try {
      const s = this.scene.renderer.xr.getSession();
      if (!s || !s.requestHitTestSource) { this.why = 'o Chrome nao deu hit-test'; return false; }
      const viewer = await s.requestReferenceSpace('viewer');
      this.src = await s.requestHitTestSource({ space: viewer });
      this.available = true; this.why = '';
    } catch (e) { console.warn('hit-test indisponível', e); this.available = false; this.why = `erro: ${e.message || e}`; }
    return this.available;
  }
  update(camY) {
    this.point = null;
    const frame = this.scene.frame, ref = this.scene.renderer.xr.getReferenceSpace();
    if (!this.src || !frame || !ref) return null;
    let res;
    try { res = frame.getHitTestResults(this.src); } catch { return null; }
    for (const r of res) {
      const pose = r.getPose(ref);
      if (!pose) continue;
      const { x, y, z, w } = pose.transform.orientation;
      const normalY = 1 - 2 * (x * x + z * z); // eixo "para cima" da superfície
      const p = pose.transform.position;
      if (normalY > 0.85 && p.y < camY - 0.7) { // horizontal e bem abaixo do telemóvel = chão
        this.point = { x: p.x, y: p.y, z: p.z };
        this.ys.push(p.y); if (this.ys.length > 60) this.ys.shift();
        break;
      }
    }
    this.seen[this.point ? 'floor' : res.length ? 'other' : 'none']++;
    return this.point;
  }
  get floorY() {
    if (this.ys.length < 5) return null;
    const s = [...this.ys].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  }
  get summary() { const s = this.seen; return this.available ? `hit-test: chao em ${s.floor} fotogramas, outra superficie em ${s.other}, nada em ${s.none}` : `hit-test indisponivel (${this.why})`; }
  reset() { this.ys = []; } // mudou de piso: a altura antiga do chão já não serve
  dispose() { try { this.src?.cancel(); } catch { /* já fechado */ } this.src = null; this.available = false; this.ys = []; }
}

// Retículo (anel no chão) para a mira.
export function makeReticle(scene) {
  const e = document.createElement('a-entity');
  e.setAttribute('geometry', 'primitive: ring; radiusInner: 0.07; radiusOuter: 0.1');
  e.setAttribute('material', 'shader: flat; color: #2dd4bf; side: double');
  e.setAttribute('rotation', '-90 0 0');
  e.setAttribute('visible', 'false');
  e.estimate = (on) => { if (e.estimated === on) return; e.estimated = on; e.setAttribute('material', `shader: flat; color: ${on ? '#ffffff' : '#2dd4bf'}; side: double; opacity: ${on ? 0.75 : 1}; transparent: true`); e.setAttribute('scale', on ? '1.6 1.6 1.6' : '1 1 1'); }; // calculado: branco e maior, por ser aproximado
  const dot = document.createElement('a-entity');
  dot.setAttribute('geometry', 'primitive: circle; radius: 0.015');
  dot.setAttribute('material', 'shader: flat; color: #ffffff; side: double');
  e.appendChild(dot);
  scene.appendChild(e);
  return e;
}
