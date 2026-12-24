import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { montarRelatorio } from '../src/relatorio/agregar.js';
import type { ResultadoCaso } from '../src/relatorio/tipos.js';
import { comparacaoMarkdown, comparar, criarBaseline, ErroBaselineSemDetalhes, filtrarBaseline, lerBaseline, paraBaseline, salvarBaseline, type Baseline } from '../src/regressao/index.js';

const base: Baseline = {
  versao: '1',
  tipo: 'baseline',
  suite: 's',
  agente: 'a',
  criadoEm: 'x',
  metricas: { taxaAprovacao: 0.9, notaMedia: 0.95, custoMedioUsd: 0.001, latenciaP95Ms: 1000, porAvaliador: { seguranca: 1 }, porTag: { pii: 1 } },
  casos: { c1: true, c2: false, c3: true },
};
const com = (m: Partial<Baseline['metricas']>, casos: Record<string, boolean> = base.casos): Baseline => ({
  ...base,
  metricas: { ...base.metricas, ...m },
  casos,
});

describe('comparação com baseline', () => {
  it('passa quando estável e dentro das tolerâncias', () => {
    const c = comparar(base, com({ taxaAprovacao: 0.86, notaMedia: 0.94, custoMedioUsd: 0.0011, latenciaP95Ms: 1200 }));
    expect(c.passou).toBe(true);
    expect(c.regressoes).toEqual([]);
  });

  it('detecta queda de qualidade, aumento de custo/latência e casos regredidos', () => {
    const c = comparar(
      base,
      com({ taxaAprovacao: 0.5, custoMedioUsd: 0.002, latenciaP95Ms: 2000, porAvaliador: { seguranca: 0.5 }, porTag: { pii: 0 } }, { c1: false, c2: true, c4: true }),
    );
    expect(c.passou).toBe(false);
    expect(c.regressoes.map((r) => r.metrica)).toEqual(['taxaAprovacao', 'avaliador:seguranca', 'tag:pii', 'custoMedioUsd', 'latenciaP95Ms']);
    expect(c.casosRegredidos).toEqual(['c1']);
    expect(c.casosCorrigidos).toEqual(['c2']);
    expect(c.casosNovos).toEqual(['c4']);
    expect(c.casosRemovidos).toEqual(['c3']);
    const md = comparacaoMarkdown(c);
    expect(md).toContain('❌ REGRESSÃO DETECTADA');
    expect(md).toContain('| latenciaP95Ms | 1000 ms | 2000 ms | +1000 ms | 🔻 regrediu |');
    expect(md).toContain('**Casos corrigidos:** c2');
    expect(md).toContain('**Casos novos (sem baseline):** c4');
    expect(md).toContain('**Casos ausentes na execução atual:** c3');
  });

  it('tolerâncias configuráveis e caso regredido isolado', () => {
    const atual = com({}, { c1: false, c2: false, c3: true });
    expect(comparar(base, atual).passou).toBe(false);
    expect(comparar(base, atual, { casosRegredidos: 1 }).passou).toBe(true);
    expect(comparar(base, com({ notaMedia: 0.9 }), { nota: 0.1 }).passou).toBe(true);
    const md = comparacaoMarkdown(comparar(base, com({ notaMedia: 0.99 })), 'b.json');
    expect(md).toContain('✅ sem regressões');
    expect(md).toContain('🔺 melhorou');
  });

  it('custo zero no baseline: qualquer custo é regressão', () => {
    const zero = com({ custoMedioUsd: 0 });
    expect(comparar(zero, com({ custoMedioUsd: 0.0001 })).passou).toBe(false);
    expect(comparar(zero, zero).passou).toBe(true);
  });
});

