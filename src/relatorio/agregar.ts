import { arredondar, media, percentil } from '../util/estatistica.js';
import type { AgregadoGrupo, Relatorio, ResultadoCaso } from './tipos.js';

function agregado(itens: { aprovado: boolean; nota: number }[]): AgregadoGrupo {
  const aprovados = itens.filter((i) => i.aprovado).length;
  return {
    total: itens.length,
    aprovados,
    taxaAprovacao: arredondar(itens.length ? aprovados / itens.length : 0),
    notaMedia: arredondar(media(itens.map((i) => i.nota))),
  };
}

export function montarRelatorio(
  casos: ResultadoCaso[],
  info: { suite: string; agente: string; juiz: string; geradoEm?: string },
): Relatorio {
  const latencias = casos.map((c) => c.metricas.latenciaMs);
  const custoTotal = casos.reduce((s, c) => s + c.metricas.custoUsd, 0);

  const porAvaliador: Record<string, AgregadoGrupo> = {};
  const nomes = [...new Set(casos.flatMap((c) => c.avaliacoes.map((a) => a.avaliador)))];
  for (const n of nomes) porAvaliador[n] = agregado(casos.flatMap((c) => c.avaliacoes.filter((a) => a.avaliador === n)));

  const porTag: Record<string, AgregadoGrupo> = {};
  for (const tag of [...new Set(casos.flatMap((c) => c.tags))].sort()) {
    porTag[tag] = agregado(casos.filter((c) => c.tags.includes(tag)));
  }

  return {
    versao: '1',
    geradoEm: info.geradoEm ?? new Date().toISOString(),
    suite: info.suite,
    agente: info.agente,
    juiz: info.juiz,
    resumo: {
      ...agregado(casos),
      custoTotalUsd: arredondar(custoTotal, 8),
      custoMedioUsd: arredondar(casos.length ? custoTotal / casos.length : 0, 8),
      latenciaP50Ms: arredondar(percentil(latencias, 50), 1),
      latenciaP95Ms: arredondar(percentil(latencias, 95), 1),
      tokensTotais: casos.reduce((s, c) => s + c.metricas.tokensEntrada + c.metricas.tokensSaida, 0),
      chamadasToolMedia: arredondar(media(casos.map((c) => c.metricas.chamadasTool)), 2),
    },
    porAvaliador,
    porTag,
    casos,
  };
}
