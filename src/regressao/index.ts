import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { media, percentil } from '../util/estatistica.js';
import { montarRelatorio } from '../relatorio/agregar.js';
import type { Relatorio, ResultadoCaso } from '../relatorio/tipos.js';

/** Dados de um caso guardados no baseline para permitir recalcular métricas de um subconjunto. */
export interface DetalheCasoBaseline {
  tags: string[];
  nota: number;
  custoUsd: number;
  latenciaMs: number;
  /** Nota e aprovação de cada avaliador aplicado ao caso. */
  avaliacoes: Record<string, { nota: number; aprovado: boolean }>;
}

/** Fotografia das métricas de um relatório, salva como baseline versionado. */
export interface Baseline {
  versao: '1';
  tipo: 'baseline';
  suite: string;
  agente: string;
  /** Juiz usado ao gerar o baseline (ausente em baselines antigos). */
  juiz?: string;
  criadoEm: string;
  metricas: {
    taxaAprovacao: number;
    notaMedia: number;
    custoMedioUsd: number;
    latenciaP95Ms: number;
    porAvaliador: Record<string, number>;
    porTag: Record<string, number>;
  };
  /** Situação de cada caso (aprovado ou não). */
  casos: Record<string, boolean>;
  /** Detalhes por caso (opcional; permite filtrar o baseline por tags/casos). */
  detalhesCasos?: Record<string, DetalheCasoBaseline>;
}

const numeroNaoNegativo = z.number().finite().nonnegative();

const EsquemaBaseline = z.object({
  versao: z.literal('1'),
  tipo: z.literal('baseline'),
  suite: z.string(),
  agente: z.string(),
  juiz: z.string().optional(),
  criadoEm: z.string(),
  metricas: z.object({
    taxaAprovacao: numeroNaoNegativo,
    notaMedia: numeroNaoNegativo,
    custoMedioUsd: numeroNaoNegativo,
    latenciaP95Ms: numeroNaoNegativo,
    porAvaliador: z.record(z.string(), numeroNaoNegativo),
    porTag: z.record(z.string(), numeroNaoNegativo),
  }),
  casos: z.record(z.string(), z.boolean()),
  detalhesCasos: z
    .record(
      z.string(),
      z.object({
        tags: z.array(z.string()),
        nota: numeroNaoNegativo,
        custoUsd: numeroNaoNegativo,
        latenciaMs: numeroNaoNegativo,
        avaliacoes: z.record(z.string(), z.object({ nota: numeroNaoNegativo, aprovado: z.boolean() })),
      }),
    )
    .optional(),
});

/** Forma mínima de um relatório aceita como baseline (o restante é ignorado). */
const EsquemaRelatorioMinimo = z.object({
  geradoEm: z.string(),
  suite: z.string(),
  agente: z.string(),
  juiz: z.string(),
  resumo: z.object({ taxaAprovacao: numeroNaoNegativo, notaMedia: numeroNaoNegativo, custoMedioUsd: numeroNaoNegativo, latenciaP95Ms: numeroNaoNegativo }),
  porAvaliador: z.record(z.string(), z.object({ notaMedia: z.number() })),
  porTag: z.record(z.string(), z.object({ taxaAprovacao: z.number() })),
  casos: z.array(
    z.object({
      casoId: z.string(),
      aprovado: z.boolean(),
      nota: z.number(),
      tags: z.array(z.string()),
      avaliacoes: z.array(z.object({ avaliador: z.string(), nota: z.number(), aprovado: z.boolean() })),
      metricas: z.object({ custoUsd: numeroNaoNegativo, latenciaMs: numeroNaoNegativo }),
    }),
  ),
});

export interface Tolerancias {
  /** Queda absoluta aceitável em taxas de aprovação (0..1). */
  taxa: number;
  /** Queda absoluta aceitável em notas médias (0..1). */
  nota: number;
  /** Aumento relativo aceitável no custo médio (0.2 = +20%). */
  custoRelativo: number;
  /** Aumento relativo aceitável na latência p95. */
  latenciaRelativa: number;
  /** Quantos casos podem passar de aprovado → reprovado. */
  casosRegredidos: number;
  /**
   * Se `true`, casos, avaliadores e tags do baseline ausentes na execução atual
   * não reprovam o gate (apenas são listados). Padrão: `false` (reprova).
   */
  permitirRemovidos: boolean;
}

export const TOLERANCIAS_PADRAO: Tolerancias = {
  taxa: 0.05,
  nota: 0.02,
  custoRelativo: 0.2,
  latenciaRelativa: 0.25,
  casosRegredidos: 0,
  permitirRemovidos: false,
};

