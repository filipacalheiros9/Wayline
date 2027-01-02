// Progresso ao longo da rota.
import { dist, projectOnSegment } from '../core/geometry.js';

// Distância de um ponto do mapa ao troço mais perto da rota, e o índice do fim desse troço.
export function nearestLeg(N, route, m) {
  let d = Infinity, next = Math.min(1, route.length - 1), chosen = Infinity;
  for (let i = 1; i < route.length; i++) {
    const di = projectOnSegment(m, N[route[i - 1]], N[route[i]]).d;
    d = Math.min(d, di);
    if (di < chosen - 0.05) { chosen = di; next = i; } // em empate (num vértice) fica o troço anterior
  }
  return { d, next };
}

// Metros que faltam: até ao próximo ponto + o resto dos troços. pts e c nas mesmas coordenadas.
export function remainingLength(pts, next, c) {
  let sum = dist(c, pts[next]);
  for (let i = next + 1; i < pts.length; i++) sum += dist(pts[i - 1], pts[i]);
  return sum;
}
