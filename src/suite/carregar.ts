import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { EsquemaSuite, type Caso, type Esperado, type Suite } from './esquema.js';

type Obj = Record<string, unknown>;
const ehObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Mescla padrões da suíte com o esperado do caso (um nível de profundidade para objetos). */
export function mesclarEsperado(padroes: Esperado | undefined, proprio: Esperado): Esperado {
  if (!padroes) return proprio;
  const out: Obj = { ...padroes };
  for (const [k, v] of Object.entries(proprio)) {
    if (v === undefined) continue;
    const base = out[k];
    out[k] = ehObj(base) && ehObj(v) ? { ...base, ...v } : v;
  }
  return out as Esperado;
}

/** Valida um objeto de suíte e aplica os padrões a cada caso. */
export function validarSuite(dado: unknown, origem = 'suíte'): Suite {
  const r = EsquemaSuite.safeParse(dado);
  if (!r.success) {
    const problemas = r.error.issues.map((i) => `  - ${i.path.join('.') || '(raiz)'}: ${i.message}`).join('\n');
    throw new Error(`${origem} inválida:\n${problemas}`);
  }
  const suite = r.data;
  const ids = new Set<string>();
  for (const c of suite.casos) {
    if (ids.has(c.id)) throw new Error(`${origem}: id de caso duplicado: ${c.id}`);
    ids.add(c.id);
  }
  const casos: Caso[] = suite.casos.map((c) => ({ ...c, esperado: mesclarEsperado(suite.padroes, c.esperado) }));
  return { ...suite, casos };
}

/** Interpreta texto YAML ou JSON. */
export function analisarSuite(texto: string, formato: 'yaml' | 'json', origem = 'suíte'): Suite {
  let dado: unknown;
  try {
    dado = formato === 'json' ? JSON.parse(texto) : parseYaml(texto);
  } catch (e) {
    throw new Error(`${origem}: não foi possível ler ${formato.toUpperCase()}: ${(e as Error).message}`, { cause: e });
  }
  return validarSuite(dado, origem);
}

/** Carrega uma suíte de um arquivo `.yaml`, `.yml` ou `.json`. */
export async function carregarSuite(caminho: string): Promise<Suite> {
  const texto = await readFile(caminho, 'utf8');
  const formato = extname(caminho).toLowerCase() === '.json' ? 'json' : 'yaml';
  return analisarSuite(texto, formato, caminho);
}
