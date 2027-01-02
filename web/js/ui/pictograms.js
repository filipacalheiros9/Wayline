import { ICON } from './icons.js';

// Cada local tem um quadrado com o número da sala ou um pictograma, num tom da cor do piso
// Pictogramas cheios, como os da sinalética: preto com uma parte na cor do piso (classe c)
export const pict = (d) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${d}</svg>`;
export const PICT = {
  desk: pict('<circle cx="12" cy="6" r="3.300"/><path d="M5.500 15c0-3.200 2.800-5 6.500-5s6.500 1.800 6.500 5z"/><rect class="c" x="2.500" y="16" width="19" height="5" rx="1.500"/>'),
  cup: pict('<path d="M3.500 9h13v5.500a5.500 5.500 0 01-5.500 5.500H9a5.500 5.500 0 01-5.500-5.500z"/><path d="M16 11h1.700a2.300 2.300 0 010 4.600H16" fill="none" stroke="currentColor" stroke-width="2"/><path class="c line" d="M7.500 3v3.500M12.500 3v3.500"/>'),
  stage: pict('<rect class="c" x="3" y="2.500" width="18" height="8" rx="1.500"/><circle cx="5.200" cy="14.700" r="2.400"/><circle cx="12" cy="14.700" r="2.400"/><circle cx="18.800" cy="14.700" r="2.400"/><path d="M2 21.800a3.200 3.800 0 016.400 0zM8.800 21.800a3.200 3.800 0 016.400 0zM15.600 21.800a3.200 3.800 0 016.400 0z"/>'),
  wc: pict('<circle cx="6.300" cy="4.500" r="2.200"/><path d="M3.700 8h5.200a1.400 1.400 0 011.400 1.400V15H8.800v6.500h-5V15H2.300V9.400A1.400 1.400 0 013.700 8z"/><circle cx="17.700" cy="4.500" r="2.200"/><path d="M16 8h3.400l2.800 8h-2.300v5.500h-4.400V16h-2.300z"/><rect class="c" x="11.200" y="2.500" width="1.400" height="19" rx=".7"/>'),
  books: pict('<rect x="3" y="4" width="5" height="17" rx="1.200"/><rect class="c" x="9" y="7" width="4.500" height="14" rx="1.200"/><rect x="15.300" y="4.600" width="4.700" height="16" rx="1.200" transform="rotate(-11 17.600 12.600)"/>'),
  screen: pict('<rect x="2.500" y="3.500" width="19" height="13.500" rx="2.200"/><rect class="c" x="4.900" y="5.900" width="14.200" height="8.700" rx=".6"/><path d="M10 17h4v2h3a1 1 0 010 2H7a1 1 0 010-2h3z"/>'),
  cap: pict('<path class="c" d="M6 12v4.300C6 18.300 8.700 20 12 20s6-1.700 6-3.700V12l-6 2.800z"/><path d="M12 3.500l10.500 5L12 13.500 1.500 8.500z"/><path d="M21 9.200v6" stroke="currentColor" stroke-width="1.800" stroke-linecap="round"/>'),
  stairs: pict('<path d="M2.500 21v-4.700H7v-4.200h4.700V7.900h4.700V3.700h5.100V21z"/><path class="c line" d="M3 11.500L11.500 3.500"/>'),
  door: pict('<path d="M10 2.500h9.500A1.500 1.500 0 0121 4v16a1.500 1.500 0 01-1.500 1.500H10a1.500 1.500 0 01-1.500-1.500v-3h3v1.500H18v-13h-6.500V7h-3V4A1.500 1.500 0 0110 2.500z"/><path class="c" d="M9.500 7.200l6 4.800-6 4.800v-3H2.500v-3.600h7z"/>'),
  printer: pict('<rect class="c" x="6.500" y="2.500" width="11" height="6" rx="1"/><path d="M4.500 7.500h15A2.500 2.500 0 0122 10v6a1.500 1.500 0 01-1.500 1.500H3.500A1.500 1.500 0 012 16v-6a2.500 2.500 0 012.500-2.500z"/><rect class="c" x="6.500" y="13.500" width="11" height="8" rx="1"/>'),
  food: pict('<path d="M5 2.500v6a3 3 0 002 2.800V21.500h2.400V11.300a3 3 0 002-2.800v-6H9.800V8H9V2.500H7.400V8h-.8V2.500z"/><path class="c" d="M18.500 2.500v19H16v-7h-2V8c0-3 2-5.500 4.500-5.500z"/>'),
  flask: pict('<path d="M8 2.500h8v2.200h-1.200V9l5.300 9.200A2.200 2.200 0 0118.200 21.500H5.800a2.200 2.200 0 01-1.900-3.300L9.200 9V4.700H8z"/><path class="c" d="M9.500 13h5l2.700 4.800a.8.8 0 01-.7 1.200h-9a.8.8 0 01-.7-1.200z"/>'),
  info: pict('<circle cx="12" cy="12" r="9.800"/><path class="c" d="M10.700 10.500h2.600V18h-2.600z"/><circle class="c" cx="12" cy="7.500" r="1.600"/>'),
  pin: pict('<path d="M12 2a7.500 7.500 0 00-7.500 7.500C4.500 15 12 22 12 22s7.500-7 7.500-12.500A7.500 7.500 0 0012 2z"/><circle class="c" cx="12" cy="9.500" r="3"/>'),
};
export const SYMBOL = [[/^escada/i, 'stairs'], [/^bibliot/i, 'books'], [/^lab/i, 'screen'], [/^bar/i, 'cup'], [/^cozinha|^cantina|^refeit/i, 'food'], [/^átrio|^entrada/i, 'door'], [/^audit/i, 'stage'], [/^secret/i, 'desk'], [/^reprog/i, 'printer'], [/^casas/i, 'wc'], [/^gabin/i, 'cap']];
export const PICT_NAMES = { desk: 'Balcão', books: 'Livros', screen: 'Computador', flask: 'Laboratório', cap: 'Docentes', stage: 'Auditório', cup: 'Bar', food: 'Refeições', wc: 'Casas de banho', door: 'Entrada', stairs: 'Escadas', printer: 'Impressão', info: 'Informações', pin: 'Outro' };
// Sem escolha (n.icon vazio), a app decide: o número da sala ou o símbolo que condiz com o nome
export const roomNumber = (n) => n.name.match(/\d+\.\d+/)?.[0];
export const autoIcon = (n) => (n.stairs ? 'stairs' : (SYMBOL.find(([re]) => re.test(n.name)) || [0, 'pin'])[1]);
export const plateOf = (n, on, big) => `<span class="plate${on ? ' on' : ''}${big ? ' big' : ''}" data-floor="${n.floor}" aria-hidden="true">${n.icon ? PICT[n.icon] : roomNumber(n) || PICT[autoIcon(n)]}</span>`;
export const swapBtn = (n, act) => `<button class="swap" data-do="${act}" aria-label="Mudar o símbolo">${plateOf(n, true)}<i>${ICON.pen}</i></button>`;
export const iconGrid = (n) => `<div class="icons" data-floor="${n.floor}" role="group" aria-label="Símbolo"><button class="auto" data-icon="" aria-pressed="${!n.icon}">${plateOf({ ...n, icon: null })}<span>Automático<small>${roomNumber(n) ? 'Número da sala' : 'Conforme o nome'}</small></span></button>${Object.entries(PICT_NAMES).map(([k, t]) => `<button data-icon="${k}" aria-label="${t}" title="${t}" aria-pressed="${n.icon === k}">${PICT[k]}</button>`).join('')}</div>`;
