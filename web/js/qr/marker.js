// Moldura no referencial da sessão XR. O centro fica no QR e os cantos deixam o código visível.
export class QrMarker {
  constructor(root) {
    this.root = root;
    this.frame = root.ownerDocument.createElement('a-entity');
    root.appendChild(this.frame);
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      this.bar(x * 0.43, y * 0.56, 0.28, 0.045);
      this.bar(x * 0.56, y * 0.43, 0.045, 0.28);
    }
    this.tracking = false;
    this.clear();
  }

  bar(x, y, width, height) {
    const bar = this.root.ownerDocument.createElement('a-entity');
    bar.setAttribute('geometry', { primitive: 'box', width, height, depth: 0.015 });
    bar.setAttribute('material', { shader: 'flat', color: '#30ffe0' });
    bar.setAttribute('position', { x, y, z: 0 });
    this.frame.appendChild(bar);
  }

  place({ name, pos, facing, roll, size }) {
    if (this.fixed || !pos || ![pos.x, pos.y, pos.z, facing, roll, size].every(Number.isFinite) || size <= 0) return;
    this.name = name;
    this.root.setAttribute('position', pos);
    this.root.setAttribute('rotation', { x: 0, y: facing, z: 0 });
    // O servidor aplica primeiro a inclinação da folha e depois a direção da parede.
    this.frame.setAttribute('rotation', { x: 0, y: 0, z: roll });
    this.frame.setAttribute('scale', { x: size, y: size, z: size });
    this.frame.setAttribute('position', { x: 0, y: 0, z: 0.003 });
    this.setTracking(this.tracking);
  }

  setTracking(ok) {
    this.tracking = ok;
    const visible = ok && !!this.name;
    if (visible !== this.visible) this.root.setAttribute('visible', visible);
    this.visible = visible;
  }

  clear() {
    this.name = null;
    this.fixed = false;
    this.setTracking(false);
  }
}
