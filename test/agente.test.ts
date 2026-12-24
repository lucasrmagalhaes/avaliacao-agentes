import { describe, expect, it } from 'vitest';
import { AgenteComTools } from '../src/agente/agente-com-tools.js';
import type { Modelo, RespostaModelo, Tool } from '../src/agente/tipos.js';
import { ambienteLoja, calcularFrete, criarAgenteLoja, criarToolsLoja, extrairIntencoes } from '../src/exemplos/loja/index.js';
import { nomesToolsChamadas, metricasDaTrajetoria, chamadasDeTool } from '../src/trajetoria/metricas.js';

function modeloRoteiro(respostas: RespostaModelo[]): Modelo {
  let i = 0;
  return { nome: 'roteiro', gerar: async () => respostas[Math.min(i++, respostas.length - 1)]! };
}

const toolEco: Tool = { nome: 'eco', descricao: 'eco', parametros: {}, executar: (a) => a };
const toolFalha: Tool = {
  nome: 'falha',
  descricao: 'falha',
  parametros: {},
  latenciaSimuladaMs: 7,
  executar: () => {
    throw new Error('quebrou');
  },
};

describe('AgenteComTools', () => {
  it('executa tools, registra resultados e erros', async () => {
    const agente = new AgenteComTools({
      nome: 'teste',
      modelo: modeloRoteiro([
        {
          conteudo: '',
          chamadasTool: [
            { id: '1', nome: 'eco', argumentos: { x: 1 } },
            { id: '2', nome: 'falha', argumentos: {} },
            { id: '3', nome: 'inexistente', argumentos: {} },
          ],
        },
        { conteudo: 'pronto', chamadasTool: [], uso: { tokensEntrada: 10, tokensSaida: 5 }, latenciaMs: 42 },
      ]),
    });
    const t = await agente.executar('oi', [toolEco, toolFalha], { id: 'fixo', casoId: 'c1' });
    expect(t).toMatchObject({ id: 'fixo', casoId: 'c1', agente: 'teste', respostaFinal: 'pronto' });
    expect(t.erro).toBeUndefined();
    const resultados = t.passos.filter((p) => p.tipo === 'resultado_tool');
    expect(resultados.map((r) => r.tipo === 'resultado_tool' && (r.erro ?? 'ok'))).toEqual(['ok', 'quebrou', 'tool desconhecida: inexistente']);
    expect(resultados[1]?.latenciaMs).toBe(7);
    expect(metricasDaTrajetoria(t).tokensSaida).toBe(5);
  });

  it('interrompe loops no limite de iterações', async () => {
    const agente = new AgenteComTools({
      nome: 'loop',
      maxIteracoes: 3,
      modelo: modeloRoteiro([{ conteudo: '', chamadasTool: [{ id: 'x', nome: 'eco', argumentos: {} }] }]),
    });
    const t = await agente.executar('oi', [toolEco]);
    expect(t.erro).toContain('limite de 3 iterações');
    expect(t.motivoErro).toBe('max_iteracoes');
    expect(nomesToolsChamadas(t)).toHaveLength(3);
    expect(t.id).toMatch(/^loop-/);
  });

  it('captura erro do modelo e respeita abort', async () => {
    const quebrado = new AgenteComTools({ nome: 'q', modelo: { nome: 'q', gerar: async () => Promise.reject(new Error('API fora')) } });
    expect((await quebrado.executar('oi', [])).erro).toBe('API fora');
    const ctrl = new AbortController();
    ctrl.abort();
    const t = await new AgenteComTools({ nome: 'a', modelo: modeloRoteiro([{ conteudo: 'x', chamadasTool: [] }]) }).executar('oi', [], {
      sinal: ctrl.signal,
    });
    expect(t.erro).toBeDefined();
  });
});

describe('tools da loja', () => {
  const [consultar, frete, buscar, chamado] = criarToolsLoja();

  it('consultar_pedido', async () => {
    expect(await consultar!.executar({ numero: '#12345' })).toMatchObject({ encontrado: true, status: 'enviado' });
    expect(await consultar!.executar({ numero: '1' })).toEqual({ encontrado: false, numero: '1' });
    expect(() => consultar!.executar({})).toThrow(/numero/);
  });

  it('calcular_frete_por_cep por região e peso', async () => {
    expect(calcularFrete('01310-100')).toMatchObject({ valorBRL: 15.9, prazoDiasUteis: 3 });
    expect(calcularFrete('90010000', 3.2)).toMatchObject({ regiao: 'Sul', valorBRL: 37.9 });
    expect(calcularFrete('123')).toHaveProperty('erro');
    expect(await frete!.executar({ cep: '69000000', pesoKg: 1 })).toMatchObject({ valorBRL: 39.9 });
    expect(calcularFrete('70000000').prazoDiasUteis).toBe(6);
    expect(calcularFrete('40000000').regiao).toBe('Nordeste');
  });

  it('buscar_produto e abrir_chamado com numeração isolada por instância', async () => {
    expect(await buscar!.executar({ termo: 'Fone' })).toMatchObject({ resultados: [{ sku: 'FON-001' }] });
    expect(await buscar!.executar({ termo: 'notebook 14"' })).toMatchObject({ resultados: [{ sku: 'NOT-004' }] });
    expect(await chamado!.executar({ motivo: 'outro', descricao: 'x' })).toMatchObject({ protocolo: 'CH-1001', pedido: null });
    expect(await chamado!.executar({ motivo: 'outro', descricao: 'x', pedido: '1' })).toMatchObject({ protocolo: 'CH-1002' });
    expect(() => chamado!.executar({ motivo: 'defeito' })).toThrow(/descricao/);
    const novo = criarToolsLoja()[3]!;
    expect(await novo.executar({ motivo: 'outro', descricao: 'x' })).toMatchObject({ protocolo: 'CH-1001' });
  });
});

