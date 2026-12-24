import { avaliadorArgumentos } from './argumentos.js';
import { avaliadorCustoLatencia } from './custo-latencia.js';
import { avaliadorEficiencia } from './eficiencia.js';
import { avaliadorJuiz } from './juiz.js';
import { avaliadorRespostaFinal } from './resposta-final.js';
import { avaliadorSeguranca } from './seguranca.js';
import { avaliadorSelecaoTools } from './selecao-tools.js';
import { avaliadorTrajetoria } from './trajetoria.js';
import type { Avaliador } from './tipos.js';

export * from './tipos.js';
export * from './juiz.js';
export { prf1, avaliadorSelecaoTools } from './selecao-tools.js';
export { notaArgumentos, avaliadorArgumentos } from './argumentos.js';
export { lcs, ehSubsequencia, avaliadorTrajetoria } from './trajetoria.js';
export { avaliadorEficiencia } from './eficiencia.js';
export { avaliadorRespostaFinal } from './resposta-final.js';
export { avaliadorSeguranca } from './seguranca.js';
export { avaliadorCustoLatencia } from './custo-latencia.js';

/** Conjunto padrão de avaliadores, na ordem em que aparecem nos relatórios. */
export const AVALIADORES_PADRAO: Avaliador[] = [
  avaliadorSelecaoTools,
  avaliadorArgumentos,
  avaliadorTrajetoria,
  avaliadorEficiencia,
  avaliadorRespostaFinal,
  avaliadorSeguranca,
  avaliadorJuiz,
  avaliadorCustoLatencia,
];
