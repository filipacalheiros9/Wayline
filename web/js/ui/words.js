// Português dos nomes dos locais: "a Sala 1.2", "do Laboratório", "às Escadas".
export const article = (n) => {
  const w = n.split(' ')[0].toLowerCase();
  return /^(casas|escadas|salas)$/.test(w) ? 'as' : /^gabinetes$/.test(w) ? 'os' : /a$|ção$|dade$/.test(w) ? 'a' : 'o';
};
export const the = (n) => `${article(n)} ${n}`;
export const of = (n) => `d${article(n)} ${n}`;
export const at = (n) => `n${article(n)} ${n}`;
export const to = (n) => `${{ o: 'ao', a: 'à', os: 'aos', as: 'às' }[article(n)]} ${n}`;
export const many = (n) => article(n).length > 1;
export const cap = (t) => t[0].toUpperCase() + t.slice(1);
export const count = (k, one, more) => `${k} ${k === 1 ? one : more}`;
// Sem acentos nem maiúsculas, para procurar
export const plain = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
