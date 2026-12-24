import type { ChamadaTool, Trajetoria, Uso } from '../trajetoria/esquema.js';

export interface ParametroTool {
  tipo: 'string' | 'number' | 'boolean' | 'object' | 'array';
  descricao: string;
  obrigatorio?: boolean;
}

/** Descrição de uma tool que o modelo enxerga. */
export interface DefinicaoTool {
  nome: string;
  descricao: string;
  parametros: Record<string, ParametroTool>;
}

/** Tool executável pelo agente. */
export interface Tool extends DefinicaoTool {
  executar(argumentos: Record<string, unknown>): Promise<unknown> | unknown;
  /** Latência simulada (ms) — usada em demos determinísticas no lugar do tempo real. */
  latenciaSimuladaMs?: number;
}

export interface OpcoesExecucao {
  /** Identificador da trajetória gerada. */
  id?: string;
  casoId?: string;
  sinal?: AbortSignal;
}

/**
 * Contrato mínimo de um agente avaliável: recebe a entrada do usuário e as
 * tools disponíveis e devolve a trajetória completa da execução.
 */
export interface Agente {
  nome: string;
  executar(entrada: string, tools: Tool[], opcoes?: OpcoesExecucao): Promise<Trajetoria>;
}

/** Mensagem trocada com o modelo. */
export type Mensagem =
  | { papel: 'usuario'; conteudo: string }
  | { papel: 'assistente'; conteudo: string; chamadasTool: ChamadaTool[] }
  | { papel: 'tool'; idChamada: string; nomeTool: string; conteudo: string };

export interface RespostaModelo {
  conteudo: string;
  chamadasTool: ChamadaTool[];
  uso?: Uso;
  /** Latência informada pelo provedor (ou simulada). Se ausente, mede-se o tempo real. */
  latenciaMs?: number;
}

export interface PrecoModelo {
  /** USD por 1 milhão de tokens de entrada. */
  entradaPorMilhao: number;
  /** USD por 1 milhão de tokens de saída. */
  saidaPorMilhao: number;
}

/** Provedor de modelo de linguagem (real ou mock). */
export interface Modelo {
  nome: string;
  preco?: PrecoModelo;
  gerar(mensagens: Mensagem[], tools: DefinicaoTool[]): Promise<RespostaModelo>;
}

/** Agente + fábrica de tools (chamada uma vez por caso, isolando estado entre execuções). */
export interface AmbienteAgente {
  agente: Agente;
  criarTools: () => Tool[];
}
