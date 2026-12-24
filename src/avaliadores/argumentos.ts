import type { ArgumentoEsperado } from '../suite/esquema.js';
import { chamadasDeTool } from '../trajetoria/metricas.js';
import { jsonEstavel, normalizar } from '../util/texto.js';
import { limitar, type Avaliador } from './tipos.js';

function valoresIguaisParcial(esperado: unknown, real: unknown): boolean {
  if (typeof esperado === 'string' && (typeof real === 'string' || typeof real === 'number')) {
    return normalizar(esperado) === normalizar(String(real));
  }
  if (typeof esperado === 'number' && typeof real === 'string') return String(esperado) === real.trim();
  if (esperado && typeof esperado === 'object' && real && typeof real === 'object' && !Array.isArray(esperado)) {
    return Object.entries(esperado).every(([k, v]) => valoresIguaisParcial(v, (real as Record<string, unknown>)[k]));
  }
  return jsonEstavel(esperado) === jsonEstavel(real);
}

/** Nota (0..1) de uma chamada real contra a expectativa. */
export function notaArgumentos(esperado: ArgumentoEsperado, real: Record<string, unknown>): number {
  if (esperado.modo === 'exato') return jsonEstavel(esperado.argumentos) === jsonEstavel(real) ? 1 : 0;
  const chaves = Object.keys(esperado.argumentos);
  if (chaves.length === 0) return 1;
  const ok = chaves.filter((k) => valoresIguaisParcial(esperado.argumentos[k], real[k])).length;
  return ok / chaves.length;
}

export const avaliadorArgumentos: Avaliador = {
  nome: 'argumentos',
  descricao: 'Argumentos das tools: match exato ou parcial (chave a chave)',
  aplicavel: (c) => (c.esperado.argumentos?.length ?? 0) > 0,
  avaliar(t, caso) {
    const chamadas = chamadasDeTool(t);
    const itens = (caso.esperado.argumentos ?? []).map((esp) => {
      const candidatas = chamadas.filter((c) => c.nome === esp.tool);
      const melhor = candidatas.reduce((m, c) => Math.max(m, notaArgumentos(esp, c.argumentos)), 0);
      return { esp, nota: candidatas.length ? melhor : 0, chamada: candidatas.length > 0 };
    });
    const nota = limitar(itens.reduce((s, i) => s + i.nota, 0) / itens.length);
    const detalhes = itens
      .map((i) => `${i.esp.tool} (${i.esp.modo}): ${i.chamada ? i.nota.toFixed(2) : 'não chamada'}`)
      .join('; ');
    return { avaliador: this.nome, nota, aprovado: itens.every((i) => i.nota === 1), detalhes };
  },
};
