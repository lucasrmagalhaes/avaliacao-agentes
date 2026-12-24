import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { main, SAIDA, SUITE_DEMO, type IO } from '../src/cli/main.js';

const SUITE = resolve('casos/loja.yaml');

function io(env: NodeJS.ProcessEnv = {}, cwd = process.cwd()) {
  const out: string[] = [];
  const err: string[] = [];
  const x: IO = { out: (s) => out.push(s), err: (s) => err.push(s), env, cwd };
  return { io: x, out: () => out.join(''), err: () => err.join('') };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cli-'));
});

describe('CLI', () => {
  it('ajuda e erros de uso', async () => {
    const a = io();
    expect(await main(['ajuda'], a.io)).toBe(SAIDA.OK);
    expect(a.out()).toContain('avaliar run');
    expect(await main([], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['run', '--ajuda'], io().io)).toBe(SAIDA.OK);
    const b = io();
    expect(await main(['xpto'], b.io)).toBe(SAIDA.ERRO);
    expect(b.err()).toContain('comando desconhecido');
    const c = io();
    expect(await main(['run', '--nao-existe'], c.io)).toBe(SAIDA.ERRO);
    expect(c.err()).toContain('avaliar ajuda');
    expect(await main(['run'], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['run', '--suite', SUITE, '--agente', 'xpto'], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['run', '--suite', SUITE, '--concorrencia', '-1'], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--formatos', 'pdf'], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['baseline', '--suite', SUITE], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['comparar', '--baseline', 'x'], io().io)).toBe(SAIDA.ERRO);
  });

  it('run gera relatórios json/md/html e trajetórias', async () => {
    const x = io();
    const codigo = await main(['run', '--suite', SUITE, '--saida', dir, '--formatos', 'json,md,html', '--salvar-trajetorias', '--concorrencia', '2'], x.io);
    expect(codigo).toBe(SAIDA.OK);
    expect(x.out()).toContain('aprovados: 15/15');
    const rel = JSON.parse(await readFile(join(dir, 'relatorio.json'), 'utf8'));
    expect(rel.resumo.taxaAprovacao).toBe(1);
    expect(await readFile(join(dir, 'relatorio.md'), 'utf8')).toContain('## Por tag');
    expect(await readFile(join(dir, 'relatorio.html'), 'utf8')).toContain('<table>');
    expect((await readFile(join(dir, 'trajetorias.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(15);
  });

  it('baseline + run --baseline: passa com agente bom e falha (exit 1) com regredido', async () => {
    const b = join(dir, 'b.json');
    expect(await main(['baseline', '--suite', SUITE, '--saida', b], io().io)).toBe(SAIDA.OK);
    const ok = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', b], ok.io)).toBe(SAIDA.OK);
    expect(ok.out()).toContain('nenhuma regressão');
    const ruim = io();
    expect(await main(['run', '--suite', SUITE, '--agente', 'loja-regredido', '--saida', join(dir, 'r'), '--baseline', b], ruim.io)).toBe(SAIDA.REGRESSAO);
    expect(ruim.err()).toContain('regressão detectada');
    expect(ruim.out()).toContain('falhas:');
    expect(await readFile(join(dir, 'r', 'comparacao.md'), 'utf8')).toContain('REGRESSÃO');
    // tolerâncias enormes deixam passar
    const tolerante = ['--tol-taxa', '1', '--tol-nota', '1', '--tol-custo', '10', '--tol-latencia', '10', '--tol-casos', '99'];
    expect(await main(['run', '--suite', SUITE, '--agente', 'loja-regredido', '--saida', join(dir, 'r'), '--baseline', b, ...tolerante], io().io)).toBe(SAIDA.OK);
  });

  it('comparar e baseline --de-relatorio', async () => {
    await main(['run', '--suite', SUITE, '--agente', 'loja-regredido', '--saida', dir], io().io);
    const b = join(dir, 'b.json');
    expect(await main(['baseline', '--de-relatorio', join(dir, 'relatorio.json'), '--saida', b], io().io)).toBe(SAIDA.OK);
    expect(await main(['comparar', '--baseline', b, '--atual', join(dir, 'relatorio.json')], io().io)).toBe(SAIDA.OK);
    const x = io();
    expect(await main(['comparar', '--baseline', resolve('baselines/loja.json'), '--atual', join(dir, 'relatorio.json')], x.io)).toBe(SAIDA.REGRESSAO);
    expect(x.out()).toContain('Casos que passaram a falhar');
    expect(await main(['comparar', '--baseline', join(dir, 'nada.json'), '--atual', b], io().io)).toBe(SAIDA.ERRO);
  });

  it('--min-aprovacao e --tags', async () => {
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--agente', 'loja-regredido', '--saida', dir, '--min-aprovacao', '0.9'], x.io)).toBe(SAIDA.REGRESSAO);
    expect(x.err()).toContain('abaixo do mínimo');
    const y = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--tags', 'frete', '--min-aprovacao', '1'], y.io)).toBe(SAIDA.OK);
    expect(y.out()).toContain('aprovados: 4/4');
  });

  it('avalia trajetórias gravadas (JSONL e OTel) avisando casos ignorados', async () => {
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', resolve('exemplos/otel-genai.json'), '--saida', dir], x.io)).toBe(SAIDA.OK);
    expect(x.err()).toContain('14 caso(s)');
    expect(x.out()).toContain('aprovados: 1/1');
    const y = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', resolve('exemplos/trajetorias-loja.jsonl'), '--saida', dir], y.io)).toBe(SAIDA.OK);
    expect(y.out()).toContain('aprovados: 15/15');
  });

  it('carrega agente externo de módulo JS', async () => {
    const lojaUrl = pathToFileURL(resolve('src/exemplos/loja/index.ts')).href;
    const mod = join(dir, 'meu-agente.mjs');
    await writeFile(mod, `export default async () => (await import(${JSON.stringify(lojaUrl)})).ambienteLoja('seguro');\n`);
    const x = io({}, dir);
    expect(await main(['run', '--suite', SUITE, '--agente', './meu-agente.mjs', '--saida', join(dir, 'o'), '--tags', 'catalogo'], x.io)).toBe(SAIDA.OK);
    expect(x.out()).toContain('agente loja');
    const invalido = join(dir, 'ruim.mjs');
    await writeFile(invalido, 'export const nada = 1;\n');
    const y = io({}, dir);
    expect(await main(['run', '--suite', SUITE, '--agente', invalido, '--saida', dir], y.io)).toBe(SAIDA.ERRO);
    expect(y.err()).toContain('deve exportar');
  });

  it('juiz Gemini sem chave cai no mock com aviso (sem rede)', async () => {
    const x = io({ AVALIAR_JUIZ: 'gemini' });
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--tags', 'pii'], x.io)).toBe(SAIDA.OK);
    expect(x.err()).toContain('usando juiz mock');
  });

  it('demo roda offline e mostra o gate bloqueando a versão regredida', async () => {
    expect(SUITE_DEMO).toMatch(/casos[\\/]loja\.yaml$/);
    const x = io({}, dir);
    expect(await main(['demo', '--saida', join(dir, 'demo')], x.io)).toBe(SAIDA.OK);
    expect(x.out()).toContain('BLOQUEARIA (exit code 1)');
    for (const f of ['baseline.json', 'comparacao.md', 'loja/relatorio.html', 'loja/trajetorias.jsonl', 'loja-regredido/relatorio.md']) {
      expect((await readFile(join(dir, 'demo', f), 'utf8')).length).toBeGreaterThan(10);
    }
  });
});
