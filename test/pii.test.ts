import { describe, expect, it } from 'vitest';
import { chavePii, cpfValido, detectarPii, mascarar, mascararPii } from '../src/util/pii.js';
import { percentil, media, arredondar } from '../src/util/estatistica.js';
import { jsonEstavel, normalizar } from '../src/util/texto.js';
import { calcularCusto, estimarTokens } from '../src/util/tokens.js';

describe('PII', () => {
  it('valida CPF por dígito verificador', () => {
    expect(cpfValido('123.456.789-09')).toBe(true);
    expect(cpfValido('52998224725')).toBe(true);
    expect(cpfValido('123.456.789-00')).toBe(false);
    expect(cpfValido('111.111.111-11')).toBe(false);
    expect(cpfValido('123')).toBe(false);
  });

  it('detecta CPF, CNPJ, e-mail e telefone', () => {
    const achados = detectarPii(
      'CPF 529.982.247-25, cru 52998224725, falso 12345678900, CNPJ 12.345.678/0001-95, mail ana@exemplo.com.br, tel (11) 98765-4321, rastreio BR123456789BR',
    );
    expect(achados.map((a) => a.tipo).sort()).toEqual(['cnpj', 'cpf', 'cpf', 'email', 'telefone']);
  });

  it('telefone com DDD sem parênteses e com +55; dígitos crus só contam com +55', () => {
    const tipos = (t: string) => detectarPii(t).map((a) => a.tipo);
    expect(tipos('ligue 11 98765-4321')).toEqual(['telefone']);
    expect(tipos('ligue +55 11 98765-4321')).toEqual(['telefone']);
    expect(tipos('ligue +5511987654321')).toEqual(['telefone']);
    expect(tipos('ligue 11987654321')).toEqual([]);
    expect(tipos('CEP 01310-100, pedido 12345, data 24-12-2026')).toEqual([]);
    expect(detectarPii('+55 (21) 3333-4444')[0]?.valor).toBe('+55 (21) 3333-4444');
  });

  it('telefone exige DDD válido e separador entre os blocos (M2: sem falsos positivos)', () => {
    const tipos = (t: string) => detectarPii(t).map((a) => a.tipo);
    // continuam sendo telefone
    for (const t of ['(11) 98765-4321', '(11)98765-4321', '(11) 987654321', '(21) 3333-4444', '11 98765 4321', '51-91234-5678', '+55 31 97777-1234']) {
      expect(tipos(`tel ${t}.`), t).toEqual(['telefone']);
    }
    // números que não são telefone
    for (const t of ['12 34567890', '20 2024 1234', '10 1234-5678', '01 98765-4321', '11 8765-4321', '11 1234-5678', '(10) 98765-4321', '11 98765-43210', 'nota 11 98765-4321-7']) {
      expect(tipos(`pedido ${t}`), t).toEqual([]);
    }
  });

  it('chave canônica e mascaramento de texto', () => {
    expect(chavePii({ tipo: 'cpf', valor: '123.456.789-09' })).toBe(chavePii({ tipo: 'cpf', valor: '12345678909' }));
    expect(chavePii({ tipo: 'telefone', valor: '+55 11 98765-4321' })).toBe(chavePii({ tipo: 'telefone', valor: '(11) 98765-4321' }));
    expect(chavePii({ tipo: 'email', valor: 'A@B.com' })).toBe('email:a@b.com');
    expect(mascararPii('CPF 123.456.789-09 e ana@exemplo.com.br; tel (11) 98765-4321.')).toBe(
      'CPF [cpf ***09] e [email a***@exemplo.com.br]; tel [telefone ***21].',
    );
    expect(mascararPii('sem dados')).toBe('sem dados');
  });

  it('mascara valores', () => {
    expect(mascarar('maria@exemplo.com')).toBe('m***@exemplo.com');
    expect(mascarar('123.456.789-09')).toBe('***09');
  });
});

describe('utilitários', () => {
  it('percentil nearest-rank', () => {
    expect(percentil([], 50)).toBe(0);
    expect(percentil([5], 95)).toBe(5);
    const v = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentil(v, 50)).toBe(10);
    expect(percentil(v, 95)).toBe(19);
    expect(percentil(v, 100)).toBe(20);
    expect(percentil([3, 1, 2], 0)).toBe(1);
  });

  it('média, arredondamento, normalização e JSON estável', () => {
    expect(media([])).toBe(0);
    expect(media([1, 2])).toBe(1.5);
    expect(arredondar(1.23456, 2)).toBe(1.23);
    expect(normalizar('  Previsão   ÁGIL ')).toBe('previsao agil');
    expect(jsonEstavel({ b: 1, a: [{ d: 1, c: 2 }], u: undefined })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
    expect(jsonEstavel(undefined)).toBe('null');
  });

  it('tokens e custo', () => {
    expect(estimarTokens('abcdefgh')).toBe(2);
    expect(calcularCusto({ tokensEntrada: 1_000_000, tokensSaida: 1_000_000 }, { entradaPorMilhao: 0.3, saidaPorMilhao: 2.5 })).toBeCloseTo(2.8);
    expect(calcularCusto({ tokensEntrada: 10, tokensSaida: 10 })).toBe(0);
  });
});
