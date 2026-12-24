import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { montarRelatorio } from '../src/relatorio/agregar.js';
import type { ResultadoCaso } from '../src/relatorio/tipos.js';
import { comparacaoMarkdown, comparar, criarBaseline, lerBaseline, paraBaseline, salvarBaseline, type Baseline } from '../src/regressao/index.js';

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
    expect(paraBaseline(b)).toBe(b);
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
});