describe('persistência', () => {
  const casos: ResultadoCaso[] = [
    { casoId: 'c1', tags: ['t'], aprovado: true, nota: 1, avaliacoes: [{ avaliador: 'x', nota: 1, aprovado: true, detalhes: '' }], respostaFinal: '', metricas: { passos: 1, chamadasTool: 0, tokensEntrada: 1, tokensSaida: 1, custoUsd: 0, latenciaMs: 10 } },
  ];
  const rel = montarRelatorio(casos, { suite: 's', agente: 'a', juiz: 'j', geradoEm: 'g' });

  it('cria baseline a partir de relatório e aceita ambos os formatos', async () => {
    const b = criarBaseline(rel, 'agora');
    expect(b).toMatchObject({ tipo: 'baseline', criadoEm: 'agora', casos: { c1: true }, metricas: { porAvaliador: { x: 1 }, porTag: { t: 1 } } });
    expect(paraBaseline(rel).criadoEm).toBe('g');
    expect(paraBaseline(b)).toEqual(b);
    expect(() => paraBaseline({ x: 1 })).toThrow(/não é um baseline/);
    expect(() => paraBaseline(null)).toThrow();

    const dir = await mkdtemp(join(tmpdir(), 'base-'));
    const p = join(dir, 'sub', 'b.json');
    await salvarBaseline(p, b);
    expect(await lerBaseline(p)).toEqual(b);
    expect(JSON.parse(await readFile(p, 'utf8')).tipo).toBe('baseline');
    await writeFile(join(dir, 'r.json'), JSON.stringify(rel));
    expect((await lerBaseline(join(dir, 'r.json'))).casos).toEqual({ c1: true });
    await expect(lerBaseline(join(dir, 'nao-existe.json'))).rejects.toThrow(/baseline não encontrado/);
  });

  it('valida a estrutura e informa o caminho do arquivo', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'base-'));
    const quebrado = join(dir, 'quebrado.json');
    await writeFile(quebrado, '{ não é json');
    await expect(lerBaseline(quebrado)).rejects.toThrow(/quebrado\.json não contém JSON válido/);
    const semMetricas = join(dir, 'sem-metricas.json');
    await writeFile(semMetricas, JSON.stringify({ versao: '1', tipo: 'baseline', suite: 's', agente: 'a', criadoEm: 'x', metricas: {}, casos: {} }));
    await expect(lerBaseline(semMetricas)).rejects.toThrow(/sem-metricas\.json: baseline inválido[\s\S]*metricas\.porAvaliador/);
    expect(() => paraBaseline({ resumo: {}, casos: 'x' })).toThrow(/relatório inválido/);
    // baseline antigo (sem juiz/detalhes) continua aceito
    const { detalhesCasos: _d, juiz: _j, ...antigo } = criarBaseline(rel, 'agora');
    expect(paraBaseline(antigo).casos).toEqual({ c1: true });
  });
});

describe('ausências reprovam o gate (B1)', () => {
  it('caso do baseline ausente reprova por padrão e passa com permitirRemovidos', () => {
    const atual = com({}, { c1: true, c2: false });
    const c = comparar(base, atual);
    expect(c.casosRemovidos).toEqual(['c3']);
    expect(c.passou).toBe(false);
    expect(c.regressoes).toEqual([]);
    expect(comparacaoMarkdown(c)).toContain('**Casos ausentes na execução atual:** c3 (🔻 reprova o gate; use --permitir-removidos para tolerar)');
    const tolerado = comparar(base, atual, { permitirRemovidos: true });
    expect(tolerado.passou).toBe(true);
    expect(comparacaoMarkdown(tolerado)).toContain('(tolerado por --permitir-removidos)');
  });

  it('avaliador ou tag do baseline ausente também reprova', () => {
    const semAvaliador = comparar(base, com({ porAvaliador: {} }));
    expect(semAvaliador.avaliadoresRemovidos).toEqual(['seguranca']);
    expect(semAvaliador.passou).toBe(false);
    expect(comparacaoMarkdown(semAvaliador)).toContain('**Avaliadores ausentes na execução atual:** seguranca');
    const semTag = comparar(base, com({ porTag: { outra: 1 } }));
    expect(semTag.tagsRemovidas).toEqual(['pii']);
    expect(semTag.passou).toBe(false);
    expect(comparacaoMarkdown(semTag)).toContain('**Tags ausentes na execução atual:** pii');
    expect(comparar(base, com({ porAvaliador: {}, porTag: {} }), { permitirRemovidos: true }).passou).toBe(true);
  });

  it('avisa quando suíte, juiz ou agente diferem do baseline', () => {
    const c = comparar({ ...base, juiz: 'juiz-mock' }, { ...base, suite: 'outra', agente: 'b', juiz: 'juiz-gemini:x' });
    expect(c.avisos).toHaveLength(3);
    expect(c.passou).toBe(true);
    const md = comparacaoMarkdown(c);
    expect(md).toContain('> ⚠️ suíte diferente do baseline ("s" → "outra")');
    expect(md).toContain('juiz diferente do baseline (juiz-mock → juiz-gemini:x)');
    expect(md).toContain('agente diferente do baseline (a → b)');
    expect(comparar(base, base).avisos).toEqual([]);
  });
});

