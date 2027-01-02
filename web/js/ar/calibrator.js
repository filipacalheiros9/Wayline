// Direção inicial da sessão AR a partir da bússola. Só é usada quando não há varrimento para reconhecer.
import { circularMean, norm360 } from '../core/geometry.js';
import { compass } from '../sensors/compass.js';
import { camPose } from './scene.js';

// Calibra o "norte" da sessão AR: junta amostras de (bússola - ângulo AR) durante ~1,5 s.
export class Calibrator {
  constructor(sceneEl, ms = 1500) {
    this.sceneEl = sceneEl; this.ms = ms; this.samples = []; this.t0 = null;
    this.preHeading = compass.heading; // última leitura antes do AR (plano B)
  }
  // Chamar em cada frame. Devolve o offset quando terminar, senão null.
  tick() {
    const pose = camPose(this.sceneEl);
    if (this.t0 === null) { this.t0 = performance.now(); this.firstAngle = pose.angle; }
    if (Math.abs(pose.pitch) < 60 && compass.fresh()) this.samples.push(norm360(compass.heading - pose.angle));
    const done = performance.now() - this.t0 > this.ms && this.samples.length >= 8;
    const timeout = performance.now() - this.t0 > this.ms * 2.5;
    if (done) return { offset: circularMean(this.samples), source: 'bússola (' + this.samples.length + ' amostras)', pose };
    if (timeout) {
      if (this.samples.length) return { offset: circularMean(this.samples), source: 'bússola (' + this.samples.length + ' amostras)', pose };
      if (this.preHeading !== null) return { offset: norm360(this.preHeading - this.firstAngle), source: 'bússola antes do AR', pose };
      return { offset: 0, source: 'sem bússola (norte assumido)', pose };
    }
    return null;
  }
  get progress() { return this.t0 === null ? 0 : Math.min(1, (performance.now() - this.t0) / this.ms); }
}
