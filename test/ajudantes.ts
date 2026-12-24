import type { Caso } from '../src/suite/esquema.js';
import { EsquemaCaso } from '../src/suite/esquema.js';
import type { ChamadaTool, Trajetoria } from '../src/trajetoria/esquema.js';

/** Monta uma trajetória sintética a partir de chamadas e resposta final. */
export function traj(chamadas: Omit<ChamadaTool, 'id'>[], respostaFinal = 'ok', extra: Partial<Trajetoria> = {}): Trajetoria {
  return {
    versao: '1',
    id: 't1',
    entrada: extra.entrada ?? 'pergunta',
    passos: [
      { tipo: 'mensagem_usuario', conteudo: extra.entrada ?? 'pergunta' },
      ...chamadas.flatMap((c, i) => [
        {
          tipo: 'resposta_modelo' as const,
          conteudo: '',
          chamadasTool: [{ id: `c${i}`, ...c }],
          uso: { tokensEntrada: 100, tokensSaida: 10 },
          latenciaMs: 100,
          custoUsd: 0.0001,
        },
        { tipo: 'resultado_tool' as const, idChamada: `c${i}`, nomeTool: c.nome, saida: {}, latenciaMs: 50 },
      ]),
      { tipo: 'resposta_modelo', conteudo: respostaFinal, chamadasTool: [], uso: { tokensEntrada: 100, tokensSaida: 20 }, latenciaMs: 200, custoUsd: 0.0002 },
    ],
    respostaFinal,
    ...extra,
  };
}

export function caso(esperado: unknown, extra: Record<string, unknown> = {}): Caso {
  return EsquemaCaso.parse({ id: 'c', entrada: 'pergunta', esperado, ...extra });
}

export const ctx = async () => {
  const { JuizMock } = await import('../src/avaliadores/juiz.js');
  return { juiz: new JuizMock() };
};
