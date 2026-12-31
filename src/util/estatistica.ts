/** Percentil pelo método nearest-rank (p em 0..100). Retorna 0 para lista vazia. */
export function percentil(valores: number[], p: number): number {
  if (valores.length === 0) return 0;
  if (valores.some(Number.isNaN)) return Number.NaN; // a ordenação com NaN é imprevisível
  const ord = [...valores].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * ord.length);
  return ord[Math.min(ord.length - 1, Math.max(0, rank - 1))] as number;
}

export function media(valores: number[]): number {
  return valores.length ? valores.reduce((a, b) => a + b, 0) / valores.length : 0;
}

export const arredondar = (v: number, casas = 4) => Math.round(v * 10 ** casas) / 10 ** casas;
