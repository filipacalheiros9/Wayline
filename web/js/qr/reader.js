import { CameraGrabber } from '../localization/visual.js';
import { QR_ANGLE_ERROR, QR_CAMERA_SIZE, QrLook, readQr } from './look.js';

export class QrReader {
  constructor(scene) {
    this.camera = new CameraGrabber(scene, QR_CAMERA_SIZE);
    this.looks = new QrLook();
    this.generation = 0;
    this.next = 0;
  }

  reset() {
    this.generation++;
    this.looks.clear();
    this.result = null;
    this.next = 0;
  }

  tick(good, now, { interval = 250, capture = true } = {}) {
    if (!good) {
      if (this.tracking) this.reset();
      this.tracking = false;
      return null;
    }
    this.tracking = true;
    const result = this.result && now - this.result.at <= 3500 ? this.result : null;
    this.result = null;
    if (capture && this.camera.available && !this.busy && !this.camera.busy && now >= this.next) {
      const job = this.camera.grab();
      if (job) {
        const run = this.generation;
        this.next = now + interval;
        this.busy = true;
        job.then((shot) => shot.blob && run === this.generation && readQr(shot, this.looks.list)).then((r) => {
          if (!r?.ok || run !== this.generation) return;
          if (!r.all) this.looks.clear();
          this.looks.add(r.name, r.look);
          const pose = r.all ?? r.one;
          if (pose) this.result = { name: r.name, ...pose, ready: pose.error <= QR_ANGLE_ERROR, at: now };
        }).catch(() => {
          if (run === this.generation) this.result = { error: true, at: now };
        }).finally(() => { this.busy = false; });
      }
    }
    return result;
  }
}