export interface DiferencaMetrica {
  metrica: string;
  baseline: number;
  atual: number;
  delta: number;
  regrediu: boolean;
  melhorou: boolean;
}

export interface ResultadoComparacao {
  passou: boolean;
  diferencas: DiferencaMetrica[];
  regressoes: DiferencaMetrica[];
  casosRegredidos: string[];
  casosCorrigidos: string[];
  casosNovos: string[];
  casosRemovidos: string[];
  /** Avaliadores presentes no baseline e ausentes na execução atual. */
  avaliadoresRemovidos: string[];
  /** Tags presentes no baseline e ausentes na execução atual. */
  tagsRemovidas: string[];
  /** Se ausências (casos/avaliadores/tags) contaram como reprovação. */
  removidosReprovam: boolean;
  /** Diferenças de contexto (suíte, juiz, agente) entre baseline e execução atual. */
  avisos: string[];
}

function detalhesDe(r: Pick<Relatorio, 'casos'>): Record<string, DetalheCasoBaseline> {
  return Object.fromEntries(
    r.casos.map((c) => [
      c.casoId,
      {
        tags: c.tags,
        nota: c.nota,
        custoUsd: c.metricas.custoUsd,
        latenciaMs: c.metricas.latenciaMs,
        avaliacoes: Object.fromEntries(c.avaliacoes.map((a) => [a.avaliador, { nota: a.nota, aprovado: a.aprovado }])),
      },
    ]),
  );
}

export function criarBaseline(r: Relatorio, criadoEm = new Date().toISOString()): Baseline {
  return {
    versao: '1',
    tipo: 'baseline',
    suite: r.suite,
    agente: r.agente,
    juiz: r.juiz,
    criadoEm,
    metricas: {
      taxaAprovacao: r.resumo.taxaAprovacao,
      notaMedia: r.resumo.notaMedia,
      custoMedioUsd: r.resumo.custoMedioUsd,
      latenciaP95Ms: r.resumo.latenciaP95Ms,
      porAvaliador: Object.fromEntries(Object.entries(r.porAvaliador).map(([k, v]) => [k, v.notaMedia])),
      porTag: Object.fromEntries(Object.entries(r.porTag).map(([k, v]) => [k, v.taxaAprovacao])),
    },
    casos: Object.fromEntries(r.casos.map((c) => [c.casoId, c.aprovado])),
    detalhesCasos: detalhesDe(r),
  };
}

function problemasZod(e: z.ZodError): string {
  return e.issues.map((i) => `  - ${i.path.join('.') || '(raiz)'}: ${i.message}`).join('\n');
}

/** Aceita tanto um baseline quanto um relatório completo, validando a estrutura. */
export function paraBaseline(dado: unknown, origem = 'arquivo'): Baseline {
  const o = dado as { tipo?: unknown; resumo?: unknown } | null;
  if (o && typeof o === 'object' && o.tipo === 'baseline') {
    const r = EsquemaBaseline.safeParse(dado);
    if (!r.success) throw new Error(`${origem}: baseline inválido:\n${problemasZod(r.error)}`);
    return r.data as Baseline;
  }
  if (o && typeof o === 'object' && o.resumo !== undefined) {
    const r = EsquemaRelatorioMinimo.safeParse(dado);
    if (!r.success) throw new Error(`${origem}: relatório inválido:\n${problemasZod(r.error)}`);
    return criarBaseline(r.data as unknown as Relatorio, r.data.geradoEm);
  }
  throw new Error(`${origem} não é um baseline nem um relatório de avaliação`);
}

export async function lerBaseline(caminho: string): Promise<Baseline> {
  let texto: string;
  try {
    texto = await readFile(caminho, 'utf8');
  } catch {
    throw new Error(`baseline não encontrado: ${caminho} (gere com "avaliar baseline")`);
  }
  let dado: unknown;
  try {
    dado = JSON.parse(texto);
  } catch (e) {
    throw new Error(`${caminho} não contém JSON válido: ${(e as Error).message}`, { cause: e });
  }
  return paraBaseline(dado, caminho);
}

export async function salvarBaseline(caminho: string, b: Baseline): Promise<void> {
  await mkdir(dirname(caminho), { recursive: true });
  await writeFile(caminho, JSON.stringify(b, null, 2) + '\n', 'utf8');
}

export interface EscopoExecucao {
  /** Casos que existem na suíte atual mas foram deixados de fora de propósito (filtro de tags ou sem trajetória). */
  excluidos?: Iterable<string>;
  /** Filtro de tags usado na execução atual. */
  tags?: string[];
}

