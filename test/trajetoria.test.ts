import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { validarTrajetoria } from '../src/trajetoria/esquema.js';
import { analisarTrajetorias, carregarTrajetorias, paraJsonl } from '../src/trajetoria/importar.js';
import { chamadasDeTool, metricasDaTrajetoria, nomesToolsChamadas } from '../src/trajetoria/metricas.js';
import { traj } from './ajudantes.js';

describe('esquema de trajetória', () => {
  it('aplica defaults e valida', () => {
    const t = validarTrajetoria({ id: 'x', entrada: 'oi', passos: [{ tipo: 'resposta_modelo', chamadasTool: [{ id: '1', nome: 'f' }] }] });
    expect(t.versao).toBe('1');
    expect(t.respostaFinal).toBe('');
    const p = t.passos[0];
    expect(p?.tipo === 'resposta_modelo' && p.chamadasTool[0]?.argumentos).toEqual({});
  });

  it('gera mensagem de erro legível em pt-BR', () => {
    expect(() => validarTrajetoria({ id: '', passos: [{ tipo: 'xpto' }] }, 'arquivo.json')).toThrow(/arquivo.json inválida/);
    expect(() => validarTrajetoria(null)).toThrow(/\(raiz\)/);
  });
});

describe('importação', () => {
  const t1 = traj([{ nome: 'a', argumentos: {} }]);
  const t2 = { ...t1, id: 't2' };

  it('aceita objeto único, array e JSONL', () => {
    expect(analisarTrajetorias(JSON.stringify(t1))).toHaveLength(1);
    expect(analisarTrajetorias(JSON.stringify([t1, t2]))).toHaveLength(2);
    const jsonl = paraJsonl([t1, t2]);
    expect(jsonl.endsWith('\n')).toBe(true);
    expect(analisarTrajetorias(jsonl + '\n\n').map((t) => t.id)).toEqual(['t1', 't2']);
    expect(analisarTrajetorias('   ')).toEqual([]);
    expect(paraJsonl([])).toBe('');
  });

  it('aponta a linha inválida do JSONL', () => {
    expect(() => analisarTrajetorias(`${JSON.stringify(t1)}\n{quebrado`, 'x.jsonl')).toThrow(/x.jsonl: linha 2/);
  });

  it('carrega o arquivo de exemplo gravado pela demo', async () => {
    const ts = await carregarTrajetorias('exemplos/trajetorias-loja.jsonl');
    expect(ts.length).toBeGreaterThan(10);
    expect(ts.every((t) => t.casoId)).toBe(true);
    expect((await readFile('exemplos/trajetorias-loja.jsonl', 'utf8')).split('\n').filter(Boolean)).toHaveLength(ts.length);
  });
});

describe('métricas da trajetória', () => {
  it('soma tokens, custo e latência', () => {
    const t = traj([{ nome: 'a', argumentos: { x: 1 } }, { nome: 'b', argumentos: {} }]);
    expect(nomesToolsChamadas(t)).toEqual(['a', 'b']);
    expect(chamadasDeTool(t)[0]?.argumentos).toEqual({ x: 1 });
    const m = metricasDaTrajetoria(t);
    expect(m).toMatchObject({ chamadasTool: 2, tokensEntrada: 300, tokensSaida: 40, latenciaMs: 500 });
    expect(m.custoUsd).toBeCloseTo(0.0004);
    expect(m.passos).toBe(6);
  });
});
