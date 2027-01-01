// Números aleatórios com semente, para os testes darem sempre o mesmo.
export function random(seed = 1) {
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  next.gauss = () => Math.sqrt(-2 * Math.log(next() + 1e-9)) * Math.cos(2 * Math.PI * next());
  return next;
}
