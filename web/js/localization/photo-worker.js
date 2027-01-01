// Noutro fio de execução, para o desenho do AR não esperar: endireita a foto (o WebGL dá as linhas de baixo para cima),
// diz se presta (quality.js) e faz o JPEG. Recebe { id, pixels (ArrayBuffer RGBA), w, h }; responde { id, blob, detail, light }.
import { judge } from './quality.js';

self.onmessage = async ({ data: { id, pixels, w, h } }) => {
  try {
    const src = new Uint8ClampedArray(pixels), img = new ImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(src.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    const seen = judge(img.data, w, h);
    const cv = new OffscreenCanvas(w, h);
    cv.getContext('2d').putImageData(img, 0, 0);
    const blob = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    self.postMessage({ id, blob, ...seen });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
