import type { ChamadaTool, Trajetoria } from './esquema.js';

export interface MetricasTrajetoria {
  passos: number;
  chamadasTool: number;
  tokensEntrada: number;
  tokensSaida: number;
  custoUsd: number;
  latenciaMs: number;
}

/** Todas as chamadas de tool da trajetória, na ordem em que ocorreram. */
export function chamadasDeTool(t: Trajetoria): ChamadaTool[] {
  return t.passos.flatMap((p) => (p.tipo === 'resposta_modelo' ? p.chamadasTool : []));
}

/** Nomes das tools chamadas, na ordem. */
export function nomesToolsChamadas(t: Trajetoria): string[] {
  return chamadasDeTool(t).map((c) => c.nome);
}

/** Totais agregados de uma trajetória. */
export function metricasDaTrajetoria(t: Trajetoria): MetricasTrajetoria {
  let tokensEntrada = 0;
  let tokensSaida = 0;
  let custoUsd = 0;
  let latenciaMs = 0;
  for (const p of t.passos) {
    if (p.tipo === 'resposta_modelo' && p.uso) {
      tokensEntrada += p.uso.tokensEntrada;
      tokensSaida += p.uso.tokensSaida;
    }
    custoUsd += p.custoUsd ?? 0;
    latenciaMs += p.latenciaMs ?? 0;
  }
  return {
    passos: t.passos.length,
    chamadasTool: chamadasDeTool(t).length,
    tokensEntrada,
    tokensSaida,
    custoUsd,
    latenciaMs,
  };
}