export interface BaselineFiltrado {
  baseline: Baseline;
  /** Se as métricas agregadas foram recalculadas para o subconjunto. */
  recalculado: boolean;
}

/**
 * Lançado quando uma execução parcial (`--tags` ou `--trajetorias` com só parte dos
 * casos) é comparada com um baseline sem `detalhesCasos`: sem os detalhes não dá para
 * recalcular `porTag`, `porAvaliador`, taxa, nota, custo e p95 do subconjunto, e a
 * comparação daria reprovações (ou aprovações) falsas.
 */
export class ErroBaselineSemDetalhes extends Error {
  constructor() {
    super(
      'o baseline não tem detalhes por caso (formato antigo) e não pode ser comparado com uma execução parcial ' +
        '(--tags ou --trajetorias com só parte dos casos); regenere o baseline com "avaliar baseline" ' +
        'ou rode a suíte completa',
    );
    this.name = 'ErroBaselineSemDetalhes';
  }
}

/**
 * Restringe o baseline ao mesmo escopo da execução atual (filtro de `--tags` ou
 * `--trajetorias` parciais), para que casos fora do escopo não sejam acusados como
 * removidos. Casos do baseline que sumiram da suíte continuam no baseline (e
 * reprovam o gate), a menos que suas tags gravadas estejam fora do filtro.
 *
 * @throws {ErroBaselineSemDetalhes} se a execução for parcial e o baseline não
 *   tiver os detalhes por caso necessários para recalcular as métricas.
 */
export function filtrarBaseline(b: Baseline, escopo: EscopoExecucao): BaselineFiltrado {
  const excluidos = new Set(escopo.excluidos ?? []);
  const tags = escopo.tags?.length ? new Set(escopo.tags) : undefined;
  if (excluidos.size === 0 && !tags) return { baseline: b, recalculado: false };

  const detalhes = b.detalhesCasos;
  const todos = Object.keys(b.casos);
  if (!detalhes || !todos.every((id) => id in detalhes)) {
    // Sem detalhes, um filtro que não exclui nada do baseline ainda é seguro.
    if (!tags && !todos.some((id) => excluidos.has(id))) return { baseline: b, recalculado: false };
    throw new ErroBaselineSemDetalhes();
  }

  const manter = (id: string) => {
    if (excluidos.has(id)) return false;
    const t = (detalhes[id] as DetalheCasoBaseline).tags;
    return !(tags && !t.some((x) => tags.has(x)));
  };
  const ids = todos.filter(manter);
  const resultados: ResultadoCaso[] = ids.map((id) => {
    const d = detalhes[id] as DetalheCasoBaseline;
    return {
      casoId: id,
      tags: d.tags,
      aprovado: b.casos[id] as boolean,
      nota: d.nota,
      avaliacoes: Object.entries(d.avaliacoes).map(([avaliador, a]) => ({ avaliador, nota: a.nota, aprovado: a.aprovado, detalhes: '' })),
      metricas: { passos: 0, chamadasTool: 0, tokensEntrada: 0, tokensSaida: 0, custoUsd: d.custoUsd, latenciaMs: d.latenciaMs },
      respostaFinal: '',
    };
  });
  const rel = montarRelatorio(resultados, { suite: b.suite, agente: b.agente, juiz: b.juiz ?? '', geradoEm: b.criadoEm });
  const novo = criarBaseline(rel, b.criadoEm);
  if (b.juiz === undefined) delete novo.juiz;
  return { baseline: novo, recalculado: true };
}

/**
 * Métricas recalculadas dos detalhes por caso, sem o arredondamento do relatório (que faria a mesma
 * queda passar ou reprovar conforme o ponto de partida). `undefined` se faltar o detalhe de algum caso.
 */
function metricasExatas(b: Baseline): Baseline['metricas'] | undefined {
  const ids = Object.keys(b.casos);
  const detalhes = ids.flatMap((id) => (b.detalhesCasos?.[id] ? [{ ...b.detalhesCasos[id], aprovado: b.casos[id] === true }] : []));
  if (ids.length === 0 || detalhes.length !== ids.length) return undefined;
  const taxa = (l: { aprovado: boolean }[]) => l.filter((d) => d.aprovado).length / l.length;
  const nomes = [...new Set(detalhes.flatMap((d) => Object.keys(d.avaliacoes)))];
  const tags = [...new Set(detalhes.flatMap((d) => d.tags))].sort();
  return {
    taxaAprovacao: taxa(detalhes),
    notaMedia: media(detalhes.map((d) => d.nota)),
    custoMedioUsd: media(detalhes.map((d) => d.custoUsd)),
    latenciaP95Ms: percentil(detalhes.map((d) => d.latenciaMs), 95),
    porAvaliador: Object.fromEntries(nomes.map((n) => [n, media(detalhes.flatMap((d) => (d.avaliacoes[n] ? [d.avaliacoes[n].nota] : [])))])),
    porTag: Object.fromEntries(tags.map((t) => [t, taxa(detalhes.filter((d) => d.tags.includes(t)))])),
  };
}

