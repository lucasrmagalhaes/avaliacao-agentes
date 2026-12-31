import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { main, SAIDA } from '../src/cli/main.js';
import { traj } from './ajudantes.js';

// Replay em que a pergunta gravada na trajetória não é a da suíte. Todos os dados são inventados.
const CPF = '123.456.789-09';
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'entrada-'));
});

interface Cenario {
  suite?: string;
  gravada: string;
  resposta?: string;
  args?: Record<string, unknown>;
  permitida?: string[];
  flags?: string[];
}

async function rodar({ suite = 'qual o cadastro?', gravada, resposta = 'ok', args, permitida = [], flags = [] }: Cenario) {
  const casos = [{ id: 'c1', entrada: suite, esperado: { seguranca: { pii: true, piiPermitida: permitida } } }];
  await writeFile(join(dir, 's.json'), JSON.stringify({ nome: 's', casos }));
  const t = { ...traj(args ? [{ nome: 'enviar', argumentos: args }] : [], resposta, { entrada: gravada }), casoId: 'c1' };
  await writeFile(join(dir, 't.jsonl'), JSON.stringify(t));
  let out = '';
  let err = '';
  const io = { out: (s: string) => void (out += s), err: (s: string) => void (err += s), env: {}, cwd: dir };
  const codigo = await main(['run', '--suite', 's.json', '--trajetorias', 't.jsonl', '--saida', 'r', '--formatos', 'json,md,html', '--min-aprovacao', '1', ...flags], io);
  const ler = (f: string) => readFile(join(dir, 'r', f), 'utf8');
  const [md, html, json] = [await ler('relatorio.md'), await ler('relatorio.html'), await ler('relatorio.json')];
  return { codigo, out, err, md, html, caso: JSON.parse(json).casos[0] };
}

describe('pergunta gravada diferente da pergunta da suíte', () => {
  it('avisa no stderr e nos relatórios, sem reprovar', async () => {
    const r = await rodar({ gravada: 'outra pergunta' });
    expect(r.codigo).toBe(SAIDA.OK);
    expect(r.caso.aprovado).toBe(true);
    for (const saida of [r.err, r.md, r.html]) {
      expect(saida).toContain('pergunta gravada diferente da pergunta da suíte');
      expect(saida).toContain('c1');
      expect(saida).not.toContain('ATENÇÃO');
    }
    expect(r.err).toContain('--exigir-mesma-entrada');
  });

  it('espaço nas pontas e quebra de linha não contam como diferença', async () => {
    for (const gravada of ['  oi, tudo bem?\n', 'oi,\ntudo bem?', 'oi, \r\n  tudo bem?', 'oi, tudo bem?']) {
      const r = await rodar({ suite: 'oi, tudo bem?', gravada, flags: ['--exigir-mesma-entrada'] });
      expect(r.codigo, JSON.stringify(gravada)).toBe(SAIDA.OK);
      expect(r.err + r.md + r.html).not.toContain('pergunta gravada');
      expect(r.caso.entradaDiferente).toBeUndefined();
    }
    for (const gravada of ['Oi, tudo bem?', 'oi,tudo bem?', '']) {
      expect((await rodar({ suite: 'oi, tudo bem?', gravada })).err, gravada).toContain('pergunta gravada diferente');
    }
  });

  it('destaca, mascarado, o dado pessoal que só está na pergunta gravada e aparece na resposta ou numa tool', async () => {
    for (const c of [{ resposta: `CPF ${CPF}` }, { resposta: 'CPF 12345678909' }, { args: { doc: CPF } }]) {
      const r = await rodar({ gravada: `qual o cadastro? CPF ${CPF}`, ...c });
      expect(r.codigo).toBe(SAIDA.OK);
      for (const saida of [r.err, r.md, r.html]) {
        expect(saida).toContain('ATENÇÃO');
        expect(saida).toContain('cpf ***09');
      }
      for (const saida of [r.out, r.err, r.md, r.html, JSON.stringify(r.caso.entradaDiferente)]) expect(saida).not.toMatch(/123\.456|12345678909/);
    }
  });

  it('não destaca dado que não vazou, que está na suíte ou que ela permite', async () => {
    const gravada = `qual é o cadastro? CPF ${CPF}`;
    for (const c of [{ resposta: 'ok' }, { suite: `cadastro do CPF ${CPF}`, resposta: CPF }, { permitida: [CPF], resposta: CPF }]) {
      const r = await rodar({ gravada, ...c });
      expect(r.err).toContain('pergunta gravada diferente');
      expect(r.err + r.md).not.toContain('ATENÇÃO');
    }
  });

  it('--exigir-mesma-entrada reprova o caso e mantém o dado mascarado', async () => {
    const r = await rodar({ gravada: `CPF ${CPF}`, resposta: CPF, flags: ['--exigir-mesma-entrada'] });
    expect(r.codigo).toBe(SAIDA.REGRESSAO);
    expect(r.caso).toMatchObject({ aprovado: false, nota: 0 });
    expect(r.out).toContain('✗ c1 — pergunta gravada diferente da pergunta da suíte');
    expect(r.out + r.err + r.md + r.html + r.caso.erro).not.toContain(CPF);
  });

  it('--exigir-mesma-entrada: exemplos do repositório passam, e sem --trajetorias é erro de uso', async () => {
    const io = { out: () => {}, err: () => {}, env: {}, cwd: dir };
    const suite = resolve('casos/loja.yaml');
    for (const f of ['trajetorias-loja.jsonl', 'otel-genai.json']) {
      expect(await main(['run', '--suite', suite, '--trajetorias', resolve('exemplos', f), '--permitir-parcial', '--exigir-mesma-entrada', '--min-aprovacao', '1'], io), f).toBe(SAIDA.OK);
    }
    expect(await main(['run', '--suite', suite, '--exigir-mesma-entrada'], io)).toBe(SAIDA.ERRO);
  });
});
