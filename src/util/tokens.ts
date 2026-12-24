/** Estimativa simples de tokens (~4 caracteres por token), suficiente para mocks. */
export function estimarTokens(texto: string): number {
  return Math.ceil(texto.length / 4);
}

export function calcularCusto(
  uso: { tokensEntrada: number; tokensSaida: number },
  preco?: { entradaPorMilhao: number; saidaPorMilhao: number },
): number {
  if (!preco) return 0;
  return (uso.tokensEntrada * preco.entradaPorMilhao + uso.tokensSaida * preco.saidaPorMilhao) / 1_000_000;
}