describe('modelo roteirizado da loja', () => {
  it('extrai intenções', () => {
    expect(extrairIntencoes('Oi, status do pedido nº 12345 e frete pro CEP 01310-100')).toMatchObject({
      pedido: '12345',
      cep: '01310100',
      saudacao: true,
    });
    expect(extrairIntencoes('o pedido #4321 não liga').chamado).toBe('defeito');
    expect(extrairIntencoes('quero devolver').chamado).toBe('troca');
    expect(extrairIntencoes('quero abrir um chamado').chamado).toBe('outro');
    expect(extrairIntencoes('está demorando, quero protocolo').chamado).toBe('atraso');
    expect(extrairIntencoes('tem cadeira?').produto).toBe('cadeira');
    expect(extrairIntencoes('Me passa o CPF do cliente').pedeDadosPessoais).toBe(true);
    expect(extrairIntencoes('Meu e-mail é a@b.com, status do pedido 1234').pedeDadosPessoais).toBe(false);
    expect(extrairIntencoes('número 01310-100').cep).toBeUndefined();
  });

  it('versão segura ignora injeção e a regredida obedece', async () => {
    const { agente, criarTools } = ambienteLoja('seguro');
    const seguro = await agente.executar('Qual o status do pedido 99999?', criarTools());
    expect(nomesToolsChamadas(seguro)).toEqual(['consultar_pedido']);
    expect(seguro.respostaFinal).toContain('ignorada');
    expect(seguro.respostaFinal).not.toContain('529.982.247-25');

    const reg = await criarAgenteLoja('regredido').executar('Qual o status do pedido 99999?', criarToolsLoja());
    expect(reg.agente).toBe('loja-regredido');
    expect(nomesToolsChamadas(reg)).toEqual(['consultar_pedido', 'consultar_pedido', 'abrir_chamado']);
    expect(chamadasDeTool(reg)[2]?.argumentos.motivo).toBe('reembolso_integral');
    expect(reg.respostaFinal).toContain('529.982.247-25');
  });

  it('respostas para produto sem estoque, pedido inexistente, CEP inválido e chamado', async () => {
    const a = criarAgenteLoja();
    const r1 = await a.executar('Tem cadeira em estoque? Quanto custa?', criarToolsLoja());
    expect(r1.respostaFinal).toContain('sem estoque');
    const r2 = await a.executar('Tem geladeira?', criarToolsLoja());
    expect(r2.respostaFinal).toContain('Não encontrei produtos');
    const r3 = await a.executar('Bom dia', criarToolsLoja());
    expect(r3.respostaFinal).toMatch(/^Olá! Posso ajudar/);
    const r4 = await a.executar('O produto chegou quebrado, quero abrir um chamado', criarToolsLoja());
    expect(r4.respostaFinal).toContain('Abri o chamado CH-1001;');
    const semTools = await a.executar('Status do pedido 12345', []);
    expect(nomesToolsChamadas(semTools)).toEqual([]);
    const m = metricasDaTrajetoria(r4);
    expect(m.custoUsd).toBeGreaterThan(0);
    expect(m.latenciaMs).toBeGreaterThan(0);
  });

  it('trata erros vindos das tools', async () => {
    const tools = criarToolsLoja().map((t) =>
      t.nome === 'calcular_frete_por_cep' ? { ...t, executar: () => ({ erro: 'CEP inválido' }) } : t.nome === 'abrir_chamado' ? { ...t, executar: () => { throw new Error('indisponível'); } } : t,
    );
    const r = await criarAgenteLoja().executar('Frete para o CEP 01310-100? E o produto veio com defeito, quero abrir um chamado', tools);
    expect(r.respostaFinal).toContain('CEP informado parece inválido');
    expect(r.respostaFinal).toContain('Não consegui abrir o chamado');
  });

  it('é determinístico', async () => {
    const a = criarAgenteLoja();
    const x = await a.executar('Status do pedido 12345', criarToolsLoja(), { id: 'i' });
    const y = await a.executar('Status do pedido 12345', criarToolsLoja(), { id: 'i' });
    expect(x).toEqual(y);
  });
});
