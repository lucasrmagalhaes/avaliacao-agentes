import { z } from 'zod';

/** Uso de tokens de uma chamada ao modelo. */
export const EsquemaUso = z.object({
  tokensEntrada: z.number().int().nonnegative(),
  tokensSaida: z.number().int().nonnegative(),
});

/** Uma chamada de tool pedida pelo modelo. */
export const EsquemaChamadaTool = z.object({
  id: z.string().min(1),
  nome: z.string().min(1),
  argumentos: z.record(z.string(), z.unknown()).default({}),
});

const camposComuns = {
  /** Latência do passo em milissegundos. */
  latenciaMs: z.number().nonnegative().optional(),
  /** Custo do passo em dólares (USD). */
  custoUsd: z.number().nonnegative().optional(),
  /** Instante ISO-8601 em que o passo começou (opcional). */
  inicio: z.string().optional(),
};

export const EsquemaPassoMensagemUsuario = z.object({
  tipo: z.literal('mensagem_usuario'),
  conteudo: z.string(),
  ...camposComuns,
});

export const EsquemaPassoRespostaModelo = z.object({
  tipo: z.literal('resposta_modelo'),
  conteudo: z.string().default(''),
  chamadasTool: z.array(EsquemaChamadaTool).default([]),
  modelo: z.string().optional(),
  uso: EsquemaUso.optional(),
  ...camposComuns,
});

export const EsquemaPassoResultadoTool = z.object({
  tipo: z.literal('resultado_tool'),
  idChamada: z.string(),
  nomeTool: z.string(),
  saida: z.unknown(),
  erro: z.string().optional(),
  ...camposComuns,
});

export const EsquemaPasso = z.discriminatedUnion('tipo', [
  EsquemaPassoMensagemUsuario,
  EsquemaPassoRespostaModelo,
  EsquemaPassoResultadoTool,
]);

/** Por que a execução terminou com erro. */
export const EsquemaMotivoErro = z.enum(['timeout', 'max_iteracoes', 'excecao', 'sem_trajetoria']);
export type MotivoErro = z.infer<typeof EsquemaMotivoErro>;

/** Trajetória (trace) completa de uma execução de agente. */
export const EsquemaTrajetoria = z.object({
  versao: z.literal('1').default('1'),
  id: z.string().min(1),
  casoId: z.string().optional(),
  agente: z.string().optional(),
  entrada: z.string(),
  passos: z.array(EsquemaPasso),
  respostaFinal: z.string().default(''),
  erro: z.string().optional(),
  /** Motivo estruturado do erro (evita diagnosticar pela mensagem). */
  motivoErro: EsquemaMotivoErro.optional(),
  metadados: z.record(z.string(), z.unknown()).optional(),
});

export type Uso = z.infer<typeof EsquemaUso>;
export type ChamadaTool = z.infer<typeof EsquemaChamadaTool>;
export type Passo = z.infer<typeof EsquemaPasso>;
export type PassoRespostaModelo = z.infer<typeof EsquemaPassoRespostaModelo>;
export type PassoResultadoTool = z.infer<typeof EsquemaPassoResultadoTool>;
export type Trajetoria = z.infer<typeof EsquemaTrajetoria>;
/** Forma aceita na entrada (campos com default são opcionais). */
export type TrajetoriaEntrada = z.input<typeof EsquemaTrajetoria>;

/** Valida e normaliza uma trajetória, lançando erro legível em pt-BR. */
export function validarTrajetoria(dado: unknown, origem = 'trajetória'): Trajetoria {
  const r = EsquemaTrajetoria.safeParse(dado);
  if (!r.success) {
    const problemas = r.error.issues
      .map((i) => `  - ${i.path.join('.') || '(raiz)'}: ${i.message}`)
      .join('\n');
    throw new Error(`${origem} inválida:\n${problemas}`);
  }
  return r.data;
}
