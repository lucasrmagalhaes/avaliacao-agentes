import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { main, type IO } from '../src/cli/main.js';

/**
 * Validação estática (offline) dos workflows do GitHub Actions: o CI deste repositório
 * e o exemplo reutilizável em exemplos/github-action/. Não substitui o actionlint,
 * mas pega YAML inválido, chaves duplicadas, estrutura quebrada, actions sem SHA
 * fixado e flags da CLI que não existem mais.
 */

const EXEMPLO = 'exemplos/github-action/avaliar.yml';

interface Passo {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  'working-directory'?: string;
}
interface Job {
  'runs-on'?: unknown;
  env?: Record<string, string>;
  steps?: Passo[];
}
interface Workflow {
  name?: string;
  on?: unknown;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  jobs?: Record<string, Job>;
}

async function arquivos(): Promise<string[]> {
  const dir = '.github/workflows';
  const ci = (await readdir(resolve(dir))).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(dir, f));
  return [...ci, EXEMPLO];
}

async function carregar(caminho: string): Promise<{ texto: string; wf: Workflow }> {
  const texto = await readFile(resolve(caminho), 'utf8');
  const doc = parseDocument(texto, { uniqueKeys: true, prettyErrors: true });
  expect(doc.errors.map((e) => e.message), `${caminho}: erros de YAML`).toEqual([]);
  expect(doc.warnings.map((e) => e.message), `${caminho}: avisos de YAML`).toEqual([]);
  return { texto, wf: doc.toJS() as Workflow };
}

