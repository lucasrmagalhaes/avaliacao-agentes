import { readFile } from 'node:fs/promises';
import { validarTrajetoria, type Trajetoria } from './esquema.js';
import { ehOtel, otelParaTrajetorias } from './otel.js';

/**
 * Converte texto JSON ou JSONL em trajetórias validadas.
 * Aceita: uma trajetória, um array de trajetórias, JSONL (uma por linha)
 * ou spans OpenTelemetry GenAI (OTLP/JSON ou lista simples de spans).
 */
export function analisarTrajetorias(texto: string, origem = 'entrada'): Trajetoria[] {
  const conteudo = texto.trim();
  if (!conteudo) return [];

  let dado: unknown;
  try {
    dado = JSON.parse(conteudo);
  } catch {
    // Não é um JSON único: tenta JSONL.
    return conteudo
      .split(/\r?\n/)
      .map((linha, i) => ({ linha: linha.trim(), i }))
      .filter(({ linha }) => linha.length > 0)
      .flatMap(({ linha, i }) => {
        let obj: unknown;
        try {
          obj = JSON.parse(linha);
        } catch {
          throw new Error(`${origem}: linha ${i + 1} não é JSON válido`);
        }
        return deObjeto(obj, `${origem}:${i + 1}`);
      });
  }
  return deObjeto(dado, origem);
}

function deObjeto(dado: unknown, origem: string): Trajetoria[] {
  if (ehOtel(dado)) return otelParaTrajetorias(dado);
  if (Array.isArray(dado)) return dado.map((d, i) => validarTrajetoria(d, `${origem}[${i}]`));
  return [validarTrajetoria(dado, origem)];
}

/** Lê um arquivo .json ou .jsonl de trajetórias gravadas. */
export async function carregarTrajetorias(caminho: string): Promise<Trajetoria[]> {
  const texto = await readFile(caminho, 'utf8');
  return analisarTrajetorias(texto, caminho);
}

/** Serializa trajetórias em JSONL. */
export function paraJsonl(trajetorias: Trajetoria[]): string {
  return trajetorias.map((t) => JSON.stringify(t)).join('\n') + (trajetorias.length ? '\n' : '');
}
