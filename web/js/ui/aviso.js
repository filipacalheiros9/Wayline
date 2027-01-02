// Avisos por cima da câmara, iguais na gestão e no visitante. Só há dois tipos de mensagem:
//   instrução  o que fazer neste passo: título branco, em baixo; não muda enquanto o passo é o mesmo
//   aviso      há algo a corrigir agora: cartão vermelho com o triângulo. Em grande o que fazer, em pequeno porquê
import { ICON } from './icons.js';

export const WARN = {
  fast: ['Roda mais devagar', 'As fotos estão a sair tremidas'],
  blur: ['Vai mais devagar', 'As fotos estão a sair tremidas'],
  low: ['Levanta o telemóvel', 'Só vejo chão'],
  dark: ['Acende a luz', 'Está escuro demais para as fotos'],
  plain: ['Aponta para portas e cartazes', 'As fotos estão pouco nítidas'],
  unseen: ['Procura mais luz', 'A câmara não vê bem o espaço'],
  turned: ['Dá a volta outra vez', 'A câmara desacertou-se'],
  plainwalls: ['Aponta para móveis', 'Aqui há pouco para a câmara se guiar'],
  lost: ['O AR perdeu-se', 'O que fizeste está guardado'],
  unsure: ['Aponta em frente', 'Ainda não confirmei onde estás'],
};
// text: [o que fazer, porquê], ou nada
export const warning = (text) => (text ? `<div class="aviso" role="alert"><span>${ICON.warn}</span><div><b>${text[0]}</b><small>${text[1]}</small></div></div>` : '');
