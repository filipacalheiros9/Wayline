// Os sensores de movimento chegam ao Chrome? Conta as leituras por segundo, para o ecrã Sistema da gestão.
// Na universidade (16/12) o giroscópio não chegou à app e só se soube depois, pelo registo.

const SETTLE = 2500; // ms até se poder dizer que não há leituras

// Estado de um sensor: { state: 'wait' | 'ok' | 'none' | 'blocked', rate }. rate: leituras por segundo; waited: ms desde que se começou a ouvir
export function sensorState({ rate, permission = null, waited }) {
  if (rate > 0) return { state: 'ok', rate: Math.round(rate) };
  if (permission === 'denied') return { state: 'blocked', rate: 0 };
  return { state: waited < SETTLE ? 'wait' : 'none', rate: 0 };
}

const real = (v, keys) => !!v && keys.every((k) => Number.isFinite(v[k])); // sem sensor, o Chrome manda o evento com os valores a null

export class SensorMeter {
  constructor(target = window, permissions = globalThis.navigator?.permissions) {
    this.target = target; this.permissions = permissions; this.on = false;
    this.listen = (e) => {
      if (real(e.rotationRate, ['alpha', 'beta', 'gamma'])) this.gyro++;
      if (real(e.accelerationIncludingGravity, ['x', 'y', 'z']) || real(e.acceleration, ['x', 'y', 'z'])) this.accel++;
    };
  }
  start(now = performance.now()) {
    if (this.on) return;
    this.on = true; this.began = this.t = now; this.gyro = this.accel = 0; this.allowed = {};
    this.target.addEventListener('devicemotion', this.listen);
    this.ask();
  }
  stop() { if (this.on) this.target.removeEventListener('devicemotion', this.listen); this.on = false; }
  ask() { // pode mudar com a página aberta
    for (const name of ['gyroscope', 'accelerometer']) this.permissions?.query({ name }).then((p) => { this.allowed[name] = p.state; }, () => { /* este browser não diz */ });
  }
  // Chamar cerca de uma vez por segundo. Devolve { gyro, accel } com o que chegou desde a última vez.
  read(now = performance.now()) {
    const s = Math.max(0.001, (now - this.t) / 1000), waited = now - this.began;
    const out = {
      gyro: sensorState({ rate: this.gyro / s, permission: this.allowed.gyroscope, waited }),
      accel: sensorState({ rate: this.accel / s, permission: this.allowed.accelerometer, waited }),
    };
    this.gyro = this.accel = 0; this.t = now; this.ask();
    return out;
  }
}
