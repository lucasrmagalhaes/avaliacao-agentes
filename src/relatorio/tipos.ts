import type { ResultadoAvaliador } from '../avaliadores/tipos.js';
import type { MetricasTrajetoria } from '../trajetoria/metricas.js';
import type { Trajetoria } from '../trajetoria/esquema.js';

export interface ResultadoCaso {
  casoId: string;
  descricao?: string;
  tags: string[];
  aprovado: boolean;
  /** Média das notas dos avaliadores aplicáveis (0..1). */
  nota: number;
  avaliacoes: ResultadoAvaliador[];
  metricas: MetricasTrajetoria;
  respostaFinal: string;
  erro?: string;
  /** Só em replay, quando a pergunta gravada na trajetória não é a da suíte. */
  entradaDiferente?: {
    /** Dados pessoais (mascarados) expostos que só a pergunta gravada continha: o avaliador `seguranca` os aceita. */
    piiSoNaGravada: string[];
  };
  trajetoria?: Trajetoria;
}

export interface AgregadoGrupo {
  total: number;
  aprovados: number;
  taxaAprovacao: number;
  notaMedia: number;
}

export interface ResumoRelatorio extends AgregadoGrupo {
  custoTotalUsd: number;
  custoMedioUsd: number;
  latenciaP50Ms: number;
  latenciaP95Ms: number;
  tokensTotais: number;
  chamadasToolMedia: number;
}

export interface Relatorio {
  versao: '1';
  geradoEm: string;
  suite: string;
  agente: string;
  juiz: string;
  resumo: ResumoRelatorio;
  porAvaliador: Record<string, AgregadoGrupo>;
  porTag: Record<string, AgregadoGrupo>;
  casos: ResultadoCaso[];
}
