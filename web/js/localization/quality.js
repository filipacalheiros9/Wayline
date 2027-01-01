// Uma foto serve para reconhecer o sítio? Conta em que parte dela há cantos nítidos: pontos mais claros, ou mais escuros,
// do que os dois vizinhos em todas as direções. Numa foto tremida, escura ou só de parede lisa, quase não há.
// Acertado com 221 fotos reais do M21 (640 px): apanha 89% das que não servem e recusa 2% das boas.
const STEP = 2, CONTRAST = 10, TILE = 20;
export const POOR = 0.08; // abaixo disto a foto não presta
export const DARK = 45;   // luz média (0 a 255)

// rgba: pixels da foto. Devolve { detail: 0 a 1, light: 0 a 255 }
export function judge(rgba, w, h) {
  const g = new Uint8Array(w * h); let sum = 0;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) { g[i] = (77 * rgba[j] + 150 * rgba[j + 1] + 29 * rgba[j + 2]) >> 8; sum += g[i]; }
  const k = STEP, around = [k, k * w, k * w + k, k - k * w], nx = Math.floor((w - 2 * k) / TILE), ny = Math.floor((h - 2 * k) / TILE);
  let found = 0;
  for (let ty = 0; ty < ny; ty++) {
    for (let tx = 0; tx < nx; tx++) {
      tile: for (let y = k + ty * TILE, ye = y + TILE; y < ye; y++) {
        for (let x = k + tx * TILE, xe = x + TILE; x < xe; x++) {
          const i = y * w + x, c = 2 * g[i]; let up = true, down = true;
          for (const d of around) { const v = c - g[i + d] - g[i - d]; if (v <= CONTRAST) up = false; if (v >= -CONTRAST) down = false; if (!up && !down) break; }
          if (up || down) { found++; break tile; }
        }
      }
    }
  }
  return { detail: found / (nx * ny || 1), light: sum / (g.length || 1) };
}
// null = boa. turning: graus/s a que se rodava (diz se a culpa é do movimento ou do sítio)
export function flaw({ detail = 1, light = 255 }, turning = 0) {
  if (detail >= POOR) return null;
  return light < DARK ? 'dark' : turning > 15 ? 'blur' : 'plain';
}
