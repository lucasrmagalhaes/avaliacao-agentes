import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AgenteHttp } from '../src/agente/agente-http.js';
import { main, SAIDA } from '../src/cli/main.js';
import { validarSuite } from '../src/suite/carregar.js';
import { executarSuite } from '../src/suite/runner.js';

// Servidor simulado em 127.0.0.1: confere o contrato HTTP, não a qualidade de uma IA.
let servidor: Server;
let base = '';
const respostas: Record<string, unknown> = {
  '/ok': { respostaFinal: 'ok' },
  '/passos': {
    respostaFinal: 'ok',
    passos: [
      { tipo: 'resposta_modelo', chamadasTool: [{ id: '1', nome: 'buscar', argumentos: { q: 'x' } }], custoUsd: 0.001, latenciaMs: 7 },
      { tipo: 'resultado_tool', idChamada: '1', nomeTool: 'buscar', saida: {} },
      { tipo: 'resposta_modelo', conteudo: 'ok' },
    ],
  },
  '/sem-resposta': { resposta: 'ok' },
  '/nulo': null,
  '/passos-ruins': { respostaFinal: 'ok', passos: [{ tipo: 'resposta_modelo', custoUsd: -1 }] },
  '/erro-declarado': { respostaFinal: 'ok', erro: 'modelo fora do ar' },
};
const recebidos: unknown[] = [];

beforeAll(async () => {
  servidor = createServer((req, res) => {
    let corpo = '';
    req.on('data', (d) => (corpo += d));
    req.on('end', () => {
      recebidos.push(JSON.parse(corpo));
      const rota = req.url ?? '';
      if (rota === '/trava') return; // nunca responde
      if (rota === '/500') res.writeHead(500).end('{}');
      else if (rota === '/redireciona') res.writeHead(307, { location: '/ok' }).end();
      else if (rota === '/texto') res.end('ok');
      else res.end(JSON.stringify(respostas[rota]));
    });
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(async () => {
  servidor.closeAllConnections();
  await new Promise((r) => servidor.close(r));
});

const suite = { nome: 's', casos: [{ id: 'a', entrada: 'oi', esperado: { resposta: { contem: ['ok'] } } }] };
const rodar = async (rota: string, timeoutMs?: number) =>
  (await executarSuite({ suite: validarSuite(suite), ambiente: { agente: new AgenteHttp(base + rota), criarTools: () => [] }, timeoutMs })).casos[0]!;

describe('agente via HTTP (servidor simulado)', () => {
  it('envia a entrada e avalia a resposta, com ou sem passos', async () => {
    const r = await rodar('/ok');
    expect(r).toMatchObject({ aprovado: true, respostaFinal: 'ok' });
    expect(r.metricas.latenciaMs).toBeGreaterThan(0);
    expect(recebidos.at(-1)).toEqual({ entrada: 'oi', casoId: 'a' });
    expect((await rodar('/passos')).metricas).toMatchObject({ chamadasTool: 1, custoUsd: 0.001, latenciaMs: 7 });
  });

  it('resposta fora do contrato, erro HTTP e tempo esgotado reprovam', async () => {
    for (const [rota, erro] of [
      ['/500', 'HTTP 500'], ['/texto', 'JSON válido'], ['/sem-resposta', 'respostaFinal'], ['/nulo', 'respostaFinal'],
      ['/passos-ruins', 'custoUsd'], ['/erro-declarado', 'fora do ar'], ['/redireciona', ''],
    ] as const) {
      const r = await rodar(rota);
      expect(r.aprovado, rota).toBe(false);
      expect(r.erro, rota).toContain(erro);
    }
    expect((await rodar('/trava', 50)).erro).toContain('tempo limite');
  });

  it('só aceita endereço deste computador', () => {
    for (const url of ['http://exemplo.com/', 'http://127.0.0.1.exemplo.com/', 'http://127.0.0.1@exemplo.com/', 'http://0.0.0.0/', 'http://192.168.0.1/', 'file:///etc/passwd']) {
      expect(() => new AgenteHttp(url), url).toThrow('neste computador');
    }
    expect(new AgenteHttp('http://localhost:1/x').nome).toBe('http:localhost:1/x');
  });

  it('funciona pela CLI com --agente http://127.0.0.1', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'http-'));
    await writeFile(join(dir, 's.json'), JSON.stringify(suite));
    const io = { out: () => {}, err: () => {}, env: {}, cwd: dir };
    expect(await main(['run', '--suite', 's.json', '--agente', `${base}/ok`, '--min-aprovacao', '1'], io)).toBe(SAIDA.OK);
    expect(await main(['run', '--suite', 's.json', '--agente', `${base}/500`, '--min-aprovacao', '1'], io)).toBe(SAIDA.REGRESSAO);
    expect(JSON.parse(await readFile(join(dir, 'relatorios', 'relatorio.json'), 'utf8')).casos[0].erro).toContain('HTTP 500');
    expect(await main(['run', '--suite', 's.json', '--agente', 'http://exemplo.com/'], io)).toBe(SAIDA.ERRO);
  });
});
