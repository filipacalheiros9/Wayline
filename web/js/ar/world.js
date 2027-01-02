// Correção da cena AR sem a redesenhar: uma rotação psi (graus) e um deslocamento off por cima do alinhamento.
//   no ecrã = rodar(ponto_da_cena, psi) + off     |     ponto_da_cena = rodar(no_ecrã − off, −psi)
// O mapa nunca muda: só esta transformação é corrigida enquanto o utilizador anda.
import { Alignment, angleDiff, rotate } from '../core/geometry.js';

export class WorldTransform {
  constructor(object3D) { this.object3D = object3D; this.psi = 0; this.off = { x: 0, z: 0 }; }
  reset() { this.psi = 0; this.off = { x: 0, z: 0 }; this.apply(); }
  apply() {
    this.object3D.position.set(this.off.x, 0, this.off.z);
    this.object3D.rotation.y = (-this.psi * Math.PI) / 180;
  }
  // Posição no ecrã (coordenadas AR) -> referencial da cena.
  toScene(q) { return rotate({ x: q.x - this.off.x, z: q.z - this.off.z }, -this.psi); }
  // Roda a cena à volta de um ponto u do ecrã (esse ponto não se mexe).
  rotateAround(deg, u) {
    const v = rotate({ x: this.off.x - u.x, z: this.off.z - u.z }, deg);
    this.off = { x: u.x + v.x, z: u.z + v.z }; this.psi += deg;
    this.apply();
  }
  // O AR mudou de referência (ver ar/jump.js): leva a cena atrás, para a linha não saltar
  follow(jump) { this.off = jump.point(this.off); this.psi += jump.turn; this.apply(); }
  // Desloca a cena; v está no referencial da cena.
  shift(v) {
    const d = rotate(v, this.psi);
    this.off = { x: this.off.x + d.x, z: this.off.z + d.z };
    this.apply();
  }
  // Junta a correção ao alinhamento e volta a zero: ecrã = C' + rodar(p − P, delta + psi).
  fold(align) { const out = this.combined(align); this.reset(); return out; }
  // O mesmo, sem mexer em nada: o alinhamento que está mesmo a valer no ecrã.
  combined(align) {
    const C = rotate(align.C, this.psi);
    return new Alignment(align.P, { x: C.x + this.off.x, z: C.z + this.off.z }, -(align.delta + this.psi));
  }
  // Quanto falta rodar para a cena coincidir com outro alinhamento.
  angleTo(align, target) { return angleDiff(target.delta, align.delta + this.psi); }
  // Aproxima um pouco a cena do alinhamento "target", à volta do utilizador (u, no ecrã), para a linha
  // deslizar em vez de saltar. Devolve o que falta: { dist (m), deg }.
  glide(align, target, u, dt, tau = 0.6) {
    const k = 1 - Math.exp(-dt / tau), here = target.toMap(u); // onde o utilizador está mesmo, no mapa
    const deg = this.angleTo(align, target);
    this.rotateAround(deg * k, u);
    const q = rotate(align.toXR(here), this.psi), ex = u.x - q.x - this.off.x, ez = u.z - q.z - this.off.z;
    this.off = { x: this.off.x + ex * k, z: this.off.z + ez * k };
    this.apply();
    return { dist: Math.hypot(ex, ez) * (1 - k), deg: Math.abs(deg * (1 - k)) };
  }
}
