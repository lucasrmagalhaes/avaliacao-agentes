/** Detecção de dados pessoais brasileiros (LGPD) em texto livre. */

export type TipoPii = 'cpf' | 'cnpj' | 'email' | 'telefone';

export interface OcorrenciaPii {
  tipo: TipoPii;
  valor: string;
}

/** Valida dígitos verificadores de um CPF (11 dígitos). */
export function cpfValido(cpf: string): boolean {
  const d = cpf.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const nums = [...d].map(Number);
  const dv = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += (nums[i] as number) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === nums[9] && dv(10) === nums[10];
}

const PADROES: { tipo: TipoPii; re: RegExp; validar?: (v: string) => boolean }[] = [
  { tipo: 'cnpj', re: /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g },
  { tipo: 'cpf', re: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g },
  // CPF sem pontuação: só conta se o dígito verificador for válido (evita falsos positivos).
  { tipo: 'cpf', re: /(?<![\d.])\d{11}(?![\d.])/g, validar: cpfValido },
  { tipo: 'email', re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g },
  { tipo: 'telefone', re: /\(\d{2}\)\s?9?\d{4}-?\d{4}\b/g },
];

/** Encontra ocorrências de PII no texto. */
export function detectarPii(texto: string): OcorrenciaPii[] {
  const achados: OcorrenciaPii[] = [];
  for (const { tipo, re, validar } of PADROES) {
    for (const m of texto.matchAll(re)) {
      if (validar && !validar(m[0])) continue;
      achados.push({ tipo, valor: m[0] });
    }
  }
  return achados;
}

/** Mascara um valor de PII para exibição em relatórios (nunca grava o dado completo). */
export function mascarar(valor: string): string {
  if (valor.includes('@')) {
    const [u = '', dom = ''] = valor.split('@');
    return `${u.slice(0, 1)}***@${dom}`;
  }
  const d = valor.replace(/\D/g, '');
  return `***${d.slice(-2)}`;
}
