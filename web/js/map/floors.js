// Pisos. Todos os pisos usam as mesmas coordenadas x, z (um ponto por cima de outro tem o mesmo x, z).
// Só se muda de piso por uma ligação entre dois locais do mesmo tipo: escadas ou elevador.
import { hasPos } from './graph.js';

export const floorOf = (n) => n?.floor ?? 0;

// Só os locais (com posição) e as ligações de um piso.
export function onFloor(map, floor) {
  const nodes = map.nodes.filter((n) => hasPos(n) && floorOf(n) === floor), ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: map.edges.filter(([a, b]) => ids.has(a) && ids.has(b)) };
}

// Podem ligar-se dois locais? Em pisos diferentes, só escadas com escadas e elevador com elevador.
export const canLink = (a, b) => floorOf(a) === floorOf(b) || (!!a.link && a.link === b.link);

// Parte uma rota nos troços de cada piso: [{ floor, ids }].
export function splitLegs(N, route) {
  const legs = [];
  for (const id of route) {
    const floor = floorOf(N[id]);
    if (legs.at(-1)?.floor !== floor) legs.push({ floor, ids: [] });
    legs.at(-1).ids.push(id);
  }
  return legs;
}