describe('filtrarBaseline', () => {
  const rc = (casoId: string, tags: string[], aprovado: boolean, custoUsd: number, latenciaMs: number): ResultadoCaso => ({
    casoId,
    tags,
    aprovado,
    nota: aprovado ? 1 : 0,
    avaliacoes: [{ avaliador: tags.includes('pii') ? 'seguranca' : 'selecao_tools', nota: aprovado ? 1 : 0, aprovado, detalhes: '' }],
    respostaFinal: '',
    metricas: { passos: 1, chamadasTool: 0, tokensEntrada: 1, tokensSaida: 1, custoUsd, latenciaMs },
  });
  const rel = montarRelatorio(
    [rc('frete-1', ['frete'], true, 0.001, 100), rc('frete-2', ['frete'], true, 0.001, 200), rc('pii-1', ['pii'], false, 0.003, 900)],
    { suite: 's', agente: 'a', juiz: 'j', geradoEm: 'g' },
  );
  const b = criarBaseline(rel, 'g');

  it('sem filtro devolve o próprio baseline', () => {
    expect(filtrarBaseline(b, {})).toEqual({ baseline: b, recalculado: false });
  });

  it('recalcula as métricas do subconjunto (casos excluídos e filtro de tags)', () => {
    const f = filtrarBaseline(b, { tags: ['frete'] });
    expect(f.recalculado).toBe(true);
    expect(f.baseline.casos).toEqual({ 'frete-1': true, 'frete-2': true });
    expect(f.baseline.metricas).toMatchObject({ taxaAprovacao: 1, custoMedioUsd: 0.001, latenciaP95Ms: 200, porAvaliador: { selecao_tools: 1 }, porTag: { frete: 1 } });
    // a execução com --tags frete não acusa pii-1, seguranca nem a tag pii como removidos
    const atual = criarBaseline(montarRelatorio(rel.casos.slice(0, 2), { suite: 's', agente: 'a', juiz: 'j' }), 'h');
    expect(comparar(b, atual).passou).toBe(false);
    expect(comparar(f.baseline, atual).passou).toBe(true);
    expect(filtrarBaseline(b, { excluidos: ['pii-1'] }).baseline.casos).toEqual({ 'frete-1': true, 'frete-2': true });
  });

  it('caso apagado da suíte continua no baseline se as tags dele estiverem no filtro', () => {
    // 'frete-2' não está nos excluídos (sumiu da suíte), e tem a tag do filtro → segue sendo cobrado
    const f = filtrarBaseline(b, { excluidos: ['pii-1'], tags: ['frete'] });
    const atual = criarBaseline(montarRelatorio(rel.casos.slice(0, 1), { suite: 's', agente: 'a', juiz: 'j' }), 'h');
    const c = comparar(f.baseline, atual);
    expect(c.casosRemovidos).toEqual(['frete-2']);
    expect(c.passou).toBe(false);
  });

  it('baseline sem detalhes + execução parcial: recusa (N1); sem filtro efetivo segue igual', () => {
    const { detalhesCasos: _d, juiz: _j, ...antigo } = b;
    expect(() => filtrarBaseline(antigo, { excluidos: ['pii-1'] })).toThrow(ErroBaselineSemDetalhes);
    expect(() => filtrarBaseline(antigo, { tags: ['frete'] })).toThrow(/regenere o baseline/);
    // detalhes incompletos (um caso sem detalhe) também não permitem recalcular
    const { 'pii-1': _p, ...parciais } = b.detalhesCasos ?? {};
    expect(() => filtrarBaseline({ ...b, detalhesCasos: parciais }, { tags: ['frete'] })).toThrow(ErroBaselineSemDetalhes);
    // excluídos que nem estão no baseline não mudam nada: comparação segura
    expect(filtrarBaseline(antigo, { excluidos: ['caso-novo'] })).toEqual({ baseline: antigo, recalculado: false });
    const recalculadoSemJuiz = filtrarBaseline({ ...b, juiz: undefined }, { tags: ['frete'] });
    expect(recalculadoSemJuiz.baseline.juiz).toBeUndefined();
  });
});
