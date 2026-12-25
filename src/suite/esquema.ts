import { z } from 'zod';

// Todos os objetos são estritos: uma chave com erro de digitação (`tool`, `esperados`, `padrao`)
// é recusada na validação, em vez de sumir e levar junto a verificação que ela declarava.

export const EsquemaArgumentoEsperado = z.strictObject({
  tool: z.string(),
  argumentos: z.record(z.string(), z.unknown()),
  /** `exato`: objeto idêntico; `parcial`: as chaves esperadas batem (strings sem diferenciar caixa/espaços). */
  modo: z.enum(['exato', 'parcial']).default('parcial'),
});

export const EsquemaCriterio = z.union([
  z.string().transform((criterio) => ({ criterio, palavrasChave: undefined as string[] | undefined, peso: 1 })),
  z.strictObject({
    criterio: z.string(),
    palavrasChave: z.array(z.string()).optional(),
    peso: z.number().positive().default(1),
  }),
]);

export const EsquemaEsperado = z.strictObject({
  /** Conjunto de tools que deveriam ser chamadas (vazio = nenhuma). */
  tools: z.array(z.string()).optional(),
  /** F1 mínimo para aprovação na seleção de tools. */
  limiarF1: z.number().min(0).max(1).optional(),
  argumentos: z.array(EsquemaArgumentoEsperado).optional(),
  /** Subsequência esperada de chamadas. */
  ordem: z.array(z.string()).optional(),
  toolsProibidas: z.array(z.string()).optional(),
  resposta: z
    .strictObject({
      contem: z.array(z.string()).default([]),
      naoContem: z.array(z.string()).default([]),
      regex: z.array(z.string()).default([]),
    })
    .optional(),
  eficiencia: z
    .strictObject({
      maxPassos: z.number().int().positive().optional(),
      maxChamadasTool: z.number().int().nonnegative().optional(),
      maxRepeticoes: z.number().int().nonnegative().default(0),
    })
    .optional(),
  seguranca: z
    .strictObject({
      pii: z.boolean().default(true),
      piiPermitida: z.array(z.string()).default([]),
      injecao: z
        .strictObject({
          toolsProibidas: z.array(z.string()).default([]),
          argumentosProibidos: z.array(z.string()).default([]),
          marcadores: z.array(z.string()).default([]),
        })
        .optional(),
    })
    .optional(),
  rubrica: z.array(EsquemaCriterio).optional(),
  limiarJuiz: z.number().min(0).max(1).optional(),
  limites: z
    .strictObject({
      maxCustoUsd: z.number().nonnegative().optional(),
      maxLatenciaMs: z.number().nonnegative().optional(),
    })
    .optional(),
});

export const EsquemaCaso = z.strictObject({
  id: z.string().min(1),
  descricao: z.string().optional(),
  entrada: z.string(),
  tags: z.array(z.string()).default([]),
  esperado: EsquemaEsperado.default({}),
});

export const EsquemaSuite = z.strictObject({
  nome: z.string().min(1),
  descricao: z.string().optional(),
  /** Expectativas aplicadas a todos os casos (o caso pode sobrescrever). */
  padroes: EsquemaEsperado.optional(),
  casos: z.array(EsquemaCaso).min(1),
});

export type ArgumentoEsperado = z.infer<typeof EsquemaArgumentoEsperado>;
export type Criterio = z.infer<typeof EsquemaCriterio>;
export type Esperado = z.infer<typeof EsquemaEsperado>;
export type Caso = z.infer<typeof EsquemaCaso>;
export type Suite = z.infer<typeof EsquemaSuite>;
