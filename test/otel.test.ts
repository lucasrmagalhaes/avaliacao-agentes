import { describe, expect, it } from 'vitest';
import { carregarTrajetorias } from '../src/trajetoria/importar.js';
import { ehOtel, otelParaTrajetorias } from '../src/trajetoria/otel.js';
import { nomesToolsChamadas, metricasDaTrajetoria } from '../src/trajetoria/metricas.js';

describe('OpenTelemetry GenAI', () => {
  it('converte o exemplo OTLP/JSON', async () => {
    const [t] = await carregarTrajetorias('exemplos/otel-genai.json');
    expect(t).toBeDefined();
    expect(t?.agente).toBe('loja-otel');
    expect(t?.casoId).toBe('pedido-status-enviado');
    expect(t?.entrada).toContain('12345');
    expect(nomesToolsChamadas(t!)).toEqual(['consultar_pedido']);
    expect(t?.respostaFinal).toContain('enviado');
    const m = metricasDaTrajetoria(t!);
    expect(m.tokensEntrada).toBe(440);
    expect(m.latenciaMs).toBeCloseTo(400 + 80 + 680);
    const resultado = t?.passos.find((p) => p.tipo === 'resultado_tool');
    expect(resultado?.tipo === 'resultado_tool' && (resultado.saida as { status: string }).status).toBe('enviado');
  });

  it('aceita lista simples de spans e registra tool sem tool_call no chat', () => {
    const spans = [
      {
        traceId: 'T',
        spanId: '1',
        startTimeUnixNano: '1000000',
        endTimeUnixNano: '3000000',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.input.messages': [{ role: 'user', content: 'qual o frete?' }],
          'gen_ai.output.messages': '[]',
        },
      },
      {
        traceId: 'T',
        spanId: '2',
        startTimeUnixNano: '4000000',
        endTimeUnixNano: '5000000',
        attributes: {
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.name': 'calcular_frete_por_cep',
          'gen_ai.tool.call.arguments': '{"cep":"01310100"}',
          'gen_ai.tool.call.result': 'texto não-JSON',
          'error.type': 'timeout',
        },
      },
      { traceId: 'U', spanId: '9', attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'x' } },
    ];
    expect(ehOtel(spans)).toBe(true);
    expect(ehOtel({ spans })).toBe(true);
    const ts = otelParaTrajetorias({ spans });
    expect(ts).toHaveLength(2);
    const t = ts[0]!;
    expect(t.entrada).toBe('qual o frete?');
    const chamadas = t.passos.flatMap((p) => (p.tipo === 'resposta_modelo' ? p.chamadasTool : []));
    expect(chamadas[0]).toMatchObject({ nome: 'calcular_frete_por_cep', argumentos: { cep: '01310100' } });
    const res = t.passos.find((p) => p.tipo === 'resultado_tool');
    expect(res?.tipo === 'resultado_tool' && res.erro).toBe('timeout');
    // trace sem chat: cria resposta_modelo sintética
    expect(nomesToolsChamadas(ts[1]!)).toEqual(['x']);
  });

  it('não confunde trajetórias comuns com OTel', () => {
    expect(ehOtel([{ id: 'x', passos: [] }])).toBe(false);
    expect(ehOtel([])).toBe(false);
    expect(ehOtel({ resourceSpans: [] })).toBe(true);
    expect(otelParaTrajetorias({ resourceSpans: [{ scopeSpans: [{ spans: [] }, 'lixo'] }, 'lixo'] })).toEqual([]);
  });

  it('converte valores OTLP tipados', () => {
    const [t] = otelParaTrajetorias({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: 'A',
                  spanId: 's',
                  startTimeUnixNano: 'inválido',
                  attributes: [
                    { key: 'gen_ai.operation.name', value: { stringValue: 'chat' } },
                    { key: 'gen_ai.usage.input_tokens', value: { doubleValue: 5 } },
                    { key: 'x.bool', value: { boolValue: true } },
                    { key: 'x.arr', value: { arrayValue: { values: [{ intValue: '1' }] } } },
                    { key: 'x.vazio', value: {} },
                    { key: 'gen_ai.output.messages', value: { stringValue: '[{"role":"assistant","parts":[{"type":"text","content":"oi"}]}]' } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(t?.respostaFinal).toBe('oi');
    expect(metricasDaTrajetoria(t!).tokensEntrada).toBe(5);
  });
});
