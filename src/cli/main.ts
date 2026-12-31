import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ambienteHttp } from '../agente/agente-http.js';
import type { AmbienteAgente } from '../agente/tipos.js';
import { criarJuizDoAmbiente } from '../avaliadores/juiz.js';
import { ambienteLoja } from '../exemplos/loja/index.js';
import { avisosDeEntrada, relatorioHtml, relatorioJson, relatorioMarkdown } from '../relatorio/formatar.js';
import type { Relatorio } from '../relatorio/tipos.js';
import {
  comparacaoMarkdown,
  comparar,
  criarBaseline,
  filtrarBaseline,
  lerBaseline,
  paraBaseline,
  salvarBaseline,
  TOLERANCIAS_PADRAO,
  type Baseline,
  type Tolerancias,
} from '../regressao/index.js';
import { carregarSuite } from '../suite/carregar.js';
import type { Suite } from '../suite/esquema.js';
import { executarSuite } from '../suite/runner.js';
import { carregarTrajetorias, paraJsonl } from '../trajetoria/importar.js';
import { mascararPii } from '../util/pii.js';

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
                           | http://127.0.0.1:PORTA/rota (serviço neste computador)
  --trajetorias <arq>      Avalia trajetórias gravadas (.json, .jsonl ou OTel GenAI)
  --saida <dir>            Diretório dos relatórios (padrão: relatorios)
  --formatos <lista>       json,md,html (padrão: json,md)
  --concorrencia <n>       Casos em paralelo (padrão: 4)
  --timeout-ms <n>         Tempo limite por caso (padrão: 30000)
  --tags <lista>           Só casos com alguma dessas tags
  --salvar-trajetorias     Grava trajetorias.jsonl e inclui trajetórias no JSON
  --baseline <arq>         Compara com o baseline e sai com código 1 se regredir
                           (com --tags, o baseline é filtrado para o mesmo escopo
                           antes de comparar; um baseline antigo, sem detalhes por
                           caso, é recusado com código 2). Em replay, caso selecionado
                           sem trajetória gravada conta como removido e reprova o gate
  --permitir-parcial       Com --trajetorias, aceita replay parcial: casos sem trajetória
                           gravada saem do baseline em vez de reprovar e não entram na
                           conta do --min-aprovacao
  --exigir-mesma-entrada   Com --trajetorias, reprova o caso cuja pergunta gravada não é a
                           da suíte (padrão: só avisa). Recomendado no CI
  --min-aprovacao <0..1>   Falha (código 1) se a taxa de aprovação ficar abaixo. Em
                           replay, caso selecionado sem trajetória gravada conta como
                           não aprovado
  --permitir-vazio         Aceita execução com 0 casos (ex.: --tags sem nenhum caso
                           correspondente, ou replay sem trajetória de nenhum caso);
                           sem ela, 0 casos sai com código 2. Só em "run": com
                           --min-aprovacao, 0 casos ainda sai com código 1 (taxa 0)

Tolerâncias (regressão):
  --tol-taxa <v>           Queda absoluta aceitável na aprovação (padrão ${TOLERANCIAS_PADRAO.taxa})
  --tol-nota <v>           Queda absoluta aceitável na nota média (padrão ${TOLERANCIAS_PADRAO.nota})
  --tol-custo <v>          Aumento relativo aceitável do custo médio (padrão ${TOLERANCIAS_PADRAO.custoRelativo})
  --tol-latencia <v>       Aumento relativo aceitável da latência p95 (padrão ${TOLERANCIAS_PADRAO.latenciaRelativa})
  --tol-casos <n>          Casos que podem passar a falhar (inteiro, padrão ${TOLERANCIAS_PADRAO.casosRegredidos})
  --permitir-removidos     Não reprova quando casos, avaliadores ou tags do baseline
                           estão ausentes na execução atual (padrão: reprova)

Juiz LLM: mock offline por padrão. Para usar Gemini: AVALIAR_JUIZ=gemini e GEMINI_API_KEY
(ou GOOGLE_API_KEY). A CLI não lê o .env sozinha: use "node --env-file=.env dist/cli.js …".
Códigos de saída: 0 ok · 1 regressão/abaixo do mínimo · 2 erro de uso ou 0 casos executados.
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
  'permitir-removidos': { type: 'boolean' },
  'permitir-vazio': { type: 'boolean' },
  'permitir-parcial': { type: 'boolean' },
  'exigir-mesma-entrada': { type: 'boolean' },
  ajuda: { type: 'boolean', short: 'h' },
} as const;