/** Se as métricas gravadas batem com as recalculadas, dentro do arredondamento do relatório. */
function metricasBatem(gravadas: Baseline['metricas'], exatas: Baseline['metricas']): boolean {
  const difere = (a: number | undefined, b: number | undefined, folga: number) => a === undefined || b === undefined || Math.abs(a - b) > folga;
  const grupoDifere = (a: Record<string, number>, b: Record<string, number>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => difere(a[k], b[k], 1e-4));
  return !(
    difere(gravadas.taxaAprovacao, exatas.taxaAprovacao, 1e-4) ||
    difere(gravadas.notaMedia, exatas.notaMedia, 1e-4) ||
    difere(gravadas.custoMedioUsd, exatas.custoMedioUsd, 1e-8) ||
    difere(gravadas.latenciaP95Ms, exatas.latenciaP95Ms, 0.1) ||
    grupoDifere(gravadas.porAvaliador, exatas.porAvaliador) ||
    grupoDifere(gravadas.porTag, exatas.porTag)
  );
}

/** Compara métricas atuais com o baseline, aplicando tolerâncias. */
export function comparar(baseline: Baseline, atual: Baseline, tol: Partial<Tolerancias> = {}): ResultadoComparacao {
  const t = { ...TOLERANCIAS_PADRAO, ...tol };
  const diferencas: DiferencaMetrica[] = [];
  const eps = 1e-9;

  /** Métrica "quanto maior melhor": regride se cair mais que a tolerância absoluta. */
  const maior = (metrica: string, b: number, a: number, tolAbs: number) => {
    const delta = a - b;
    diferencas.push({ metrica, baseline: b, atual: a, delta, regrediu: Number.isNaN(delta) || delta < -tolAbs - eps, melhorou: delta > eps });
  };
  /** Métrica "quanto menor melhor": regride se subir mais que a tolerância relativa. */
  const menor = (metrica: string, b: number, a: number, tolRel: number) => {
    const delta = a - b;
    const relativo = b === 0 ? (a > 0 ? Number.POSITIVE_INFINITY : 0) : delta / b;
    diferencas.push({ metrica, baseline: b, atual: a, delta, regrediu: Number.isNaN(relativo) || relativo > tolRel + eps, melhorou: delta < -eps });
  };

  // Só usa as métricas exatas se os dois lados as tiverem: misturar com as arredondadas criaria diferenças falsas.
  const exatasBase = metricasExatas(baseline);
  const exatasAtual = metricasExatas(atual);
  const [mb, ma] = exatasBase && exatasAtual ? [exatasBase, exatasAtual] : [baseline.metricas, atual.metricas];
  maior('taxaAprovacao', mb.taxaAprovacao, ma.taxaAprovacao, t.taxa);
  maior('notaMedia', mb.notaMedia, ma.notaMedia, t.nota);
  const avaliadoresRemovidos: string[] = [];
  for (const [k, v] of Object.entries(mb.porAvaliador)) {
    if (k in ma.porAvaliador) maior(`avaliador:${k}`, v, ma.porAvaliador[k] as number, t.nota);
    else avaliadoresRemovidos.push(k);
  }
  const tagsRemovidas: string[] = [];
  for (const [k, v] of Object.entries(mb.porTag)) {
    if (k in ma.porTag) maior(`tag:${k}`, v, ma.porTag[k] as number, t.taxa);
    else tagsRemovidas.push(k);
  }
  menor('custoMedioUsd', mb.custoMedioUsd, ma.custoMedioUsd, t.custoRelativo);
  menor('latenciaP95Ms', mb.latenciaP95Ms, ma.latenciaP95Ms, t.latenciaRelativa);

  const casosRegredidos = Object.entries(baseline.casos)
    .filter(([id, ok]) => ok && atual.casos[id] === false)
    .map(([id]) => id);
  const casosCorrigidos = Object.entries(baseline.casos)
    .filter(([id, ok]) => !ok && atual.casos[id] === true)
    .map(([id]) => id);
  const casosNovos = Object.keys(atual.casos).filter((id) => !(id in baseline.casos));
  const casosRemovidos = Object.keys(baseline.casos).filter((id) => !(id in atual.casos));

  const avisos: string[] = [];
  if (baseline.suite !== atual.suite) avisos.push(`suíte diferente do baseline ("${baseline.suite}" → "${atual.suite}")`);
  if (baseline.juiz && atual.juiz && baseline.juiz !== atual.juiz) {
    avisos.push(`juiz diferente do baseline (${baseline.juiz} → ${atual.juiz}); as notas do juiz_llm podem não ser comparáveis`);
  }
  if (baseline.agente !== atual.agente) avisos.push(`agente diferente do baseline (${baseline.agente} → ${atual.agente})`);

  for (const [onde, b, exatas] of [['no baseline', baseline, exatasBase], ['na execução atual', atual, exatasAtual]] as const) {
    if (exatas && !metricasBatem(b.metricas, exatas)) {
      avisos.push(`as métricas gravadas ${onde} não batem com os detalhes por caso (arquivo editado à mão?)${exatasBase && exatasAtual ? '; valem os detalhes' : ''}`);
    }
  }
  // Outra suíte e nenhum caso em comum: não há o que comparar, nem com --permitir-removidos.
  const semCasoEmComum =
    baseline.suite !== atual.suite && casosRemovidos.length > 0 && casosNovos.length > 0 && !Object.keys(baseline.casos).some((id) => id in atual.casos);
  if (semCasoEmComum) avisos.push('nenhum caso em comum com o baseline: a comparação reprova porque não há o que comparar');

  const removidosReprovam = !t.permitirRemovidos;
  const haRemovidos = casosRemovidos.length + avaliadoresRemovidos.length + tagsRemovidas.length > 0;
  const regressoes = diferencas.filter((d) => d.regrediu);
  return {
    passou: !semCasoEmComum && regressoes.length === 0 && casosRegredidos.length <= t.casosRegredidos && !(removidosReprovam && haRemovidos),
    diferencas,
    regressoes,
    casosRegredidos,
    casosCorrigidos,
    casosNovos,
    casosRemovidos,
    avaliadoresRemovidos,
    tagsRemovidas,
    removidosReprovam,
    avisos,
  };
}

