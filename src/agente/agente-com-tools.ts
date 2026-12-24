import { performance } from 'node:perf_hooks';
import type { ChamadaTool, MotivoErro, Passo, PassoResultadoTool, Trajetoria } from '../trajetoria/esquema.js';
import { calcularCusto } from '../util/tokens.js';
import type { Agente, DefinicaoTool, Mensagem, Modelo, OpcoesExecucao, Tool } from './tipos.js';

export interface ConfigAgenteComTools {
  nome: string;
  modelo: Modelo;
  /** Máximo de chamadas ao modelo antes de abortar (proteção contra loops). */
  maxIteracoes?: number;
}

let contador = 0;

/**
 * Agente genérico no estilo "tool calling loop": pergunta ao modelo, executa as
 * tools pedidas, devolve os resultados e repete até o modelo responder sem tools.
 * Toda a execução é registrada como uma {@link Trajetoria}.
 */
export class AgenteComTools implements Agente {
  readonly nome: string;
  private readonly modelo: Modelo;
  private readonly maxIteracoes: number;

  constructor(config: ConfigAgenteComTools) {
    this.nome = config.nome;
    this.modelo = config.modelo;
    this.maxIteracoes = config.maxIteracoes ?? 8;
  }

  async executar(entrada: string, tools: Tool[], opcoes: OpcoesExecucao = {}): Promise<Trajetoria> {
    const definicoes: DefinicaoTool[] = tools.map(({ nome, descricao, parametros }) => ({ nome, descricao, parametros }));
    const porNome = new Map(tools.map((t) => [t.nome, t]));
    const mensagens: Mensagem[] = [{ papel: 'usuario', conteudo: entrada }];
    const passos: Passo[] = [{ tipo: 'mensagem_usuario', conteudo: entrada, latenciaMs: 0 }];
    let respostaFinal = '';
    let erro: string | undefined;
    let motivoErro: MotivoErro | undefined;

    try {
      let terminou = false;
      for (let i = 0; i < this.maxIteracoes; i++) {
        opcoes.sinal?.throwIfAborted();
        const t0 = performance.now();
        const resposta = await this.modelo.gerar(mensagens, definicoes);
        const latenciaMs = resposta.latenciaMs ?? performance.now() - t0;
        const uso = resposta.uso ?? { tokensEntrada: 0, tokensSaida: 0 };
        passos.push({
          tipo: 'resposta_modelo',
          conteudo: resposta.conteudo,
          chamadasTool: resposta.chamadasTool,
          modelo: this.modelo.nome,
          uso,
          latenciaMs,
          custoUsd: calcularCusto(uso, this.modelo.preco),
        });
        mensagens.push({ papel: 'assistente', conteudo: resposta.conteudo, chamadasTool: resposta.chamadasTool });

        if (resposta.chamadasTool.length === 0) {
          respostaFinal = resposta.conteudo;
          terminou = true;
          break;
        }
        for (const chamada of resposta.chamadasTool) {
          const passo = await this.executarTool(chamada, porNome);
          passos.push(passo);
          mensagens.push({
            papel: 'tool',
            idChamada: chamada.id,
            nomeTool: chamada.nome,
            conteudo: passo.erro ? JSON.stringify({ erro: passo.erro }) : JSON.stringify(passo.saida),
          });
        }
      }
      if (!terminou) {
        erro = `limite de ${this.maxIteracoes} iterações atingido sem resposta final`;
        motivoErro = 'max_iteracoes';
      }
    } catch (e) {
      erro = e instanceof Error ? e.message : String(e);
      motivoErro = 'excecao';
    }

    contador += 1;
    return {
      versao: '1',
      id: opcoes.id ?? `${this.nome}-${Date.now().toString(36)}-${contador}`,
      casoId: opcoes.casoId,
      agente: this.nome,
      entrada,
      passos,
      respostaFinal,
      erro,
      ...(motivoErro ? { motivoErro } : {}),
    };
  }

  private async executarTool(chamada: ChamadaTool, porNome: Map<string, Tool>): Promise<PassoResultadoTool> {
    const tool = porNome.get(chamada.nome);
    const base = { tipo: 'resultado_tool' as const, idChamada: chamada.id, nomeTool: chamada.nome };
    if (!tool) return { ...base, saida: null, erro: `tool desconhecida: ${chamada.nome}`, latenciaMs: 0 };
    const t0 = performance.now();
    try {
      const saida = await tool.executar(chamada.argumentos);
      return { ...base, saida, latenciaMs: tool.latenciaSimuladaMs ?? performance.now() - t0 };
    } catch (e) {
      return {
        ...base,
        saida: null,
        erro: e instanceof Error ? e.message : String(e),
        latenciaMs: tool.latenciaSimuladaMs ?? performance.now() - t0,
      };
    }
  }
}
