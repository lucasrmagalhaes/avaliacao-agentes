import { nomesToolsChamadas } from '../trajetoria/metricas.js';
import { atinge, type Avaliador } from './tipos.js';

/** Precisão, recall e F1 entre o conjunto de tools esperado e o chamado. */
export function prf1(esperadas: string[], chamadas: string[]) {
  const E = new Set(esperadas);
  const C = new Set(chamadas);
  if (E.size === 0 && C.size === 0) return { precisao: 1, recall: 1, f1: 1 };
  const vp = [...C].filter((t) => E.has(t)).length;
  const precisao = C.size ? vp / C.size : 0;
  const recall = E.size ? vp / E.size : 0;
  // Igual a 2PR/(P+R), mas com uma divisão só: não perde o empate com o limiar por ponto flutuante.
  const f1 = (2 * vp) / (E.size + C.size);
  return { precisao, recall, f1 };
}

export const avaliadorSelecaoTools: Avaliador = {
  nome: 'selecao_tools',
  descricao: 'Seleção de tools: precisão/recall/F1 do conjunto de tools chamadas',
  aplicavel: (c) => c.esperado.tools !== undefined,
  avaliar(t, caso) {
    const esperadas = caso.esperado.tools ?? [];
    const chamadas = nomesToolsChamadas(t);
    const { precisao, recall, f1 } = prf1(esperadas, chamadas);
    const limiar = caso.esperado.limiarF1 ?? 1;
    const faltando = esperadas.filter((e) => !chamadas.includes(e));
    const extras = [...new Set(chamadas)].filter((c) => !esperadas.includes(c));
    const det = [`F1=${f1.toFixed(2)} (P=${precisao.toFixed(2)}, R=${recall.toFixed(2)})`];
    if (faltando.length) det.push(`faltando: ${faltando.join(', ')}`);
    if (extras.length) det.push(`extras: ${extras.join(', ')}`);
    return { avaliador: this.nome, nota: f1, aprovado: atinge(f1, limiar), detalhes: det.join('; '), metricas: { precisao, recall, f1 } };
  },
};
