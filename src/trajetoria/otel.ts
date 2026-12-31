/**
 * Conversão de spans OpenTelemetry (convenções semânticas GenAI) para trajetórias.
 *
 * Suporta dois formatos de entrada:
 *  - OTLP/JSON: `{ resourceSpans: [{ scopeSpans: [{ spans: [...] }] }] }`
 *    com atributos no formato `[{ key, value: { stringValue | intValue | ... } }]`;
 *  - lista simples: `{ spans: [...] }` ou `[...]` com `attributes` como objeto chave→valor.
 *
 * Atributos usados: gen_ai.operation.name (chat | execute_tool | invoke_agent),
 * gen_ai.request.model, gen_ai.usage.input_tokens, gen_ai.usage.output_tokens,
 * gen_ai.input.messages, gen_ai.output.messages, gen_ai.tool.name,
 * gen_ai.tool.call.id, gen_ai.tool.call.arguments, gen_ai.tool.call.result,
 * gen_ai.agent.name.
 */
import type { ChamadaTool, Passo, PassoRespostaModelo, Trajetoria } from './esquema.js';

interface SpanNormalizado {
  traceId: string;
  spanId: string;
  nome: string;
  inicioNs: bigint;
  fimNs: bigint;
  atributos: Record<string, unknown>;
  /** Erro do span (status ERROR ou atributo error.type). */
  erro?: string;
}

type Obj = Record<string, unknown>;
const ehObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Heurística: o dado parece um export de spans OTel? */
export function ehOtel(dado: unknown): boolean {
  if (ehObj(dado) && Array.isArray(dado.resourceSpans)) return true;
  const lista = ehObj(dado) && Array.isArray(dado.spans) ? dado.spans : Array.isArray(dado) ? dado : null;
  return !!lista && lista.length > 0 && lista.every((s) => ehObj(s) && 'traceId' in s && 'attributes' in s);
}

