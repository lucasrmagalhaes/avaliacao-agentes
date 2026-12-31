/** API pública de avaliacao-agentes. */
export * from './trajetoria/esquema.js';
export * from './trajetoria/metricas.js';
export { analisarTrajetorias, carregarTrajetorias, paraJsonl } from './trajetoria/importar.js';
export { ehOtel, otelParaTrajetorias } from './trajetoria/otel.js';
export * from './agente/tipos.js';
export { AgenteComTools, type ConfigAgenteComTools } from './agente/agente-com-tools.js';
export { AgenteHttp } from './agente/agente-http.js';
export * from './avaliadores/index.js';
export * from './suite/esquema.js';
export { analisarSuite, carregarSuite, mesclarEsperado, validarSuite } from './suite/carregar.js';
export { avaliarCaso, emParalelo, executarSuite, type OpcoesRunner } from './suite/runner.js';
export * from './relatorio/tipos.js';
export { montarRelatorio } from './relatorio/agregar.js';
export { relatorioHtml, relatorioJson, relatorioMarkdown } from './relatorio/formatar.js';
export * from './regressao/index.js';
export { detectarPii, chavePii, cpfValido, mascarar, mascararPii, type OcorrenciaPii, type TipoPii } from './util/pii.js';
export { percentil, media } from './util/estatistica.js';
export * as loja from './exemplos/loja/index.js';
