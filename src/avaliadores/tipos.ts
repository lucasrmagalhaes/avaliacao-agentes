import type { Caso } from '../suite/esquema.js';
import type { Trajetoria } from '../trajetoria/esquema.js';
import type { Juiz } from './juiz.js';

export interface ResultadoAvaliador {
  avaliador: string;
  /** Nota normalizada entre 0 e 1. */
  nota: number;
  aprovado: boolean;
  detalhes: string;
  metricas?: Record<string, number>;
}

export interface ContextoAvaliacao {
  juiz: Juiz;
}

export interface Avaliador {
  nome: string;
  descricao: string;
  /** O avaliador só roda se o caso tiver as expectativas correspondentes. */
  aplicavel(caso: Caso): boolean;
  avaliar(trajetoria: Trajetoria, caso: Caso, ctx: ContextoAvaliacao): ResultadoAvaliador | Promise<ResultadoAvaliador>;
}

export const limitar = (v: number) => Math.max(0, Math.min(1, v));
