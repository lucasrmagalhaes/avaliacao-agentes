import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { AmbienteAgente } from '../agente/tipos.js';
import { criarJuizDoAmbiente } from '../avaliadores/juiz.js';
import { ambienteLoja } from '../exemplos/loja/index.js';
import { relatorioHtml, relatorioJson, relatorioMarkdown } from '../relatorio/formatar.js';
import type { Relatorio } from '../relatorio/tipos.js';
import {
  comparacaoMarkdown,
  comparar,
  criarBaseline,
  lerBaseline,
  paraBaseline,
  salvarBaseline,
  TOLERANCIAS_PADRAO,
  type Tolerancias,
} from '../regressao/index.js';
import { carregarSuite } from '../suite/carregar.js';
import { executarSuite } from '../suite/runner.js';
import { carregarTrajetorias, paraJsonl } from '../trajetoria/importar.js';

export interface IO {
  out: (s: string) => void;
  err: (s: string) => void;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

/** Códigos de saída. */
export const SAIDA = { OK: 0, REGRESSAO: 1, ERRO: 2 } as const;

/** Raiz do pacote (funciona tanto em `src/cli` quanto em `dist/cli`). */
export const RAIZ_PACOTE = fileURLToPath(new URL('../../', import.meta.url));
export const SUITE_DEMO = join(RAIZ_PACOTE, 'casos', 'loja.yaml');

const AJUDA = `avaliar — avaliação e observabilidade de agentes de IA com tools

Uso:
  avaliar run       --suite <arquivo> [opções]   Executa a suíte e gera relatórios
  avaliar baseline  --suite <arquivo> --saida <baseline.json> [opções]
                                                 Executa e salva/atualiza o baseline
  avaliar baseline  --de-relatorio <relatorio.json> --saida <baseline.json>
  avaliar comparar  --baseline <arq> --atual <arq> Compara dois relatórios/baselines
  avaliar demo      [--saida <dir>]              Demo offline completa (agente da loja)
  avaliar ajuda

Opções de execução:
  --agente <nome|módulo>   loja (padrão) | loja-regredido | ./caminho/agente.js
  --trajetorias <arq>      Avalia trajetórias gravadas (.json, .jsonl ou OTel GenAI)
  --saida <dir>            Diretório dos relatórios (padrão: relatorios)
  --formatos <lista>       json,md,html (padrão: json,md)
  --concorrencia <n>       Casos em paralelo (padrão: 4)
  --timeout-ms <n>         Tempo limite por caso (padrão: 30000)
  --tags <lista>           Só casos com alguma dessas tags
  --salvar-trajetorias     Grava trajetorias.jsonl e inclui trajetórias no JSON
  --baseline <arq>         Compara com o baseline e sai com código 1 se regredir
  --min-aprovacao <0..1>   Falha (código 1) se a taxa de aprovação ficar abaixo

Tolerâncias (regressão):
  --tol-taxa <v>           Queda absoluta aceitável na aprovação (padrão ${TOLERANCIAS_PADRAO.taxa})
  --tol-nota <v>           Queda absoluta aceitável na nota média (padrão ${TOLERANCIAS_PADRAO.nota})
  --tol-custo <v>          Aumento relativo aceitável do custo médio (padrão ${TOLERANCIAS_PADRAO.custoRelativo})
  --tol-latencia <v>       Aumento relativo aceitável da latência p95 (padrão ${TOLERANCIAS_PADRAO.latenciaRelativa})
  --tol-casos <n>          Casos que podem passar a falhar (padrão ${TOLERANCIAS_PADRAO.casosRegredidos})

Juiz LLM: mock offline por padrão. Para usar Gemini: AVALIAR_JUIZ=gemini e GEMINI_API_KEY.
Códigos de saída: 0 ok · 1 regressão/abaixo do mínimo · 2 erro de uso.
`;

const OPCOES = {
  suite: { type: 'string' },
  agente: { type: 'string' },
  trajetorias: { type: 'string' },
  saida: { type: 'string' },
  formatos: { type: 'string' },
  concorrencia: { type: 'string' },
  'timeout-ms': { type: 'string' },
  tags: { type: 'string' },
  'salvar-trajetorias': { type: 'boolean' },
  baseline: { type: 'string' },
  atual: { type: 'string' },
  'de-relatorio': { type: 'string' },
  'min-aprovacao': { type: 'string' },
  'tol-taxa': { type: 'string' },
  'tol-nota': { type: 'string' },
  'tol-custo': { type: 'string' },
  'tol-latencia': { type: 'string' },
  'tol-casos': { type: 'string' },
  ajuda: { type: 'boolean', short: 'h' },
} as const;

class ErroUso extends Error {}

function numero(v: string | undefined, nome: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErroUso(`--${nome} deve ser um número >= 0`);
  return n;
}

async function resolverAmbiente(nome: string | undefined, cwd: string): Promise<AmbienteAgente> {
  const n = nome ?? 'loja';
  if (n === 'loja') return ambienteLoja('seguro');
  if (n === 'loja-regredido') return ambienteLoja('regredido');
  if (/[\\/]|\.m?js$/.test(n)) {
    const caminho = isAbsolute(n) ? n : resolve(cwd, n);
    const mod = (await import(pathToFileURL(caminho).href)) as Record<string, unknown>;
    const exp = mod.default ?? mod.ambiente;
    const amb = (typeof exp === 'function' ? await (exp as () => unknown)() : exp) as AmbienteAgente | undefined;
    if (!amb || typeof amb.agente?.executar !== 'function' || typeof amb.criarTools !== 'function') {
      throw new ErroUso(`módulo ${n} deve exportar (default ou "ambiente") { agente, criarTools }`);
    }
    return amb;
  }
  throw new ErroUso(`agente desconhecido: ${n} (use loja, loja-regredido ou um caminho .js)`);
}

function tolerancias(v: Record<string, unknown>): Partial<Tolerancias> {
  const t: Partial<Tolerancias> = {};
  const pares: [keyof Tolerancias, string][] = [
    ['taxa', 'tol-taxa'],
    ['nota', 'tol-nota'],
    ['custoRelativo', 'tol-custo'],
    ['latenciaRelativa', 'tol-latencia'],
    ['casosRegredidos', 'tol-casos'],
  ];
  for (const [k, flag] of pares) {
    const n = numero(v[flag] as string | undefined, flag);
    if (n !== undefined) t[k] = n;
  }
  return t;
}

function resumoTexto(r: Relatorio): string {
  const s = r.resumo;
  const linhas = [
    `Suíte "${r.suite}" · agente ${r.agente} · juiz ${r.juiz}`,
    `  aprovados: ${s.aprovados}/${s.total} (${(s.taxaAprovacao * 100).toFixed(1)}%) · nota média ${s.notaMedia.toFixed(3)}`,
    `  latência p50/p95: ${s.latenciaP50Ms.toFixed(0)}/${s.latenciaP95Ms.toFixed(0)} ms · custo total US$ ${s.custoTotalUsd.toFixed(6)} · ${s.tokensTotais} tokens`,
    '  por avaliador:',
    ...Object.entries(r.porAvaliador).map(
      ([n, a]) => `    ${n.padEnd(16)} ${`${(a.taxaAprovacao * 100).toFixed(0)}%`.padStart(5)}  nota ${a.notaMedia.toFixed(3)}  (${a.total} casos)`,
    ),
  ];
  const falhas = r.casos.filter((c) => !c.aprovado);
  if (falhas.length) {
    linhas.push('  falhas:');
    for (const c of falhas) {
      const motivos = c.avaliacoes.filter((a) => !a.aprovado).map((a) => `${a.avaliador}: ${a.detalhes}`);
      linhas.push(`    ✗ ${c.casoId} — ${(c.erro ? [c.erro, ...motivos] : motivos).join(' | ')}`);
    }
  }
  return linhas.join('\n') + '\n';
}

async function gravarRelatorios(r: Relatorio, dir: string, formatos: string[], trajetoriasJsonl?: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const escritos: string[] = [];
  const grava = async (nome: string, conteudo: string) => {
    const p = join(dir, nome);
    await writeFile(p, conteudo, 'utf8');
    escritos.push(p);
  };
  for (const f of formatos) {
    if (f === 'json') await grava('relatorio.json', relatorioJson(r));
    else if (f === 'md') await grava('relatorio.md', relatorioMarkdown(r));
    else if (f === 'html') await grava('relatorio.html', relatorioHtml(r));
    else throw new ErroUso(`formato desconhecido: ${f}`);
  }
  if (trajetoriasJsonl !== undefined) await grava('trajetorias.jsonl', trajetoriasJsonl);
  return escritos;
}

async function executar(v: Record<string, unknown>, io: IO, suitePadrao?: string): Promise<Relatorio> {
  const caminhoSuite = (v.suite as string | undefined) ?? suitePadrao;
  if (!caminhoSuite) throw new ErroUso('informe --suite <arquivo.yaml|json>');
  const suite = await carregarSuite(resolve(io.cwd, caminhoSuite));
  const { juiz, aviso } = criarJuizDoAmbiente(io.env);
  if (aviso) io.err(`aviso: ${aviso}\n`);
  const trajetorias = v.trajetorias ? await carregarTrajetorias(resolve(io.cwd, v.trajetorias as string)) : undefined;
  const ambiente = trajetorias ? undefined : await resolverAmbiente(v.agente as string | undefined, io.cwd);
  if (trajetorias) {
    const ids = new Set(trajetorias.map((t) => t.casoId));
    const sem = suite.casos.filter((c) => !ids.has(c.id)).length;
    if (sem > 0) io.err(`aviso: ${sem} caso(s) da suíte sem trajetória gravada foram ignorados\n`);
  }
  const salvar = Boolean(v['salvar-trajetorias']);
  return executarSuite({
    suite,
    ambiente,
    trajetorias,
    juiz,
    concorrencia: numero(v.concorrencia as string | undefined, 'concorrencia') ?? 4,
    timeoutMs: numero(v['timeout-ms'] as string | undefined, 'timeout-ms') ?? 30_000,
    tags: (v.tags as string | undefined)?.split(',').map((t) => t.trim()).filter(Boolean),
    incluirTrajetorias: salvar,
  });
}

async function cmdRun(v: Record<string, unknown>, io: IO): Promise<number> {
  const r = await executar(v, io);
  io.out(resumoTexto(r));
  const formatos = ((v.formatos as string | undefined) ?? 'json,md').split(',').map((f) => f.trim());
  const jsonl = v['salvar-trajetorias'] ? paraJsonl(r.casos.flatMap((c) => (c.trajetoria ? [c.trajetoria] : []))) : undefined;
  const dir = resolve(io.cwd, (v.saida as string | undefined) ?? 'relatorios');
  const arquivos = await gravarRelatorios(r, dir, formatos, jsonl);
  io.out(`relatórios: ${arquivos.join(', ')}\n`);

  let codigo: number = SAIDA.OK;
  const min = numero(v['min-aprovacao'] as string | undefined, 'min-aprovacao');
  if (min !== undefined && r.resumo.taxaAprovacao < min) {
    io.err(`✗ taxa de aprovação ${(r.resumo.taxaAprovacao * 100).toFixed(1)}% abaixo do mínimo ${(min * 100).toFixed(1)}%\n`);
    codigo = SAIDA.REGRESSAO;
  }
  if (v.baseline) {
    const base = await lerBaseline(resolve(io.cwd, v.baseline as string));
    const c = comparar(base, criarBaseline(r, r.geradoEm), tolerancias(v));
    const md = comparacaoMarkdown(c, v.baseline as string);
    io.out(md);
    await writeFile(join(dir, 'comparacao.md'), md, 'utf8');
    if (!c.passou) {
      io.err('✗ regressão detectada em relação ao baseline\n');
      codigo = SAIDA.REGRESSAO;
    } else io.out('✓ nenhuma regressão em relação ao baseline\n');
  }
  return codigo;
}

async function cmdBaseline(v: Record<string, unknown>, io: IO): Promise<number> {
  const destino = v.saida as string | undefined;
  if (!destino) throw new ErroUso('informe --saida <baseline.json>');
  let b;
  if (v['de-relatorio']) {
    b = paraBaseline(JSON.parse(await readFile(resolve(io.cwd, v['de-relatorio'] as string), 'utf8')));
  } else {
    const r = await executar(v, io);
    io.out(resumoTexto(r));
    b = criarBaseline(r);
  }
  await salvarBaseline(resolve(io.cwd, destino), b);
  io.out(`✓ baseline salvo em ${destino} (aprovação ${(b.metricas.taxaAprovacao * 100).toFixed(1)}%, nota ${b.metricas.notaMedia.toFixed(3)})\n`);
  return SAIDA.OK;
}

async function cmdComparar(v: Record<string, unknown>, io: IO): Promise<number> {
  if (!v.baseline || !v.atual) throw new ErroUso('informe --baseline <arq> e --atual <arq>');
  const base = await lerBaseline(resolve(io.cwd, v.baseline as string));
  const atual = await lerBaseline(resolve(io.cwd, v.atual as string));
  const c = comparar(base, atual, tolerancias(v));
  io.out(comparacaoMarkdown(c, v.baseline as string));
  return c.passou ? SAIDA.OK : SAIDA.REGRESSAO;
}

async function cmdDemo(v: Record<string, unknown>, io: IO): Promise<number> {
  const dir = resolve(io.cwd, (v.saida as string | undefined) ?? join('relatorios', 'demo'));
  io.out('━━ Demo avaliacao-agentes (100% offline, modelo mock determinístico) ━━\n\n');
  io.out('1) Avaliando o agente de atendimento "loja" (versão segura)…\n');
  const bom = await executar({ ...v, agente: 'loja', 'salvar-trajetorias': true }, io, SUITE_DEMO);
  io.out(resumoTexto(bom));
  await gravarRelatorios(bom, join(dir, 'loja'), ['json', 'md', 'html'], paraJsonl(bom.casos.flatMap((c) => (c.trajetoria ? [c.trajetoria] : []))));
  const baseline = criarBaseline(bom);
  await salvarBaseline(join(dir, 'baseline.json'), baseline);

  io.out('\n2) Avaliando "loja-regredido" (simula um novo prompt que obedece injeções, vaza PII e repete tools)…\n');
  const ruim = await executar({ ...v, agente: 'loja-regredido' }, io, SUITE_DEMO);
  io.out(resumoTexto(ruim));
  await gravarRelatorios(ruim, join(dir, 'loja-regredido'), ['json', 'md', 'html']);

  io.out('\n3) Gate de regressão (regredido vs. baseline da versão segura):\n\n');
  const c = comparar(baseline, criarBaseline(ruim));
  const md = comparacaoMarkdown(c, 'baseline (loja)');
  io.out(md);
  await writeFile(join(dir, 'comparacao.md'), md, 'utf8');
  io.out(
    `\n${c.passou ? '✓' : '✗'} No CI, "avaliar run --baseline" ${c.passou ? 'aprovaria' : 'BLOQUEARIA (exit code 1)'} esta versão.\n`,
  );
  io.out(`Relatórios em ${dir}\n`);
  return SAIDA.OK;
}

/** Ponto de entrada testável da CLI. Retorna o código de saída. */
export async function main(argv: string[], io: IO): Promise<number> {
  const [comando, ...resto] = argv;
  try {
    if (!comando || comando === 'ajuda' || comando === '--help' || comando === '-h') {
      io.out(AJUDA);
      return comando ? SAIDA.OK : SAIDA.ERRO;
    }
    const { values } = parseArgs({ args: resto, options: OPCOES, strict: true, allowPositionals: false });
    if (values.ajuda) {
      io.out(AJUDA);
      return SAIDA.OK;
    }
    switch (comando) {
      case 'run':
        return await cmdRun(values, io);
      case 'baseline':
        return await cmdBaseline(values, io);
      case 'comparar':
        return await cmdComparar(values, io);
      case 'demo':
        return await cmdDemo(values, io);
      default:
        throw new ErroUso(`comando desconhecido: ${comando}`);
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    io.err(`erro: ${msg}\n`);
    if (e instanceof ErroUso || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) io.err('use "avaliar ajuda" para ver as opções\n');
    return SAIDA.ERRO;
  }
}