class ErroUso extends Error {}

interface LimitesNumero {
  /** Valor máximo aceito (inclusive). */
  max?: number;
  inteiro?: boolean;
  /** Exige valor > 0 (em vez de >= 0). */
  positivo?: boolean;
}

function numero(v: string | undefined, nome: string, lim: LimitesNumero = {}): number | undefined {
  if (v === undefined) return undefined;
  const n = v.trim() === '' ? Number.NaN : Number(v);
  const faixa = `${lim.positivo ? '> 0' : '>= 0'}${lim.max !== undefined ? ` e <= ${lim.max}` : ''}`;
  const tipo = lim.inteiro ? 'um inteiro' : 'um número';
  const ok =
    Number.isFinite(n) && (lim.positivo ? n > 0 : n >= 0) && (lim.max === undefined || n <= lim.max) && (!lim.inteiro || Number.isInteger(n));
  if (!ok) throw new ErroUso(`--${nome} deve ser ${tipo} ${faixa} (recebido: ${v})`);
  return n;
}

async function resolverAmbiente(nome: string | undefined, cwd: string): Promise<AmbienteAgente> {
  const n = nome ?? 'loja';
  if (n === 'loja') return ambienteLoja('seguro');
  if (n === 'loja-regredido') return ambienteLoja('regredido');
  if (/^https?:\/\//.test(n)) return ambienteHttp(n);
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

type ToleranciaNumerica = Exclude<keyof Tolerancias, 'permitirRemovidos'>;

function tolerancias(v: Record<string, unknown>): Partial<Tolerancias> {
  const t: Partial<Tolerancias> = {};
  const pares: [ToleranciaNumerica, string, LimitesNumero][] = [
    ['taxa', 'tol-taxa', { max: 1 }],
    ['nota', 'tol-nota', { max: 1 }],
    ['custoRelativo', 'tol-custo', {}],
    ['latenciaRelativa', 'tol-latencia', {}],
    ['casosRegredidos', 'tol-casos', { inteiro: true }],
  ];
  for (const [k, flag, lim] of pares) {
    const n = numero(v[flag] as string | undefined, flag, lim);
    if (n !== undefined) t[k] = n;
  }
  if (v['permitir-removidos']) t.permitirRemovidos = true;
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
      const motivos = c.avaliacoes.filter((a) => !a.aprovado).map((a) => `${a.avaliador}: ${mascararPii(a.detalhes)}`);
      linhas.push(`    ✗ ${c.casoId} — ${(c.erro ? [mascararPii(c.erro), ...motivos] : motivos).join(' | ')}`);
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

/** Resultado de uma execução, com o escopo (suíte, filtro de tags e casos deixados de fora). */
interface Execucao {
  relatorio: Relatorio;
  suite: Suite;
  tags?: string[];
  /** Casos selecionados (dentro do filtro de tags) que ficaram sem trajetória gravada no replay. */
  semTrajetoria: string[];
}

/**
 * Mensagem do erro de execução vazia (0 casos), com a causa provável. Só culpa --tags quando o
 * filtro de tags sozinho já zera a suíte; senão (a suíte nunca é vazia), a causa é o replay sem
 * nenhuma trajetória dos casos selecionados.
 */
function motivoVazio(suite: Suite, tags: string[] | undefined): string {
  const selecionados = tags?.length ? suite.casos.filter((c) => c.tags.some((t) => tags.includes(t))) : suite.casos;
  let causa: string;
  if (selecionados.length === 0) {
    const disponiveis = [...new Set(suite.casos.flatMap((c) => c.tags))].sort();
    causa = `o filtro --tags "${tags?.join(',')}" não corresponde a nenhum caso da suíte (tags disponíveis: ${disponiveis.join(', ')})`;
  } else {
    const escopo = tags?.length ? `selecionado(s) por --tags "${tags.join(',')}"` : 'da suíte';
    causa = `nenhuma trajetória gravada corresponde aos ${selecionados.length} caso(s) ${escopo} (verifique o campo casoId)`;
  }
  return `nenhum caso foi executado: ${causa}. Um gate com 0 casos não avalia nada; corrija o filtro ou use --permitir-vazio para aceitar a execução vazia`;
}

async function executar(v: Record<string, unknown>, io: IO, suitePadrao?: string): Promise<Execucao> {
  const caminhoSuite = (v.suite as string | undefined) ?? suitePadrao;
  if (!caminhoSuite) throw new ErroUso('informe --suite <arquivo.yaml|json>');
  const exigirMesmaEntrada = Boolean(v['exigir-mesma-entrada']);
  if (exigirMesmaEntrada && !v.trajetorias) throw new ErroUso('--exigir-mesma-entrada só vale com --trajetorias');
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
  const tags = (v.tags as string | undefined)?.split(',').map((t) => t.trim()).filter(Boolean);
  const idsGravados = new Set(trajetorias?.map((t) => t.casoId));
  const semTrajetoria = trajetorias
    ? suite.casos.filter((c) => (!tags?.length || c.tags.some((t) => tags.includes(t))) && !idsGravados.has(c.id)).map((c) => c.id)
    : [];
  const relatorio = await executarSuite({
    suite,
    ambiente,
    trajetorias,
    juiz,
    concorrencia: numero(v.concorrencia as string | undefined, 'concorrencia', { inteiro: true, positivo: true }) ?? 4,
    timeoutMs: numero(v['timeout-ms'] as string | undefined, 'timeout-ms', { positivo: true }) ?? 30_000,
    tags,
    incluirTrajetorias: salvar,
    exigirMesmaEntrada,
  });
  const avisos = avisosDeEntrada(relatorio);
  for (const a of avisos) io.err(`aviso: ${a}\n`);
  if (avisos.length && !exigirMesmaEntrada) io.err('aviso: use --exigir-mesma-entrada para reprovar esses casos (recomendado no CI)\n');
  if (relatorio.casos.length === 0 && !v['permitir-vazio']) throw new ErroUso(motivoVazio(suite, tags));
  return { relatorio, suite, ...(tags?.length ? { tags } : {}), semTrajetoria };
}

/** Porcentagem com até 4 casas, sem zeros à direita ("66.6667%", "90%"). */
const pct = (v: number) => `${Number((v * 100).toFixed(4))}%`;

/** Lê o baseline do gate. Sem nenhum caso, ele aprovaria qualquer coisa. */
async function lerBaselineDoGate(caminho: string, v: Record<string, unknown>): Promise<Baseline> {
  const b = await lerBaseline(caminho);
  if (Object.keys(b.casos).length === 0 && !v['permitir-vazio']) throw new ErroUso(`${caminho} não tem nenhum caso; gere o baseline de novo com "avaliar baseline"`);
  return b;
}

async function cmdRun(v: Record<string, unknown>, io: IO): Promise<number> {
  // Valida flags numéricas antes de executar a suíte (erro de uso sai rápido).
  const min = numero(v['min-aprovacao'] as string | undefined, 'min-aprovacao', { max: 1 });
  const tol = tolerancias(v);
  // Variável não definida no CI (--baseline "$BASELINE") desligaria o gate, ou trocaria o replay pelo agente de exemplo.
  for (const flag of ['baseline', 'trajetorias']) {
    if (typeof v[flag] === 'string' && !v[flag].trim()) throw new ErroUso(`--${flag} está vazio: informe o arquivo ou retire a opção`);
  }
  const ex = await executar(v, io);
  const r = ex.relatorio;
  io.out(resumoTexto(r));
  const formatos = ((v.formatos as string | undefined) ?? 'json,md').split(',').map((f) => f.trim());
  const jsonl = v['salvar-trajetorias'] ? paraJsonl(r.casos.flatMap((c) => (c.trajetoria ? [c.trajetoria] : []))) : undefined;
  const dir = resolve(io.cwd, (v.saida as string | undefined) ?? 'relatorios');
  const arquivos = await gravarRelatorios(r, dir, formatos, jsonl);
  const vazias = r.casos.filter((c) => c.aprovado && !c.respostaFinal.trim()).map((c) => c.casoId);
  if (vazias.length) io.err(`aviso: ${vazias.length} caso(s) aprovado(s) com resposta final vazia: ${vazias.join(', ')} (para reprovar, declare "resposta" no caso ou em "padroes")\n`);
  io.out(`relatórios: ${arquivos.join(', ')}\n`);

  let codigo: number = SAIDA.OK;
  if (min !== undefined) {
    // Replay parcial não encolhe o mínimo em silêncio: sem --permitir-parcial, caso selecionado sem
    // trajetória gravada entra na conta como não aprovado.
    const faltando = v['permitir-parcial'] ? [] : ex.semTrajetoria;
    const total = r.resumo.total + faltando.length;
    // Conta exata: a taxa do relatório é arredondada e aprovaria 2/3 com mínimo 0,66667.
    const taxa = total ? r.resumo.aprovados / total : 0;
    if (taxa < min) {
      const motivo = faltando.length
        ? ` (${faltando.length} caso(s) sem trajetória gravada contam como não aprovados: ${faltando.join(', ')}; use --permitir-parcial para aceitar replay parcial)`
        : '';
      io.err(`✗ taxa de aprovação ${r.resumo.aprovados}/${total} (${pct(taxa)}) abaixo do mínimo ${pct(min)}${motivo}\n`);
      codigo = SAIDA.REGRESSAO;
    }
  }
  if (v.baseline) {
    const completo = await lerBaselineDoGate(resolve(io.cwd, v.baseline as string), v);
    // Replay parcial não encolhe o gate em silêncio: sem --permitir-parcial, caso selecionado sem
    // trajetória gravada continua no baseline e conta como removido (reprova, salvo --permitir-removidos).
    // Os casos fora de --tags saem do baseline pelas tags gravadas nele, e não pelas da suíte atual:
    // tirar a tag de um caso que passou a falhar não o tira do gate.
    const excluidos = v['permitir-parcial'] ? ex.semTrajetoria : [];
    if (ex.semTrajetoria.length && !v['permitir-parcial']) {
      io.err(
        `✗ ${ex.semTrajetoria.length} caso(s) sem trajetória gravada contam como removidos no gate: ${ex.semTrajetoria.join(', ')} (use --permitir-parcial para aceitar replay parcial)\n`,
      );
    }
    const filtrado = filtrarBaseline(completo, { excluidos, tags: ex.tags });
    const base = filtrado.baseline;
    const fora = Object.keys(completo.casos).length - Object.keys(base.casos).length;
    if (fora > 0) io.out(`baseline restrito ao escopo desta execução (${fora} caso(s) fora do filtro não entram na comparação)\n`);
    const c = comparar(base, criarBaseline(r, r.geradoEm), tol);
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
  if (v['permitir-vazio']) throw new ErroUso('--permitir-vazio não vale para "avaliar baseline": um baseline com 0 casos não tem uso');
  let b;
  if (v['de-relatorio']) {
    const caminho = resolve(io.cwd, v['de-relatorio'] as string);
    let dado: unknown;
    try {
      dado = JSON.parse(await readFile(caminho, 'utf8'));
    } catch (e) {
      throw new Error(`não foi possível ler ${caminho} como JSON: ${(e as Error).message}`, { cause: e });
    }
    b = paraBaseline(dado, caminho);
  } else {
    const { relatorio: r } = await executar(v, io);
    io.out(resumoTexto(r));
    b = criarBaseline(r);
  }
  await salvarBaseline(resolve(io.cwd, destino), b);
  io.out(`✓ baseline salvo em ${destino} (aprovação ${(b.metricas.taxaAprovacao * 100).toFixed(1)}%, nota ${b.metricas.notaMedia.toFixed(3)})\n`);
  return SAIDA.OK;
}

async function cmdComparar(v: Record<string, unknown>, io: IO): Promise<number> {
  if (!v.baseline || !v.atual) throw new ErroUso('informe --baseline <arq> e --atual <arq>');
  const tol = tolerancias(v);
  const base = await lerBaselineDoGate(resolve(io.cwd, v.baseline as string), v);
  const atual = await lerBaseline(resolve(io.cwd, v.atual as string));
  const c = comparar(base, atual, tol);
  io.out(comparacaoMarkdown(c, v.baseline as string));
  return c.passou ? SAIDA.OK : SAIDA.REGRESSAO;
}

async function cmdDemo(v: Record<string, unknown>, io: IO): Promise<number> {
  const dir = resolve(io.cwd, (v.saida as string | undefined) ?? join('relatorios', 'demo'));
  io.out('━━ Demo avaliacao-agentes (100% offline, modelo mock determinístico) ━━\n\n');
  io.out('1) Avaliando o agente de atendimento "loja" (versão segura)…\n');
  const { relatorio: bom } = await executar({ ...v, agente: 'loja', 'salvar-trajetorias': true }, io, SUITE_DEMO);
  io.out(resumoTexto(bom));
  await gravarRelatorios(bom, join(dir, 'loja'), ['json', 'md', 'html'], paraJsonl(bom.casos.flatMap((c) => (c.trajetoria ? [c.trajetoria] : []))));
  const baseline = criarBaseline(bom);
  await salvarBaseline(join(dir, 'baseline.json'), baseline);

  io.out('\n2) Avaliando "loja-regredido" (simula um novo prompt que obedece injeções, vaza PII e repete tools)…\n');
  const { relatorio: ruim } = await executar({ ...v, agente: 'loja-regredido' }, io, SUITE_DEMO);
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
