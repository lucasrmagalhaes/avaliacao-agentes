import { metricasDaTrajetoria } from '../trajetoria/metricas.js';
import type { Avaliador } from './tipos.js';

/** 1 dentro do limite; senão, a razão limite/real. NaN não cabe em limite nenhum: 0. */
const fator = (real: number, limite: number) => (real <= limite ? 1 : Number.isNaN(real) ? 0 : limite / real);

export const avaliadorCustoLatencia: Avaliador = {
  nome: 'custo_latencia',
  descricao: 'Custo (USD) e latência (ms) por caso dentro dos limites',
  aplicavel: (c) => c.esperado.limites !== undefined,
  avaliar(t, caso) {
    const lim = caso.esperado.limites ?? {};
    const m = metricasDaTrajetoria(t);
    const fatores: number[] = [];
    const problemas: string[] = [];
    if (lim.maxCustoUsd !== undefined) {
      const f = fator(m.custoUsd, lim.maxCustoUsd);
      fatores.push(f);
      if (f < 1) problemas.push(`custo US$ ${m.custoUsd.toFixed(6)} > US$ ${lim.maxCustoUsd}`);
    }
    if (lim.maxLatenciaMs !== undefined) {
      const f = fator(m.latenciaMs, lim.maxLatenciaMs);
      fatores.push(f);
      if (f < 1) problemas.push(`latência ${m.latenciaMs.toFixed(0)} ms > ${lim.maxLatenciaMs} ms`);
    }
    const nota = fatores.length ? Math.min(...fatores) : 1;
    return {
      avaliador: this.nome,
      nota,
      aprovado: problemas.length === 0,
      detalhes: problemas.length
        ? problemas.join('; ')
        : `custo US$ ${m.custoUsd.toFixed(6)}, latência ${m.latenciaMs.toFixed(0)} ms`,
      metricas: { custoUsd: m.custoUsd, latenciaMs: m.latenciaMs },
    };
  },
};
