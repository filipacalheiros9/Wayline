// Vista de cima das duas passagens, à mesma escala.
export function drawTrailPreview(canvas, { out, back }) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const points = [...out, ...back], xs = points.map((p) => p.x), zs = points.map((p) => p.z);
  const left = Math.min(...xs), right = Math.max(...xs), near = Math.min(...zs), far = Math.max(...zs);
  const { width, height } = canvas, margin = 20;
  const scale = Math.min((width - 2 * margin) / Math.max(0.1, right - left), (height - 2 * margin) / Math.max(0.1, far - near));
  const x = (p) => width / 2 + (p.x - (left + right) / 2) * scale;
  const y = (p) => height / 2 - (p.z - (near + far) / 2) * scale;
  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const [leg, color, dash] of [[out, '#08766e', []], [back, '#a34715', [7, 8]]]) {
    ctx.beginPath(); ctx.strokeStyle = color; ctx.setLineDash(dash);
    ctx.moveTo(x(leg[0]), y(leg[0]));
    for (const p of leg.slice(1)) ctx.lineTo(x(p), y(p));
    ctx.stroke();
  }
  for (const p of [out[0], out.at(-1)]) {
    ctx.beginPath(); ctx.fillStyle = '#171a19'; ctx.arc(x(p), y(p), 5, 0, 2 * Math.PI); ctx.fill();
  }
}