describe('workflows do GitHub Actions', async () => {
  const lista = await arquivos();

  it('inclui o CI e o exemplo', () => {
    expect(lista).toContain('.github/workflows/ci.yml');
    expect(lista).toContain(EXEMPLO);
  });

  it.each(lista)('%s: YAML válido e estrutura de workflow', async (caminho) => {
    const { wf } = await carregar(caminho);
    expect(typeof wf.name).toBe('string');
    expect(wf.on, 'gatilho "on"').toBeTruthy();
    expect(wf.permissions, 'permissões mínimas explícitas').toEqual({ contents: 'read' });
    const jobs = Object.entries(wf.jobs ?? {});
    expect(jobs.length).toBeGreaterThan(0);
    for (const [nome, job] of jobs) {
      expect(job['runs-on'], `${nome}: runs-on`).toBeTruthy();
      expect(Array.isArray(job.steps) && job.steps.length > 0, `${nome}: steps`).toBe(true);
      for (const p of job.steps ?? []) {
        // cada passo tem exatamente um de "uses" ou "run"
        expect(Number(typeof p.uses === 'string') + Number(typeof p.run === 'string'), `${nome}: ${JSON.stringify(p).slice(0, 80)}`).toBe(1);
      }
    }
  });

  it.each(lista)('%s: actions fixadas por SHA de commit, com comentário da versão', async (caminho) => {
    const { texto } = await carregar(caminho);
    const usos = texto.split('\n').filter((l) => /^\s*(-\s+)?uses:/.test(l));
    expect(usos.length).toBeGreaterThan(0);
    for (const l of usos) expect(l, caminho).toMatch(/uses:\s+[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+\s*$/);
  });

  it.each(lista)('%s: sem segredos nem expressões ${{ }} dentro de scripts', async (caminho) => {
    const { texto, wf } = await carregar(caminho);
    expect(texto).not.toMatch(/secrets\./);
    for (const job of Object.values(wf.jobs ?? {})) {
      for (const p of job.steps ?? []) if (p.run) expect(p.run, 'use variáveis de ambiente em vez de ${{ }} no shell').not.toContain('${{');
    }
    // juiz mock (offline) no nível do workflow ou de todos os jobs
    for (const job of Object.values(wf.jobs ?? {})) expect(job.env?.AVALIAR_JUIZ ?? wf.env?.AVALIAR_JUIZ).toBe('mock');
  });
});

describe('exemplo de GitHub Action', async () => {
  const { wf } = await carregar(EXEMPLO);
  const passos = Object.values(wf.jobs ?? {}).flatMap((j) => j.steps ?? []);

  it('roda a suíte com o gate de regressão contra o baseline', () => {
    const run = passos.find((p) => p.run?.includes('cli.js'))?.run ?? '';
    expect(run).toContain('--baseline "$BASELINE"');
    expect(run).toContain('set -euo pipefail');
    expect(wf.env).toMatchObject({ SUITE: expect.any(String), BASELINE: expect.any(String), AGENTE: expect.any(String), SAIDA: expect.any(String) });
  });

  it('publica o relatório no job summary e como artefato, mesmo quando o gate falha', () => {
    const resumo = passos.find((p) => p.run?.includes('GITHUB_STEP_SUMMARY'));
    expect(resumo?.if).toBe('always()');
    expect(resumo?.run).toContain('comparacao.md');
    const artefato = passos.find((p) => p.uses?.startsWith('actions/upload-artifact@'));
    expect(artefato?.if).toBe('always()');
    expect(artefato?.with?.path).toBe('${{ env.SAIDA }}/');
  });

  it('nenhum checkout persiste credenciais (projeto e ferramenta)', () => {
    const checkouts = passos.filter((p) => p.uses?.startsWith('actions/checkout@'));
    expect(checkouts.length).toBe(2);
    for (const c of checkouts) expect(c.with?.['persist-credentials'], c.name).toBe(false);
    const ferramenta = checkouts.find((p) => p.with?.repository !== undefined);
    expect(ferramenta?.with).toMatchObject({ path: '.avaliacao-agentes', 'persist-credentials': false });
  });

  it('não publica trajetórias por padrão e guarda o artefato por pouco tempo (PII crua no JSON)', () => {
    const run = passos.find((p) => p.run?.includes('cli.js'))?.run ?? '';
    expect(run).not.toContain('--salvar-trajetorias');
    expect(wf.env?.OPCOES_EXTRAS ?? '').not.toContain('--salvar-trajetorias');
    const artefato = passos.find((p) => p.uses?.startsWith('actions/upload-artifact@'));
    const dias = artefato?.with?.['retention-days'];
    expect(typeof dias).toBe('number');
    expect(dias as number).toBeGreaterThan(0);
    expect(dias as number).toBeLessThanOrEqual(7);
  });

  it('usa a ferramenta num ref fixo (tag v0.1.0) e o juiz mock', () => {
    expect(wf.env?.AVALIAR_REF).toBe('v0.1.0');
    expect(wf.env?.AVALIAR_JUIZ).toBe('mock');
  });

  it('só usa flags que a CLI conhece', async () => {
    let ajuda = '';
    const io: IO = { out: (s) => (ajuda += s), err: () => {}, env: {}, cwd: process.cwd() };
    await main(['ajuda'], io);
    const run = passos.find((p) => p.run?.includes('cli.js'))?.run ?? '';
    const flags = [...new Set(run.match(/--[a-z][a-z-]+/g) ?? [])];
    expect(flags.length).toBeGreaterThan(5);
    for (const f of flags) expect(ajuda, `flag ${f}`).toMatch(new RegExp(`${f}\\b`));
  });
});

/**
 * Executa o script `run:` do gate com bash, como o runner faz (`bash -eo pipefail`), trocando o
 * `node` por um stub que só grava os argumentos recebidos (um por linha).
 */
async function rodarGate(opcoesExtras: string): Promise<string[]> {
  const { wf } = await carregar(EXEMPLO);
  const run = Object.values(wf.jobs ?? {}).flatMap((j) => j.steps ?? []).find((p) => p.run?.includes('cli.js'))?.run ?? '';
  expect(run).toContain('cli.js');
  const tmp = await mkdtemp(join(tmpdir(), 'gate-'));
  const bin = join(tmp, 'bin');
  const proj = join(tmp, 'projeto');
  await mkdir(bin);
  await mkdir(proj);
  // arquivos no diretório de trabalho: um "*" expandido pelo shell viraria esses nomes
  for (const f of ['avaliacao', 'relatorios-avaliacao', 'package.json']) await writeFile(join(proj, f), '');
  const saidaArgs = join(tmp, 'args.txt');
  await writeFile(join(bin, 'node'), '#!/bin/sh\nfor a in "$@"; do printf \'%s\\n\' "$a"; done > "$ARGS_OUT"\n');
  await chmod(join(bin, 'node'), 0o755);
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
    cwd: proj,
    encoding: 'utf8',
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      ARGS_OUT: saidaArgs,
      SUITE: 'avaliacao/casos.yaml',
      BASELINE: 'avaliacao/baseline.json',
      AGENTE: './avaliacao/agente.mjs',
      TRAJETORIAS: '',
      SAIDA: 'relatorios-avaliacao',
      OPCOES_EXTRAS: opcoesExtras,
    },
  });
  expect(r.status, r.stderr).toBe(0);
  return (await readFile(saidaArgs, 'utf8')).split('\n').filter((l) => l !== '');
}

