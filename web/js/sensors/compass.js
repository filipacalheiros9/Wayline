// Bússola do telemóvel.
// Direção (graus, 0 = norte, 90 = este) para onde aponta a câmara traseira.
export function cameraHeading(alpha, beta, gamma) {
  const r = Math.PI / 180;
  const ca = Math.cos(alpha * r), sa = Math.sin(alpha * r);
  const sb = Math.sin(beta * r), cg = Math.cos(gamma * r), sg = Math.sin(gamma * r);
  const east = -ca * sg - sa * sb * cg;
  const north = -sa * sg + ca * sb * cg;
  return (Math.atan2(east, north) / r + 360) % 360;
}

export const compass = {
  heading: null, ts: 0, absolute: false, started: false,
  async start() {
    if (this.started) return true;
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const p = await DeviceOrientationEvent.requestPermission(); // iOS
      if (p !== 'granted') return false;
    }
    const onAbs = (e) => {
      if (e.alpha === null) return;
      this.absolute = true;
      this.heading = cameraHeading(e.alpha, e.beta, e.gamma);
      this.ts = performance.now();
    };
    const onRel = (e) => {
      if (this.absolute) return;
      if (typeof e.webkitCompassHeading === 'number') { // iOS
        this.heading = e.webkitCompassHeading; this.ts = performance.now();
      } else if (e.absolute && e.alpha !== null) {
        this.heading = cameraHeading(e.alpha, e.beta, e.gamma); this.ts = performance.now();
      }
    };
    window.addEventListener('deviceorientationabsolute', onAbs);
    window.addEventListener('deviceorientation', onRel);
    this.started = true;
    return true;
  },
  fresh(ms = 250) { return this.heading !== null && performance.now() - this.ts < ms; },
};