function valorOtlp(v: unknown): unknown {
  if (!ehObj(v)) return v;
  if ('stringValue' in v) return v.stringValue;
  if ('intValue' in v) return Number(v.intValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('boolValue' in v) return Boolean(v.boolValue);
  if ('arrayValue' in v && ehObj(v.arrayValue)) {
    const vals = Array.isArray(v.arrayValue.values) ? v.arrayValue.values : [];
    return vals.map(valorOtlp);
  }
  return undefined;
}

function normalizarAtributos(a: unknown): Obj {
  if (Array.isArray(a)) {
    const out: Obj = {};
    for (const kv of a) if (ehObj(kv) && typeof kv.key === 'string') out[kv.key] = valorOtlp(kv.value);
    return out;
  }
  return ehObj(a) ? a : {};
}

const paraBigInt = (v: unknown): bigint => {
  try {
    return BigInt(String(v ?? 0));
  } catch {
    return 0n;
  }
};

function erroDoSpan(s: Obj, atributos: Obj): string | undefined {
  const status = ehObj(s.status) ? s.status : {};
  const tipo = typeof atributos['error.type'] === 'string' ? atributos['error.type'] : '';
  const falhou = [2, '2', 'ERROR', 'STATUS_CODE_ERROR'].includes(status.code as string | number);
  if (!falhou && !tipo) return undefined;
  return (typeof status.message === 'string' && status.message) || tipo || 'span do agente terminou com erro';
}

function coletarSpans(dado: unknown): SpanNormalizado[] {
  let brutos: unknown[] = [];
  if (ehObj(dado) && Array.isArray(dado.resourceSpans)) {
    for (const rs of dado.resourceSpans) {
      if (!ehObj(rs) || !Array.isArray(rs.scopeSpans)) continue;
      for (const ss of rs.scopeSpans) if (ehObj(ss) && Array.isArray(ss.spans)) brutos.push(...ss.spans);
    }
  } else if (ehObj(dado) && Array.isArray(dado.spans)) brutos = dado.spans;
  else if (Array.isArray(dado)) brutos = dado;

  return brutos.filter(ehObj).map((s) => {
    const atributos = normalizarAtributos(s.attributes);
    return {
      traceId: String(s.traceId ?? 'sem-trace'),
      spanId: String(s.spanId ?? ''),
      nome: String(s.name ?? ''),
      inicioNs: paraBigInt(s.startTimeUnixNano),
      fimNs: paraBigInt(s.endTimeUnixNano),
      atributos,
      erro: erroDoSpan(s, atributos),
    };
  });
}

function jsonTalvez(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

interface Parte {
  type?: string;
  content?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function partesDeMensagens(v: unknown, papel?: string): Parte[] {
  const msgs = jsonTalvez(v);
  if (!Array.isArray(msgs)) return [];
  return msgs
    .filter((m): m is Obj => ehObj(m) && (!papel || m.role === papel))
    .flatMap((m) => (Array.isArray(m.parts) ? (m.parts as Parte[]) : typeof m.content === 'string' ? [{ type: 'text', content: m.content }] : []));
}

const textoDe = (partes: Parte[]) =>
  partes
    .filter((p) => p.type === 'text' && typeof p.content === 'string')
    .map((p) => p.content as string)
    .join('\n');

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const argsObj = (v: unknown): Record<string, unknown> => {
  const j = jsonTalvez(v);
  return ehObj(j) ? j : {};
};

/** Converte spans OTel GenAI em trajetórias (uma por traceId). */
export function otelParaTrajetorias(dado: unknown): Trajetoria[] {
  const porTrace = new Map<string, SpanNormalizado[]>();
  for (const s of coletarSpans(dado)) {
    const lista = porTrace.get(s.traceId) ?? [];
    lista.push(s);
    porTrace.set(s.traceId, lista);
  }

  const trajetorias: Trajetoria[] = [];
  for (const [traceId, spans] of porTrace) {
    spans.sort((a, b) => (a.inicioNs < b.inicioNs ? -1 : a.inicioNs > b.inicioNs ? 1 : 0));
    const passos: Passo[] = [];
    let entrada = '';
    let agente: string | undefined;
    let casoId: string | undefined;
    let ultimaResposta: PassoRespostaModelo | undefined;
    let respostaFinal = '';
    let erro: string | undefined;

    for (const s of spans) {
      const a = s.atributos;
      const op = String(a['gen_ai.operation.name'] ?? '');
      const latenciaMs = Number(s.fimNs - s.inicioNs) / 1e6;
      if (typeof a['avaliar.caso_id'] === 'string') casoId = a['avaliar.caso_id'];

      if (op === 'invoke_agent') {
        if (typeof a['gen_ai.agent.name'] === 'string') agente = a['gen_ai.agent.name'];
        erro ??= s.erro;
        continue;
      }
      if (op === 'chat' || op === 'text_completion' || op === 'generate_content') {
        if (!entrada) {
          entrada = textoDe(partesDeMensagens(a['gen_ai.input.messages'], 'user'));
          if (entrada) passos.push({ tipo: 'mensagem_usuario', conteudo: entrada });
        }
        const saida = partesDeMensagens(a['gen_ai.output.messages']);
        const chamadas: ChamadaTool[] = saida
          .filter((p) => p.type === 'tool_call')
          .map((p, i) => ({ id: String(p.id ?? `${s.spanId}-${i}`), nome: String(p.name ?? ''), argumentos: argsObj(p.arguments) }));
        const conteudo = textoDe(saida);
        const passo: PassoRespostaModelo = {
          tipo: 'resposta_modelo',
          conteudo,
          chamadasTool: chamadas,
          modelo: String(a['gen_ai.response.model'] ?? a['gen_ai.request.model'] ?? '') || undefined,
          uso: { tokensEntrada: num(a['gen_ai.usage.input_tokens']), tokensSaida: num(a['gen_ai.usage.output_tokens']) },
          latenciaMs,
        };
        passos.push(passo);
        ultimaResposta = passo;
        if (conteudo) respostaFinal = conteudo;
        continue;
      }
      if (op === 'execute_tool') {
        const nome = String(a['gen_ai.tool.name'] ?? s.nome);
        const id = String(a['gen_ai.tool.call.id'] ?? s.spanId);
        // Se o span de chat não trouxe a chamada, registra-a na última resposta do modelo.
        const jaRegistrada = passos.some((p) => p.tipo === 'resposta_modelo' && p.chamadasTool.some((c) => c.id === id));
        if (!jaRegistrada) {
          const chamada = { id, nome, argumentos: argsObj(a['gen_ai.tool.call.arguments']) };
          if (ultimaResposta) ultimaResposta.chamadasTool.push(chamada);
          else {
            ultimaResposta = { tipo: 'resposta_modelo', conteudo: '', chamadasTool: [chamada] };
            passos.push(ultimaResposta);
          }
        }
        passos.push({
          tipo: 'resultado_tool',
          idChamada: id,
          nomeTool: nome,
          saida: jsonTalvez(a['gen_ai.tool.call.result']),
          erro: typeof a['error.type'] === 'string' ? a['error.type'] : undefined,
          latenciaMs,
        });
      }
    }

    trajetorias.push({
      versao: '1',
      id: traceId,
      casoId,
      agente,
      entrada,
      passos,
      respostaFinal,
      ...(erro ? { erro, motivoErro: 'excecao' as const } : {}),
      metadados: { origem: 'otel-genai' },
    });
  }
  return trajetorias;
}
