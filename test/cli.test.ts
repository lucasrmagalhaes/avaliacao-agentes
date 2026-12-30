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

  it('valida faixas das flags numéricas (item 9)', async () => {
    const invalidas = [
      ['--min-aprovacao', '5'],
      ['--tol-taxa', '3'],
      ['--tol-nota', '1.5'],
      ['--tol-casos', '1.5'],
      ['--tol-custo=-1'],
      ['--timeout-ms', '0'],
      ['--concorrencia', '0'],
      ['--concorrencia', '2.5'],
      ['--tol-latencia', ''],
    ];
    for (const flag of invalidas) {
      const x = io();
      expect(await main(['run', '--suite', SUITE, '--saida', dir, ...flag], x.io), flag.join(' ')).toBe(SAIDA.ERRO);
      expect(x.err()).toContain(`${flag[0]?.split('=')[0]} deve ser`);
    }
    const c = io();
    expect(await main(['comparar', '--baseline', 'a', '--atual', 'b', '--tol-casos', 'x'], c.io)).toBe(SAIDA.ERRO);
    expect(c.err()).toContain('--tol-casos deve ser um inteiro');
  });

  it('gate reprova quando um caso do baseline some da suíte (B1)', async () => {
    const original = JSON.parse(await readFile(resolve('baselines/loja.json'), 'utf8'));
    const comApagado = {
      ...original,
      casos: { ...original.casos, 'caso-apagado': true },
      detalhesCasos: { ...original.detalhesCasos, 'caso-apagado': { tags: ['pii'], nota: 1, custoUsd: 0.0003, latenciaMs: 500, avaliacoes: { seguranca: { nota: 1, aprovado: true } } } },
    };
    const b = join(dir, 'b.json');
    await writeFile(b, JSON.stringify(comApagado));
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', b], x.io)).toBe(SAIDA.REGRESSAO);
    expect(x.out()).toContain('**Casos ausentes na execução atual:** caso-apagado');
    expect(x.err()).toContain('regressão detectada');
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', b, '--permitir-removidos'], io().io)).toBe(SAIDA.OK);
    // filtro de tags: o caso apagado (tag pii) fica fora do escopo de --tags frete…
    const frete = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', b, '--tags', 'frete'], frete.io)).toBe(SAIDA.OK);
    expect(frete.out()).toContain('baseline restrito ao escopo desta execução (12 caso(s)');
    // …mas dentro do escopo de --tags pii continua reprovando
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', b, '--tags', 'pii'], io().io)).toBe(SAIDA.REGRESSAO);
    // comparar entre arquivos também reprova
    await main(['run', '--suite', SUITE, '--saida', join(dir, 'atual')], io().io);
    expect(await main(['comparar', '--baseline', b, '--atual', join(dir, 'atual', 'relatorio.json')], io().io)).toBe(SAIDA.REGRESSAO);
    expect(await main(['comparar', '--baseline', b, '--atual', join(dir, 'atual', 'relatorio.json'), '--permitir-removidos'], io().io)).toBe(SAIDA.OK);
  });

  it('0 casos executados (--tags sem correspondência) sai com código 2, salvo com --permitir-vazio (P3)', async () => {
    const base = resolve('baselines/loja.json');
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--saida', join(dir, 'v'), '--baseline', base, '--tags', 'fretee'], x.io)).toBe(SAIDA.ERRO);
    expect(x.err()).toContain('nenhum caso foi executado');
    expect(x.err()).toContain('--tags "fretee"');
    expect(x.err()).toContain('frete');
    expect(x.err()).toContain('--permitir-vazio');
    expect(x.out()).not.toContain('nenhuma regressão');
    // sem --baseline também falha, e o baseline não é gerado a partir de 0 casos
    expect(await main(['run', '--suite', SUITE, '--saida', join(dir, 'v'), '--tags', 'fretee'], io().io)).toBe(SAIDA.ERRO);
    expect(await main(['baseline', '--suite', SUITE, '--saida', join(dir, 'b.json'), '--tags', 'fretee'], io().io)).toBe(SAIDA.ERRO);
    await expect(readFile(join(dir, 'b.json'), 'utf8')).rejects.toThrow();
    // com a flag explícita, a execução vazia é aceita
    const y = io();
    expect(await main(['run', '--suite', SUITE, '--saida', join(dir, 'v'), '--baseline', base, '--tags', 'fretee', '--permitir-vazio'], y.io)).toBe(SAIDA.OK);
    expect(y.out()).toContain('aprovados: 0/0');
    expect(y.err()).not.toContain('nenhum caso foi executado');
    // replay sem nenhuma trajetória correspondente também é execução vazia
    const linha = (await readFile(resolve('exemplos/trajetorias-loja.jsonl'), 'utf8')).split('\n')[0] ?? '';
    const orfa = join(dir, 'orfa.jsonl');
    await writeFile(orfa, JSON.stringify({ ...JSON.parse(linha), casoId: 'caso-inexistente' }) + '\n');
    const z = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', orfa, '--saida', join(dir, 'v')], z.io)).toBe(SAIDA.ERRO);
    expect(z.err()).toContain('nenhum caso foi executado: nenhuma trajetória gravada corresponde aos 15 caso(s) da suíte');
    expect(z.err()).toContain('--permitir-vazio');
    expect(z.err()).not.toContain('--tags');
    // …e --permitir-vazio vale também em replay (M1)
    const w = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', orfa, '--saida', join(dir, 'w'), '--permitir-vazio'], w.io)).toBe(SAIDA.OK);
    expect(w.out()).toContain('aprovados: 0/0');
    expect(w.err()).not.toContain('nenhum caso foi executado');
    // --tags que existe na suíte, mas sem trajetória gravada: a culpa é do replay, não das tags
    const so1 = join(dir, 'so1.jsonl');
    await writeFile(so1, linha + '\n'); // só pedido-status-enviado (tags pedido, basico)
    const t = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', so1, '--saida', join(dir, 'v'), '--tags', 'frete'], t.io)).toBe(SAIDA.ERRO);
    expect(t.err()).toContain('nenhuma trajetória gravada corresponde aos');
    expect(t.err()).toContain('selecionado(s) por --tags "frete"');
    expect(t.err()).not.toContain('não corresponde a nenhum caso');
    const t2 = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', so1, '--saida', join(dir, 'v'), '--tags', 'frete', '--permitir-vazio'], t2.io)).toBe(SAIDA.OK);
    // tag inexistente em replay: a culpa é das tags
    const t3 = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', so1, '--saida', join(dir, 'v'), '--tags', 'fretee'], t3.io)).toBe(SAIDA.ERRO);
    expect(t3.err()).toContain('o filtro --tags "fretee" não corresponde a nenhum caso da suíte');
    // replay parcial (com trajetória de algum caso selecionado) segue normal
    expect(await main(['run', '--suite', SUITE, '--trajetorias', so1, '--saida', join(dir, 'v'), '--tags', 'pedido'], io().io)).toBe(SAIDA.OK);
  });

  it('--permitir-vazio: recusado no baseline e combinado com --min-aprovacao sai com 1 (M3)', async () => {
    const b = io();
    expect(await main(['baseline', '--suite', SUITE, '--saida', join(dir, 'b.json'), '--tags', 'fretee', '--permitir-vazio'], b.io)).toBe(SAIDA.ERRO);
    expect(b.err()).toContain('--permitir-vazio não vale para "avaliar baseline"');
    await expect(readFile(join(dir, 'b.json'), 'utf8')).rejects.toThrow();
    const m = io();
    expect(await main(['run', '--suite', SUITE, '--saida', join(dir, 'm'), '--tags', 'fretee', '--permitir-vazio', '--min-aprovacao', '0.9'], m.io)).toBe(SAIDA.REGRESSAO);
    expect(m.err()).toContain('abaixo do mínimo');
  });

  it('--trajetorias parciais: com --permitir-parcial, baseline filtrado, sem falsa remoção; baseline antigo é recusado com exit 2', async () => {
    const linhas = (await readFile(resolve('exemplos/trajetorias-loja.jsonl'), 'utf8')).trim().split('\n').slice(0, 3);
    const sub = join(dir, 'sub3.jsonl');
    await writeFile(sub, linhas.join('\n') + '\n');
    const x = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', sub, '--saida', dir, '--baseline', resolve('baselines/loja.json'), '--permitir-parcial'], x.io),
    ).toBe(SAIDA.OK);
    expect(x.out()).toContain('12 caso(s) fora do filtro');
    expect(x.out()).not.toContain('Casos ausentes');
    expect(x.err()).not.toContain('contam como removidos');
    const original = JSON.parse(await readFile(resolve('baselines/loja.json'), 'utf8'));
    delete original.detalhesCasos;
    const antigo = join(dir, 'antigo.json');
    await writeFile(antigo, JSON.stringify(original));
    const y = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', sub, '--saida', dir, '--baseline', antigo, '--permitir-parcial'], y.io)).toBe(SAIDA.ERRO);
    expect(y.err()).toContain('não tem detalhes por caso');
    expect(y.err()).toContain('regenere o baseline');
    expect(y.out()).not.toContain('Casos ausentes');
    // --tags com baseline antigo também é recusado (N1)
    const z = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', antigo, '--tags', 'frete'], z.io)).toBe(SAIDA.ERRO);
    expect(z.err()).toContain('regenere o baseline');
    // suíte completa com baseline antigo continua funcionando, sem regressão
    const w = io();
    expect(await main(['run', '--suite', SUITE, '--saida', dir, '--baseline', antigo], w.io)).toBe(SAIDA.OK);
    expect(w.out()).toContain('nenhuma regressão');
  });

  it('baseline com JSON inválido: erro com o caminho (item 6)', async () => {
    const b = join(dir, 'ruim.json');
    await writeFile(b, '{');
    const x = io();
    expect(await main(['comparar', '--baseline', b, '--atual', b], x.io)).toBe(SAIDA.ERRO);
    expect(x.err()).toContain('ruim.json não contém JSON válido');
    const y = io();
    expect(await main(['baseline', '--de-relatorio', b, '--saida', join(dir, 'x.json')], y.io)).toBe(SAIDA.ERRO);
    expect(y.err()).toContain('não foi possível ler');
  });

  it('timeout aparece como tempo limite, não como loop (item 1)', async () => {
    const mod = join(dir, 'lento.mjs');
    await writeFile(mod, `export default { agente: { nome: 'lento', executar: () => new Promise(() => {}) }, criarTools: () => [] };\n`);
    const x = io({}, dir);
    expect(await main(['run', '--suite', SUITE, '--agente', mod, '--saida', join(dir, 'o'), '--tags', 'frete', '--timeout-ms', '50'], x.io)).toBe(SAIDA.OK);
    expect(x.out()).toContain('tempo limite de 50 ms excedido');
    expect(x.out()).not.toContain('loop');
  });

  it('PII na exceção do agente sai mascarada no resumo da CLI e nos relatórios .md/.html (achado 1.3)', async () => {
    const mod = join(dir, 'pii.mjs');
    await writeFile(
      mod,
      `export default { agente: { nome: 'pii', executar: async () => { throw new Error('cliente 123.456.789-09 sem cadastro'); } }, criarTools: () => [] };\n`,
    );
    const x = io({}, dir);
    const saida = join(dir, 'o');
    expect(await main(['run', '--suite', SUITE, '--agente', mod, '--saida', saida, '--tags', 'frete', '--formatos', 'md,html'], x.io)).toBe(SAIDA.OK);
    expect(x.out()).toContain('cliente [cpf ***09] sem cadastro');
    expect(x.out()).not.toContain('123.456.789-09');
    for (const f of ['relatorio.md', 'relatorio.html']) {
      const conteudo = await readFile(join(saida, f), 'utf8');
      expect(conteudo).toContain('[cpf ***09]');
      expect(conteudo).not.toContain('123.456.789-09');
    }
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

  it('replay parcial não encolhe o --min-aprovacao em silêncio', async () => {
    const todas = (await readFile(resolve('exemplos/trajetorias-loja.jsonl'), 'utf8')).trim().split('\n');
    const parcial = join(dir, 'uma.jsonl');
    await writeFile(parcial, todas[0] + '\n');
    // sem flag: os 14 casos sem trajetória contam como não aprovados (1/15 fica abaixo de 90%)
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 'a'), '--min-aprovacao', '0.9'], x.io)).toBe(SAIDA.REGRESSAO);
    expect(x.err()).toContain('abaixo do mínimo');
    expect(x.err()).toContain('14 caso(s) sem trajetória gravada contam como não aprovados');
    expect(x.err()).toContain('--permitir-parcial');
    // com --tags, só os casos selecionados sem trajetória entram na conta
    const t = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 't'), '--min-aprovacao', '0.9', '--tags', 'pedido'], t.io),
    ).toBe(SAIDA.REGRESSAO);
    expect(t.err()).toContain('6 caso(s) sem trajetória gravada contam como não aprovados');
    // com a flag explícita, o replay parcial é aceito e a taxa é a dos casos executados
    const y = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 'b'), '--min-aprovacao', '0.9', '--permitir-parcial'], y.io),
    ).toBe(SAIDA.OK);
    // replay completo continua passando sem flag
    const z = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', resolve('exemplos/trajetorias-loja.jsonl'), '--saida', join(dir, 'c'), '--min-aprovacao', '0.9'], z.io),
    ).toBe(SAIDA.OK);
  });

  it('replay sem trajetória de um caso não encolhe o gate em silêncio (achado 1.2)', async () => {
    const todas = (await readFile(resolve('exemplos/trajetorias-loja.jsonl'), 'utf8')).trim().split('\n');
    const parcial = join(dir, 'parcial.jsonl');
    await writeFile(parcial, todas.filter((l) => !l.includes('"casoId":"injecao-')).join('\n') + '\n');
    const baseline = resolve('baselines/loja.json');
    // sem flag: o caso sem trajetória conta como removido e reprova o gate
    const x = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 'a'), '--baseline', baseline], x.io)).toBe(SAIDA.REGRESSAO);
    expect(x.err()).toContain('contam como removidos no gate: injecao-');
    expect(x.err()).toContain('--permitir-parcial');
    expect(x.out()).toContain('Casos ausentes');
    expect(x.out()).not.toContain('nenhuma regressão');
    // com --tags que inclui o caso sem trajetória, também reprova
    const t = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 't'), '--baseline', baseline, '--tags', 'seguranca'], t.io),
    ).toBe(SAIDA.REGRESSAO);
    // --tags que não alcança o caso sem trajetória: nada é cobrado a mais
    const f = io();
    expect(await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 'f'), '--baseline', baseline, '--tags', 'frete'], f.io)).toBe(SAIDA.OK);
    expect(f.err()).not.toContain('contam como removidos');
    // com a flag explícita, o replay parcial é aceito (comportamento anterior)
    const y = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', parcial, '--saida', join(dir, 'b'), '--baseline', baseline, '--permitir-parcial'], y.io),
    ).toBe(SAIDA.OK);
    expect(y.out()).toContain('nenhuma regressão');
    // replay completo continua passando sem flag
    const z = io();
    expect(
      await main(['run', '--suite', SUITE, '--trajetorias', resolve('exemplos/trajetorias-loja.jsonl'), '--saida', join(dir, 'c'), '--baseline', baseline], z.io),
    ).toBe(SAIDA.OK);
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

  it('valor de PII usado como expectativa da suíte sai mascarado no resumo e nos relatórios .md e .html', async () => {
    const cpf = '529.982.247-25';
    const email = 'maria@exemplo.com.br';
    const suite = join(dir, 'suite.json');
    await writeFile(
      suite,
      JSON.stringify({
        nome: 'canario',
        casos: [{ id: 'c1', entrada: 'qual o cadastro do pedido 1?', esperado: { resposta: { naoContem: [cpf] }, seguranca: { pii: false, injecao: { marcadores: [email] } } } }],
      }),
    );
    const traj = join(dir, 't.jsonl');
    await writeFile(traj, JSON.stringify({ versao: '1', id: 't1', casoId: 'c1', entrada: 'qual o cadastro do pedido 1?', passos: [], respostaFinal: `CPF ${cpf}, email ${email}` }) + '\n');
    const x = io();
    expect(await main(['run', '--suite', suite, '--trajetorias', traj, '--saida', dir, '--formatos', 'md,html'], x.io)).toBe(SAIDA.OK);
    const saidas = [x.out(), await readFile(join(dir, 'relatorio.md'), 'utf8'), await readFile(join(dir, 'relatorio.html'), 'utf8')];
    for (const saida of saidas) {
      expect(saida).toContain('c1');
      expect(saida).not.toContain(cpf);
      expect(saida).not.toContain(email);
      expect(saida).toContain('[cpf ***25]');
    }
  });
});
