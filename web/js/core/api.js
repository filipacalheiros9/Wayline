// Pedidos ao servidor.
async function check(r) {
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch { /* sem json */ }
    throw new Error(msg);
  }
  return r.json();
}
export const api = {
  get: (p) => fetch(p).then(check),
  json: (p, method, body) => fetch(p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(check),
  form: (p, fd) => fetch(p, { method: 'POST', body: fd }).then(check),
  del: (p) => fetch(p, { method: 'DELETE' }).then(check),
};

// Escreve uma linha no terminal do servidor (para perceber o que aconteceu no telemóvel).
export const log = (msg) => api.json('/api/log', 'POST', { msg }).catch(() => {});