const fmt = (m: string, v: number) =>
  m === 'custoMedioUsd' ? v.toFixed(6) : m === 'latenciaP95Ms' ? `${v.toFixed(0)} ms` : v.toFixed(3);

export function comparacaoMarkdown(c: ResultadoComparacao, tituloBaseline = 'baseline'): string {
  const l = [`## Comparação com ${tituloBaseline}: ${c.passou ? '✅ sem regressões' : '❌ REGRESSÃO DETECTADA'}`, ''];
  for (const a of c.avisos) l.push(`> ⚠️ ${a}`, '');
  l.push('| Métrica | Baseline | Atual | Δ | Situação |', '|---|---|---|---|---|');
  for (const d of c.diferencas) {
    const sit = d.regrediu ? '🔻 regrediu' : d.melhorou ? '🔺 melhorou' : '= estável';
    const sinal = d.delta > 0 ? '+' : '';
    l.push(`| ${d.metrica} | ${fmt(d.metrica, d.baseline)} | ${fmt(d.metrica, d.atual)} | ${sinal}${fmt(d.metrica, d.delta)} | ${sit} |`);
  }
  if (c.casosRegredidos.length) l.push('', `**Casos que passaram a falhar:** ${c.casosRegredidos.join(', ')}`);
  if (c.casosCorrigidos.length) l.push('', `**Casos corrigidos:** ${c.casosCorrigidos.join(', ')}`);
  if (c.casosNovos.length) l.push('', `**Casos novos (sem baseline):** ${c.casosNovos.join(', ')}`);
  const sufixo = c.removidosReprovam ? ' (🔻 reprova o gate; use --permitir-removidos para tolerar)' : ' (tolerado por --permitir-removidos)';
  if (c.casosRemovidos.length) l.push('', `**Casos ausentes na execução atual:** ${c.casosRemovidos.join(', ')}${sufixo}`);
  if (c.avaliadoresRemovidos.length) l.push('', `**Avaliadores ausentes na execução atual:** ${c.avaliadoresRemovidos.join(', ')}${sufixo}`);
  if (c.tagsRemovidas.length) l.push('', `**Tags ausentes na execução atual:** ${c.tagsRemovidas.join(', ')}${sufixo}`);
  return l.join('\n') + '\n';
}
