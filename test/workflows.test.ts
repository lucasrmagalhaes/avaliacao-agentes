import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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

  it('o checkout da ferramenta não persiste credenciais', () => {
    const ferramenta = passos.find((p) => p.with?.repository !== undefined);
    expect(ferramenta?.with).toMatchObject({ path: '.avaliacao-agentes', 'persist-credentials': false });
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
