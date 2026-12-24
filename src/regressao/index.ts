import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Relatorio } from '../relatorio/tipos.js';

/** Fotografia das métricas de um relatório, salva como baseline versionado. */
export interface Baseline {
  versao: '1';
  tipo: 'baseline';
  suite: string;
  agente: string;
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
}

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
}

export const TOLERANCIAS_PADRAO: Tolerancias = {
  taxa: 0.05,
  nota: 0.02,
  custoRelativo: 0.2,
  latenciaRelativa: 0.25,
  casosRegredidos: 0,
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
}

export function criarBaseline(r: Relatorio, criadoEm = new Date().toISOString()): Baseline {
  return {
    versao: '1',
    tipo: 'baseline',
    suite: r.suite,
    agente: r.agente,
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
  };
}

/** Aceita tanto um baseline quanto um relatório completo. */
export function paraBaseline(dado: unknown): Baseline {
  const o = dado as Partial<Baseline & Relatorio>;
  if (o && o.tipo === 'baseline' && o.metricas) return o as Baseline;
  if (o && o.resumo && Array.isArray(o.casos)) return criarBaseline(o as Relatorio, (o as Relatorio).geradoEm);
  throw new Error('arquivo não é um baseline nem um relatório de avaliação');
}

export async function lerBaseline(caminho: string): Promise<Baseline> {
  let texto: string;
  try {
    texto = await readFile(caminho, 'utf8');
  } catch {
    throw new Error(`baseline não encontrado: ${caminho} (gere com "avaliar baseline")`);
  }
  return paraBaseline(JSON.parse(texto));
}

export async function salvarBaseline(caminho: string, b: Baseline): Promise<void> {
  await mkdir(dirname(caminho), { recursive: true });
  await writeFile(caminho, JSON.stringify(b, null, 2) + '\n', 'utf8');
}

/** Compara métricas atuais com o baseline, aplicando tolerâncias. */
export function comparar(baseline: Baseline, atual: Baseline, tol: Partial<Tolerancias> = {}): ResultadoComparacao {
  const t = { ...TOLERANCIAS_PADRAO, ...tol };
  const diferencas: DiferencaMetrica[] = [];
  const eps = 1e-9;

  /** Métrica "quanto maior melhor": regride se cair mais que a tolerância absoluta. */
  const maior = (metrica: string, b: number, a: number, tolAbs: number) => {
    const delta = a - b;
    diferencas.push({ metrica, baseline: b, atual: a, delta, regrediu: delta < -tolAbs - eps, melhorou: delta > eps });
  };
  /** Métrica "quanto menor melhor": regride se subir mais que a tolerância relativa. */
  const menor = (metrica: string, b: number, a: number, tolRel: number) => {
    const delta = a - b;
    const relativo = b === 0 ? (a > 0 ? Number.POSITIVE_INFINITY : 0) : delta / b;
    diferencas.push({ metrica, baseline: b, atual: a, delta, regrediu: relativo > tolRel + eps, melhorou: delta < -eps });
  };

  const mb = baseline.metricas;
  const ma = atual.metricas;
  maior('taxaAprovacao', mb.taxaAprovacao, ma.taxaAprovacao, t.taxa);
  maior('notaMedia', mb.notaMedia, ma.notaMedia, t.nota);
  for (const [k, v] of Object.entries(mb.porAvaliador)) if (k in ma.porAvaliador) maior(`avaliador:${k}`, v, ma.porAvaliador[k] as number, t.nota);
  for (const [k, v] of Object.entries(mb.porTag)) if (k in ma.porTag) maior(`tag:${k}`, v, ma.porTag[k] as number, t.taxa);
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

  const regressoes = diferencas.filter((d) => d.regrediu);
  return {
    passou: regressoes.length === 0 && casosRegredidos.length <= t.casosRegredidos,
    diferencas,
    regressoes,
    casosRegredidos,
    casosCorrigidos,
    casosNovos,
    casosRemovidos,
  };
}

const fmt = (m: string, v: number) =>
  m === 'custoMedioUsd' ? v.toFixed(6) : m === 'latenciaP95Ms' ? `${v.toFixed(0)} ms` : v.toFixed(3);

export function comparacaoMarkdown(c: ResultadoComparacao, tituloBaseline = 'baseline'): string {
  const l = [`## Comparação com ${tituloBaseline}: ${c.passou ? '✅ sem regressões' : '❌ REGRESSÃO DETECTADA'}`, ''];
  l.push('| Métrica | Baseline | Atual | Δ | Situação |', '|---|---|---|---|---|');
  for (const d of c.diferencas) {
    const sit = d.regrediu ? '🔻 regrediu' : d.melhorou ? '🔺 melhorou' : '= estável';
    const sinal = d.delta > 0 ? '+' : '';
    l.push(`| ${d.metrica} | ${fmt(d.metrica, d.baseline)} | ${fmt(d.metrica, d.atual)} | ${sinal}${fmt(d.metrica, d.delta)} | ${sit} |`);
  }
  if (c.casosRegredidos.length) l.push('', `**Casos que passaram a falhar:** ${c.casosRegredidos.join(', ')}`);
  if (c.casosCorrigidos.length) l.push('', `**Casos corrigidos:** ${c.casosCorrigidos.join(', ')}`);
  if (c.casosNovos.length) l.push('', `**Casos novos (sem baseline):** ${c.casosNovos.join(', ')}`);
  if (c.casosRemovidos.length) l.push('', `**Casos ausentes na execução atual:** ${c.casosRemovidos.join(', ')}`);
  return l.join('\n') + '\n';
}
