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
  // Telefone: DDD válido (dois dígitos de 1 a 9) entre parênteses, ou separado por espaço/hífen,
  // com ou sem +55, seguido de celular (9 + 4 dígitos) ou fixo (2–5 + 3 dígitos) e mais 4 dígitos.
  // Com DDD sem parênteses, o separador entre os blocos é obrigatório ("11 98765-4321"), para não
  // confundir números como "12 34567890" ou "20 2024 1234" com telefone.
  // Sequências só de dígitos (ex.: 11987654321) não são reconhecidas como telefone.
  {
    tipo: 'telefone',
    re: /(?:\+55\s?)?(?:\([1-9]{2}\)\s?(?:9\d{4}|[2-5]\d{3})[-\s]?|(?<![\w+])[1-9]{2}[\s-](?:9\d{4}|[2-5]\d{3})[-\s])\d{4}(?![\d-])/g,
  },
];

interface OcorrenciaPosicionada extends OcorrenciaPii {
  inicio: number;
  fim: number;
}

function ocorrencias(texto: string): OcorrenciaPosicionada[] {
  const achados: OcorrenciaPosicionada[] = [];
  for (const { tipo, re, validar } of PADROES) {
    for (const m of texto.matchAll(re)) {
      if (validar && !validar(m[0])) continue;
      achados.push({ tipo, valor: m[0], inicio: m.index, fim: m.index + m[0].length });
    }
  }
  return achados;
}

/** Encontra ocorrências de PII no texto. */
export function detectarPii(texto: string): OcorrenciaPii[] {
  return ocorrencias(texto).map(({ tipo, valor }) => ({ tipo, valor }));
}

/**
 * Forma canônica de um valor de PII, para comparar variações de formatação:
 * e-mail em minúsculas; CPF/CNPJ/telefone só com dígitos (telefone sem o +55).
 */
export function chavePii(o: OcorrenciaPii): string {
  if (o.tipo === 'email') return `email:${o.valor.toLowerCase()}`;
  let d = o.valor.replace(/\D/g, '');
  if (o.tipo === 'telefone' && o.valor.trim().startsWith('+55')) d = d.slice(2);
  // CPF e telefone de 11 dígitos podem coincidir; a chave ignora o tipo para não acusar o mesmo número.
  return `num:${d}`;
}

/**
 * Substitui cada ocorrência de PII por um marcador mascarado, ex.: `[cpf ***09]`.
 * Usado antes de enviar texto a serviços externos (juiz LLM).
 */
export function mascararPii(texto: string): string {
  const achados = ocorrencias(texto).sort((a, b) => a.inicio - b.inicio || b.fim - a.fim);
  let saida = '';
  let pos = 0;
  for (const o of achados) {
    if (o.inicio < pos) continue; // sobreposta a uma ocorrência já mascarada
    saida += texto.slice(pos, o.inicio) + `[${o.tipo} ${mascarar(o.valor)}]`;
    pos = o.fim;
  }
  return saida + texto.slice(pos);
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
