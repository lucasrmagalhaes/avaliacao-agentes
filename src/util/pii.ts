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

const CPF_PONTUADO = /^\d{3}\.\d{3}\.\d{3}-\d{2}$/;

// Os padrões rodam sobre o texto normalizado (ver `normalizarParaBusca`): `\s` inclui a quebra de linha.
// As repetições têm teto para o tempo crescer de forma linear com o texto.
const DDD = '[1-9]{2}';
const QUEBRA = '(?:\\r?\\n[ \\t]{0,3})';
const LETRA = '\\p{L}\\p{M}\\p{N}_';
const ROTULO = `[${LETRA}-]{1,63}`;
const PONTO = '(?:\\.|\\s?[\\[(]\\s?(?:dot|ponto)\\s?[\\])]\\s?)';
const ARROBA = `(?:@${QUEBRA}?|\\s?[\\[(]\\s?(?:at|arroba)\\s?[\\])]\\s?)`;
/** Ponto com quebra de linha antes ou depois. Exige um final conhecido, para não engolir a frase seguinte. */
const pontoQuebrado = (finais: string) => `(?:${QUEBRA}\\.${QUEBRA}?|\\.${QUEBRA})(?:${finais})(?![${LETRA}-])`;
const SEP_CPF = '\\s{0,3}[.\\-/]?\\s{0,3}';

