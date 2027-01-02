// Põe um ecrã (texto HTML) num elemento mudando só o que é diferente. Os botões e os campos que já lá estão
// continuam os mesmos: um toque não se perde e o que se está a escrever não desaparece, mesmo a 5 vezes por segundo.
const box = document.createElement('template');

export function show(el, html) {
  if (el._html === html) return;
  el._html = html;
  box.innerHTML = html;
  children(el, box.content);
}
function children(old, fresh) {
  const now = [...old.childNodes], want = [...fresh.childNodes];
  want.forEach((w, i) => {
    const o = now[i];
    if (!o) old.append(w);
    else if (o.nodeType !== w.nodeType || o.nodeName !== w.nodeName || (o.dataset?.key ?? '') !== (w.dataset?.key ?? '')) o.replaceWith(w);
    else if (o.nodeType !== 1) { if (o.data !== w.data) o.data = w.data; } else element(o, w);
  });
  now.slice(want.length).forEach((o) => o.remove());
}
function element(o, w) {
  for (const { name } of [...o.attributes]) if (!w.hasAttribute(name)) o.removeAttribute(name);
  for (const { name, value } of w.attributes) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
  if (o.nodeName === 'INPUT') { if (document.activeElement !== o && o.value !== w.value) o.value = w.value; return; }
  children(o, w);
  if (o.nodeName === 'SELECT' && document.activeElement !== o && o.value !== w.value) o.value = w.value;
}
