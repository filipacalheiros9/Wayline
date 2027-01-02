// Ecrã de TODAS as entradas no AR, na gestão e no visitante, e de quando ele se perde: os primeiros segundos do AR (visual.js, SETTLE): o AR ainda acerta a orientação e não se tiram fotos.
// Com as peças dos outros ecrãs do AR: o mesmo anel de tracinhos (aqui acendem-se em ordem, à medida que o tempo passa,
// em vez de mostrarem a volta), o telemóvel ao centro sem a seta de rodar, título e texto em baixo à esquerda, e a barra
// de progresso da navegação. v.calib: 0 a 1, quanto já passou; v.unseen: o AR não vê o espaço (a contagem pára). lost: veio de uma perda do AR. buttons: os botões do ecrã (Cancelar...).
import { SETTLE } from '../localization/visual.js';
import { WARN, warning } from './aviso.js';

function ring(done) {
  const n = 24, lit = Math.round(done * n);
  return `<svg class="ring calib-ring" viewBox="0 0 300 300" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<rect x="145" y="8" width="10" height="38" rx="5" fill="#fff" fill-opacity="${i < lit ? 1 : 0.25}" transform="rotate(${(i + 0.5) * (360 / n)} 150 150)"/>`).join('')}<g stroke="#fff" fill="none" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><rect x="124" y="100" width="52" height="92" rx="12"/><path class="calib-level" d="M136 146h28"/></g></svg>`;
}

export function calibrating(v, buttons = '', lost = false) {
  const done = Math.max(0, Math.min(1, v.calib ?? 0)), left = Math.ceil(((1 - done) * SETTLE) / 1000);
  return `<div class="ar dim">${warning(v.unseen ? WARN.unseen : lost ? WARN.lost : null)}${ring(done)}<div class="find" role="status"><h2>A preparar a câmara</h2>
    <p>Aponta o telemóvel em frente e fica quieto. ${v.unseen ? 'A contagem está em pausa.' : left > 0 ? `Faltam ${left} s.` : 'Pronto.'}</p>
    <div class="calib-way" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(done * 100)}"><i style="width:${(done * 100).toFixed(0)}%"></i></div></div>${buttons}</div>`;
}