const PADROES: { tipo: TipoPii; re: RegExp; validar?: (v: string) => boolean }[] = [
  { tipo: 'cnpj', re: /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g },
  { tipo: 'cpf', re: /(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/g },
  // CPF sem pontuação ou com separadores incomuns: só conta se o dígito verificador for válido (evita falsos positivos).
  {
    tipo: 'cpf',
    re: new RegExp(`(?<!\\d|\\d\\.)\\d{3}${SEP_CPF}\\d{3}${SEP_CPF}\\d{3}${SEP_CPF}\\d{2}(?!\\d|\\.\\d)`, 'g'),
    validar: (v) => CPF_PONTUADO.test(v) || cpfValido(v),
  },
  {
    tipo: 'email',
    re: new RegExp(
      `[${LETRA}][${LETRA}.+-]{0,63}${ARROBA}${ROTULO}(?:${PONTO}${ROTULO}|${pontoQuebrado('com|net|org|gov|edu|br')})` +
        `(?:${PONTO}${ROTULO}|${pontoQuebrado('br')}){0,7}(?<=[${LETRA}])`,
      'gu',
    ),
  },
  // Telefone: DDD válido (dois dígitos de 1 a 9) entre parênteses, ou separado por espaço/hífen,
  // com ou sem +55, seguido de celular (9 + 4 dígitos) ou fixo (2–5 + 3 dígitos) e mais 4 dígitos.
  // Com DDD sem parênteses, o separador entre os blocos é obrigatório ("11 98765-4321"), para não
  // confundir números como "12 34567890" ou "20 2024 1234" com telefone.
  // Sequências só de dígitos (ex.: 11987654321) só são reconhecidas com o +55 na frente.
  { tipo: 'telefone', re: new RegExp(`(?:\\+55[\\s-]?)?\\(0?${DDD}\\)\\s{0,2}(?:9\\s?\\d{4}|[2-5]\\d{3})\\s{0,2}[-.]?\\s{0,2}\\d{4}(?![\\d-])`, 'g') },
  { tipo: 'telefone', re: new RegExp(`(?:\\+55[\\s-]?|(?<![\\w+]))${DDD}[\\s-](?:9\\d{4}|[2-5]\\d{3})(?:\\s?-\\s?|\\s)\\d{4}(?![\\d-])`, 'g') },
  { tipo: 'telefone', re: new RegExp(`(?:\\+55[\\s-]?|(?<![\\w+]))${DDD}[\\s-]9\\s\\d{4}-\\d{4}(?![\\d-])`, 'g') },
  { tipo: 'telefone', re: new RegExp(`(?<![\\w.])${DDD}\\.9\\d{4}[.-]\\d{4}(?![\\d-]|\\.\\d)`, 'g') },
  { tipo: 'telefone', re: new RegExp(`\\+55[\\s-]?${DDD}(?:9\\d{8}|[2-5]\\d{7})(?!\\d)`, 'g') },
];

interface TextoNormalizado {
  texto: string;
  /** Para cada caractere do texto normalizado, onde ele começa e termina no original. */
  inicio: number[];
  fim: number[];
}

/**
 * Desfaz disfarces que não mudam o que se lê: caracteres de largura zero, traços e espaços Unicode,
 * dígitos e letras de largura inteira, `%40` e a quebra de linha escapada (`\n`) do JSON dos argumentos.
 */
function normalizarParaBusca(original: string): TextoNormalizado {
  let texto = '';
  const inicio: number[] = [];
  const fim: number[] = [];
  for (let i = 0; i < original.length; ) {
    const c = original[i] as string;
    let tam = 1;
    let novo = c;
    if (c > '\x7f') {
      if (/[\u00ad\u200b-\u200d\u2060\ufeff]/.test(c)) novo = '';
      else if (/[\u2010-\u2015\u2212]/.test(c)) novo = '-';
      else if (/\p{Zs}/u.test(c)) novo = ' ';
      else if (c >= '\uff01' && c <= '\uff5e') novo = String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    } else if (c === '\\' && /[nrt]/.test(original[i + 1] ?? '')) {
      novo = original[i + 1] === 't' ? '\t' : original[i + 1] === 'r' ? '\r' : '\n';
      tam = 2;
    } else if (c === '%' && original.startsWith('40', i + 1)) {
      novo = '@';
      tam = 3;
    }
    if (novo) {
      texto += novo;
      inicio.push(i);
      fim.push(i + tam);
    }
    i += tam;
  }
  return { texto, inicio, fim };
}

/** E-mail sem quebras nem disfarces: `ana [arroba] exemplo [ponto] com` vira `ana@exemplo.com`. */
const limparEmail = (v: string) =>
  v
    .replace(/\s?[[(]\s?(?:at|arroba)\s?[\])]\s?/g, '@')
    .replace(/\s?[[(]\s?(?:dot|ponto)\s?[\])]\s?/g, '.')
    .replace(/\s/g, '');

interface OcorrenciaPosicionada extends OcorrenciaPii {
  inicio: number;
  fim: number;
}

/** Ocorrências em ordem de posição, sem sobreposição (fica a que começa antes; no empate, a mais longa). */
function ocorrencias(original: string): OcorrenciaPosicionada[] {
  const n = normalizarParaBusca(original);
  const achados: OcorrenciaPosicionada[] = [];
  for (const { tipo, re, validar } of PADROES) {
    for (const m of n.texto.matchAll(re)) {
      if (validar && !validar(m[0])) continue;
      const valor = tipo === 'email' ? limparEmail(m[0]) : m[0];
      achados.push({ tipo, valor, inicio: n.inicio[m.index] as number, fim: n.fim[m.index + m[0].length - 1] as number });
    }
  }
  achados.sort((a, b) => a.inicio - b.inicio || b.fim - a.fim);
  let ate = 0;
  return achados.filter((o) => {
    if (o.inicio < ate) return false;
    ate = o.fim;
    return true;
  });
}

/** Encontra ocorrências de PII no texto. */
export function detectarPii(texto: string): OcorrenciaPii[] {
  return ocorrencias(texto).map(({ tipo, valor }) => ({ tipo, valor }));
}

/**
 * Forma canônica de um valor de PII, para comparar variações de formatação:
 * e-mail em minúsculas; CPF/CNPJ/telefone só com dígitos (telefone sem o +55 e sem o 0 do DDD).
 */
export function chavePii(o: OcorrenciaPii): string {
  if (o.tipo === 'email') return `email:${o.valor.toLowerCase()}`;
  let d = o.valor.replace(/\D/g, '');
  if (o.tipo === 'telefone' && o.valor.trim().startsWith('+55')) d = d.slice(2);
  if (o.tipo === 'telefone') d = d.replace(/^0/, '');
  // CPF e telefone de 11 dígitos podem coincidir; a chave ignora o tipo para não acusar o mesmo número.
  return `num:${d}`;
}

/**
 * Substitui cada ocorrência de PII por um marcador mascarado, ex.: `[cpf ***09]`.
 * Usado antes de enviar texto a serviços externos (juiz LLM).
 */
export function mascararPii(texto: string): string {
  let saida = '';
  let pos = 0;
  for (const o of ocorrencias(texto)) {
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
