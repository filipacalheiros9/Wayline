// Pequenas ajudas de interface.
export const $ = (id) => document.getElementById(id);

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function speak(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pt-PT';
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
export function vibrate(p) { if (navigator.vibrate) navigator.vibrate(p); }
// Um toque curto sempre que se carrega num botão. Na fase de captura: o que a ação vibrar a seguir fica por cima deste.
export function tapFeedback(root) {
  root.addEventListener('click', (e) => { const b = e.target.closest('button, a[href], [role=button]'); if (b && !b.disabled) vibrate(25); }, true);
}