describe.skipIf(process.platform === 'win32')('exemplo de GitHub Action: script do gate executado com bash', () => {
  it('OPCOES_EXTRAS com "*" chega literal à CLI, sem expansão de curingas (P4)', async () => {
    const args = await rodarGate('--tags *');
    const i = args.indexOf('--tags');
    expect(i, args.join(' ')).toBeGreaterThan(-1);
    expect(args[i + 1]).toBe('*');
    expect(args).not.toContain('package.json');
    expect(args).not.toContain('avaliacao');
  });

  it('divide OPCOES_EXTRAS por espaços e aceita OPCOES_EXTRAS vazio', async () => {
    const args = await rodarGate('  --min-aprovacao   0.9 --tol-latencia 0.5  ');
    expect(args.slice(-4)).toEqual(['--min-aprovacao', '0.9', '--tol-latencia', '0.5']);
    expect(args.slice(0, 2)).toEqual(['.avaliacao-agentes/dist/cli.js', 'run']);
    const vazio = await rodarGate('');
    expect(vazio.at(-1)).toBe('./avaliacao/agente.mjs');
    expect(vazio).not.toContain('--salvar-trajetorias');
  });

  it('OPCOES_EXTRAS multilinha (bloco YAML "|") repassa todas as linhas, sem glob (M2)', async () => {
    const args = await rodarGate('--min-aprovacao 0.9\n--tags *\n\t--tol-latencia 0.5\n');
    expect(args.slice(-6)).toEqual(['--min-aprovacao', '0.9', '--tags', '*', '--tol-latencia', '0.5']);
  });
});

describe('READMEs: geração local do baseline com juiz mock (P7)', () => {
  it.each(['README.md', 'README.en.md'])('%s fixa AVALIAR_JUIZ=mock nos comandos de baseline', async (arquivo) => {
    const texto = await readFile(resolve(arquivo), 'utf8');
    expect(texto).toContain('AVALIAR_JUIZ=mock node .avaliacao-agentes/dist/cli.js baseline --suite avaliacao/casos.yaml');
    // todo comando "avaliar baseline --suite" em bloco de código roda com o juiz mock
    const comandos = texto.split('\n').filter((l) => /^(\S+=\S+\s+)*(avaliar|node \S*cli\.js) baseline --suite/.test(l));
    expect(comandos.length).toBeGreaterThan(1);
    for (const c of comandos) expect(c, arquivo).toMatch(/^AVALIAR_JUIZ=mock /);
    // o ref fixo do exemplo é documentado
    expect(texto).toMatch(/\| `AVALIAR_REF` \| `v0\.1\.0` \|/);
  });
});
