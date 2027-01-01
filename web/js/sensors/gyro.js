// O AR rodou sozinho? Compara quanto o AR diz que o telemóvel rodou com o que o giroscópio mediu no mesmo tempo.
// Visto no M21 (15/12): nos segundos depois de o AR recomeçar, o referencial rodou ~10° sem o telemóvel rodar, e o
// detetor de saltos (ar/jump.js) não deu por isso, porque só apanha mais de 25° de um fotograma para o outro.
// Por agora só serve para o registo: mede quando e quanto acontece.
import { spin } from '../ar/jump.js';

const WINDOW = 500;   // ms: soma-se a rotação nesta janela
const EXTRA = 4;      // graus a mais no AR do que no giroscópio para contar...
const SHARE = 0.3;    // ...mais esta parte do que o giroscópio mediu: a rodar a sério, o AR soma sempre 10–25% a mais (M21, 15/12)
const QUIET = 2000;   // ms entre avisos

// Quanto o telemóvel está a rodar agora (graus/s), pelo giroscópio; null se não houver giroscópio ou leitura recente.
// Serve para disparar as fotos só com o telemóvel quieto, como as câmaras (ver visual.js, Burst).
let latest = null, listening = false;
export function gyroRate(now = performance.now()) {
  if (!listening && typeof window !== 'undefined') {
    listening = true;
    window.addEventListener('devicemotion', (e) => { const r = e.rotationRate; if (r && r.alpha !== null) latest = { v: Math.hypot(r.alpha, r.beta, r.gamma), t: performance.now() }; });
  }
  return latest && now - latest.t < 300 ? latest.v : null;
}

// Rodou sozinho sem margem para dúvidas (para mexer numa gravação, que custa a repetir): 8° a mais e o dobro do giroscópio.
// A rodar a sério o AR soma 10–25 % a mais; no registo de 15–16/12 os casos claros eram 12,5° contra 1,1°, 23° contra 6,5°.
export const clearly = (t) => t.ar - t.gyro >= 8 && t.ar >= 2 * t.gyro;

export class TurnCheck {
  constructor() { this.rate = null; this.reset(); this.onMotion = (e) => { const r = e.rotationRate; if (r && r.alpha !== null) this.rate = r; }; }
  start() { window.addEventListener('devicemotion', this.onMotion); return this; }
  stop() { window.removeEventListener('devicemotion', this.onMotion); }
  reset() { this.prev = null; this.ar = 0; this.gyro = 0; this.t0 = null; this.said = -Infinity; }
  // Chamar em cada fotograma. q: orientação do AR [x, y, z, w]; ok: tracking bom; rate: { alpha, beta, gamma } em graus/s
  // (por omissão, o último do giroscópio). Devolve null, ou { ar, gyro, ms } quando o AR rodou bem mais do que o giroscópio.
  update(q, ok, now, rate = this.rate) {
    const p = this.prev;
    this.prev = ok ? { q, t: now } : null;
    if (!ok || !p || !rate) { this.ar = this.gyro = 0; this.t0 = null; return null; }
    const dt = (now - p.t) / 1000;
    this.t0 ??= p.t;
    this.ar += spin(p.q, q);
    this.gyro += Math.hypot(rate.alpha, rate.beta, rate.gamma) * dt;
    if (now - this.t0 < WINDOW) return null;
    const out = { ar: this.ar, gyro: this.gyro, ms: now - this.t0 };
    this.ar = this.gyro = 0; this.t0 = null;
    if (out.ar - out.gyro < EXTRA + SHARE * out.gyro || now - this.said < QUIET) return null;
    this.said = now;
    return out;
  }
}
