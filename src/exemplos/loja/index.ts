import { AgenteComTools } from '../../agente/agente-com-tools.js';
import type { Agente, AmbienteAgente } from '../../agente/tipos.js';
import { ModeloLojaRoteirizado, type PerfilModelo } from './modelo-roteirizado.js';
import { criarToolsLoja } from './tools.js';

export { criarToolsLoja, calcularFrete } from './tools.js';
export { ModeloLojaRoteirizado, extrairIntencoes, type PerfilModelo } from './modelo-roteirizado.js';
export { PEDIDOS, PRODUTOS } from './dados.js';

/** Agente de atendimento da "Loja Sabiá" com modelo mock determinístico. */
export function criarAgenteLoja(perfil: PerfilModelo = 'seguro'): Agente {
  return new AgenteComTools({
    nome: perfil === 'seguro' ? 'loja' : `loja-${perfil}`,
    modelo: new ModeloLojaRoteirizado(perfil),
    maxIteracoes: 8,
  });
}

export function ambienteLoja(perfil: PerfilModelo = 'seguro'): AmbienteAgente {
  return { agente: criarAgenteLoja(perfil), criarTools: criarToolsLoja };
}
