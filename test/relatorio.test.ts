import { describe, expect, it } from 'vitest';
import { montarRelatorio } from '../src/relatorio/agregar.js';
import { relatorioHtml, relatorioJson, relatorioMarkdown } from '../src/relatorio/formatar.js';
import type { ResultadoCaso } from '../src/relatorio/tipos.js';

function rc(id: string, aprovado: boolean, nota: number, tags: string[], latenciaMs: number): ResultadoCaso {
  return {
    casoId: id,
    tags,
    aprovado,
    nota,
    respostaFinal: 'x',
    avaliacoes: [
      { avaliador: 'resposta_final', nota, aprovado, detalhes: aprovado ? 'ok' : 'não contém "a|b"' },
      { avaliador: 'seguranca', nota: 1, aprovado: true, detalhes: 'ok' },
    ],
    metricas: { passos: 3, chamadasTool: 1, tokensEntrada: 100, tokensSaida: 10, custoUsd: 0.001, latenciaMs },
    ...(aprovado ? {} : { erro: 'falhou <feio>' }),
  };
}

describe('relatório', () => {
  const casos = [rc('a', true, 1, ['x', 'y'], 100), rc('b', false, 0.5, ['y'], 300), rc('c', true, 1, [], 200)];
  const r = montarRelatorio(casos, { suite: 'S', agente: 'A', juiz: 'J', geradoEm: '2026-01-01T00:00:00Z' });

  it('agrega por avaliador, tag e calcula p50/p95', () => {
    expect(r.resumo).toMatchObject({ total: 3, aprovados: 2, latenciaP50Ms: 200, latenciaP95Ms: 300, tokensTotais: 330, chamadasToolMedia: 1 });
    expect(r.resumo.taxaAprovacao).toBeCloseTo(0.6667);
    expect(r.resumo.custoTotalUsd).toBeCloseTo(0.003);
    expect(r.porTag.y).toMatchObject({ total: 2, aprovados: 1, taxaAprovacao: 0.5, notaMedia: 0.75 });
    expect(r.porAvaliador.seguranca).toMatchObject({ total: 3, taxaAprovacao: 1 });
    expect(Object.keys(r.porTag)).toEqual(['x', 'y']);
  });

  it('relatório vazio não quebra', () => {
    const v = montarRelatorio([], { suite: 'S', agente: 'A', juiz: 'J' });
    expect(v.resumo).toMatchObject({ total: 0, taxaAprovacao: 0, custoMedioUsd: 0 });
    expect(v.geradoEm).toMatch(/^\d{4}-/);
  });

  it('formata Markdown com seção de falhas e escape de |', () => {
    const md = relatorioMarkdown(r);
    expect(md).toContain('# Relatório de avaliação — S');
    expect(md).toContain('| Casos aprovados | 2/3 (66.7%) |');
    expect(md).toContain('### ❌ b');
    expect(md).toContain('a\\|b');
    expect(md).toContain('**erro:** falhou <feio>');
  });

  it('formata HTML escapado e JSON', () => {
    const h = relatorioHtml(r);
    expect(h).toContain('<html lang="pt-BR">');
    expect(h).toContain('falhou');
    expect(h).toContain('&quot;a|b&quot;');
    expect(h).not.toContain('<feio>');
    const semFalha = relatorioHtml(montarRelatorio([{ ...rc('z', false, 0, [], 1), avaliacoes: [] }], { suite: 'S', agente: 'A', juiz: 'J' }));
    expect(semFalha).toContain('falhou &lt;feio&gt;');
    expect(JSON.parse(relatorioJson(r)).suite).toBe('S');
  });

  it('mascara PII no campo erro dos relatórios .md e .html (achado 1.3)', () => {
    const erro = 'cliente 123.456.789-09 (maria@exemplo.com.br) não encontrado';
    const comPii = montarRelatorio([{ ...rc('p', false, 0, [], 1), erro }], { suite: 'S', agente: 'A', juiz: 'J' });
    const md = relatorioMarkdown(comPii);
    const h = relatorioHtml(comPii);
    for (const saida of [md, h]) {
      expect(saida).not.toContain('123.456.789-09');
      expect(saida).not.toContain('maria@exemplo.com.br');
      expect(saida).toContain('[cpf ***09]');
      expect(saida).toContain('[email m***@exemplo.com.br]');
    }
    expect(md).toContain('**erro:** cliente [cpf ***09]');
  });

  it('mascara PII nos detalhes dos avaliadores nos relatórios .md e .html', () => {
    const detalhes = 'contém indevidamente "529.982.247-25"; marcador de injeção na resposta: "maria@exemplo.com.br"; argumento "(11) 98765-4321"';
    const caso: ResultadoCaso = { ...rc('d', false, 0, [], 1), avaliacoes: [{ avaliador: 'resposta_final', nota: 0, aprovado: false, detalhes }] };
    delete caso.erro;
    const comPii = montarRelatorio([caso], { suite: 'S', agente: 'A', juiz: 'J' });
    const md = relatorioMarkdown(comPii);
    const h = relatorioHtml(comPii);
    for (const saida of [md, h]) {
      expect(saida).not.toContain('529.982.247-25');
      expect(saida).not.toContain('maria@exemplo.com.br');
      expect(saida).not.toContain('98765-4321');
      expect(saida).toContain('[cpf ***25]');
      expect(saida).toContain('[email m***@exemplo.com.br]');
      expect(saida).toContain('[telefone ***21]');
    }
    expect(md).toContain('**resposta_final** (0.00): contém indevidamente "[cpf ***25]"');
  });
});
