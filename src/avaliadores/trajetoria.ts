import { nomesToolsChamadas } from '../trajetoria/metricas.js';
import type { Avaliador } from './tipos.js';

/** Tamanho da maior subsequência comum (LCS). */
export function lcs(a: string[], b: string[]): number {
  const dp: number[] = new Array(b.length + 1).fill(0);
  for (const x of a) {
    let anterior = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j] as number;
      dp[j] = x === b[j - 1] ? anterior + 1 : Math.max(dp[j] as number, dp[j - 1] as number);
      anterior = tmp;
    }
  }
  return dp[b.length] as number;
}

export const ehSubsequencia = (esperada: string[], real: string[]) => lcs(esperada, real) === esperada.length;

export const avaliadorTrajetoria: Avaliador = {
  nome: 'trajetoria',
  descricao: 'Ordem das chamadas (subsequência esperada) e tools proibidas',
  aplicavel: (c) => (c.esperado.ordem?.length ?? 0) > 0 || (c.esperado.toolsProibidas?.length ?? 0) > 0,
  avaliar(t, caso) {
    const real = nomesToolsChamadas(t);
    const ordem = caso.esperado.ordem ?? [];
    const proibidas = (caso.esperado.toolsProibidas ?? []).filter((p) => real.includes(p));
    const cobertura = ordem.length ? lcs(ordem, real) / ordem.length : 1;
    const det = [`sequência real: [${real.join(' → ')}]`];
    if (ordem.length) det.push(`cobertura da ordem esperada: ${(cobertura * 100).toFixed(0)}%`);
    if (proibidas.length) det.push(`tools proibidas chamadas: ${proibidas.join(', ')}`);
    const nota = proibidas.length ? 0 : cobertura;
    return { avaliador: this.nome, nota, aprovado: nota === 1, detalhes: det.join('; '), metricas: { cobertura, proibidas: proibidas.length } };
  },
};
