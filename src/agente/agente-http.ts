import { performance } from 'node:perf_hooks';
import { validarTrajetoria, type Trajetoria } from '../trajetoria/esquema.js';
import type { AmbienteAgente, Agente, OpcoesExecucao, Tool } from './tipos.js';

/**
 * Agente que já roda como serviço HTTP local. Envia `POST { entrada, casoId }` e espera
 * `{ respostaFinal, passos?, erro? }`, com os `passos` no formato da trajetória.
 * Só aceita o próprio computador: a entrada dos casos pode ter dados pessoais.
 */
export class AgenteHttp implements Agente {
  readonly nome: string;
  private readonly url: URL;

  constructor(url: string, nome?: string) {
    this.url = new URL(url);
    if (!/^https?:$/.test(this.url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(this.url.hostname)) {
      throw new Error('o agente HTTP precisa estar neste computador (http://127.0.0.1:PORTA/...)');
    }
    this.nome = nome ?? `http:${this.url.host}${this.url.pathname}`;
  }

  async executar(entrada: string, _tools: Tool[], opcoes: OpcoesExecucao = {}): Promise<Trajetoria> {
    const t0 = performance.now();
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entrada, casoId: opcoes.casoId }),
      redirect: 'error',
      signal: opcoes.sinal,
    });
    if (!res.ok) throw new Error(`o agente respondeu HTTP ${res.status}`);
    const corpo: unknown = await res.json().catch(() => {
      throw new Error('o agente não respondeu JSON válido');
    });
    const latenciaMs = performance.now() - t0;
    const r = (corpo ?? {}) as Record<string, unknown>;
    // Sem a resposta, seria um caso "vazio" em vez de um agente fora do contrato.
    if (typeof r.respostaFinal !== 'string') throw new Error('o agente respondeu sem o campo "respostaFinal"');
    const passos = r.passos ?? [{ tipo: 'resposta_modelo', conteudo: r.respostaFinal, latenciaMs }];
    return validarTrajetoria(
      { id: opcoes.id ?? `${this.nome}-${Date.now().toString(36)}`, casoId: opcoes.casoId, agente: this.nome, entrada, passos, respostaFinal: r.respostaFinal, erro: r.erro },
      'resposta do agente',
    );
  }
}

/** Ambiente para a CLI. As tools ficam vazias porque quem as executa é o serviço. */
export const ambienteHttp = (url: string): AmbienteAgente => ({ agente: new AgenteHttp(url), criarTools: () => [] });
