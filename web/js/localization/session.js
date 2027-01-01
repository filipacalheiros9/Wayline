// Alinhamento da sessão de mapeamento com o mapa que já existe.
// Começa pela calibração (bússola + local de partida) e melhora com varrimentos reconhecidos e com cada "Estou aqui".
import { Alignment, angleDiff, fitAlignment, rotate } from '../core/geometry.js';

export class SessionAlignment {
  constructor(first) {
    this.first = first;       // 1.ª sessão: é ela que define o mapa
    this.align = null;
    this.base = null;         // alinhamento sem os "Estou aqui" (calibração ou varrimento)
    this.pairs = [];          // [{ id, map, xr }] um por local confirmado
    this.compassOffset = 0;
    this.scanScore = null; this.rotated = false;
  }
  calibrate(mapPos, xrPos, offset) {
    this.compassOffset = offset;
    this.base = new Alignment({ x: mapPos.x, z: mapPos.z }, { x: xrPos.x, z: xrPos.z }, offset);
    this.update();
  }
  // Varrimento reconhecido. 'rotation' = só a direção é certa: roda à volta de onde estás e mantém a posição.
  useScan(r) {
    this.base = r.kind === 'full' ? r.align : new Alignment(this.align.toMap(r.center), r.center, r.yaw);
    this.pairs = []; this.scanScore = r.score;
    this.update();
  }
  useQr(alignment) {
    this.base = alignment;
    this.pairs = [];
    this.scanScore = 1;
    this.update();
  }
  // "Estou aqui" num local do mapa. Devolve quantos graus a rotação mudou.
  confirm(node, xr) {
    this.pairs = this.pairs.filter((p) => p.id !== node.id); // fica só a leitura mais recente de cada local
    this.addReference(node, xr);
    return this.update();
  }
  addReference(node, xr) { this.pairs.push({ id: node.id, map: { x: node.x, z: node.z }, xr: { x: xr.x, z: xr.z } }); }
  // A posição já foi confirmada, ou ainda só vem da bússola? (fotos guardadas com a bússola enganariam quem vier depois)
  get trusted() { return this.first || this.pairs.length > 0 || this.scanScore !== null; }
  // A direção também é certa? Com um só "Estou aqui" ainda vem da bússola.
  get oriented() { return this.first || this.rotated || this.scanScore !== null; }
  update() {
    const before = this.align && -this.align.delta;
    if (this.pairs.length) {
      // rotação de base = a atual (não a bússola): com locais perto uns dos outros só se acerta a posição
      const r = fitAlignment(this.pairs, before ?? this.compassOffset, { minBaseline: 3 });
      this.align = r.align; this.rotated = r.rotated;
    } else { this.align = this.base; this.rotated = false; }
    return before === null ? 0 : angleDiff(-this.align.delta, before);
  }
  // O AR mudou de referência: mantém a posição aproximada, mas deixa de ser de confiança até reconhecer um sítio
  // O servidor rodou as fotos de depois de um salto (server/app/seams.py): o AR de agora estava rodado o mesmo,
  // à volta do ponto pivot do mapa. turn: graus como o servidor os dá (rot_y); no AR do browser o sentido é o contrário.
  mend({ turn, pivot }) {
    const a = this.align, P = rotate({ x: a.P.x - pivot.x, z: a.P.z - pivot.z }, -turn);
    this.base = this.align = new Alignment({ x: pivot.x + P.x, z: pivot.z + P.z }, a.C, -(a.delta + turn));
  }
  follow(jump) {
    this.base = this.align = jump.align(this.align);
    this.first = false; this.pairs = []; this.scanScore = null; this.rotated = false;
  }
}
