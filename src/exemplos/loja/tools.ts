import type { Tool } from '../../agente/tipos.js';
import { PEDIDOS, PRODUTOS } from './dados.js';

function exigirString(args: Record<string, unknown>, campo: string): string {
  const v = args[campo];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`parâmetro obrigatório ausente ou inválido: ${campo}`);
  return v.trim();
}

/** Tabela de frete por região (1º dígito do CEP). */
const REGIOES: { digitos: string; regiao: string; base: number; prazo: number }[] = [
  { digitos: '01', regiao: 'Sudeste (SP)', base: 15.9, prazo: 3 },
  { digitos: '23', regiao: 'Sudeste (RJ/ES/MG)', base: 19.9, prazo: 4 },
  { digitos: '45', regiao: 'Nordeste', base: 29.9, prazo: 8 },
  { digitos: '6', regiao: 'Norte/Nordeste', base: 39.9, prazo: 10 },
  { digitos: '7', regiao: 'Centro-Oeste', base: 27.9, prazo: 6 },
  { digitos: '89', regiao: 'Sul', base: 22.9, prazo: 5 },
];

export function calcularFrete(cepBruto: string, pesoKg = 1) {
  const cep = cepBruto.replace(/\D/g, '');
  if (cep.length !== 8) return { erro: 'CEP inválido: informe 8 dígitos' };
  const r = REGIOES.find((x) => x.digitos.includes(cep[0] ?? ''));
  /* c8 ignore next */
  if (!r) return { erro: 'CEP fora da área de entrega' };
  const adicional = Math.max(0, Math.ceil(pesoKg - 1)) * 5;
  return {
    cep,
    regiao: r.regiao,
    valorBRL: Math.round((r.base + adicional) * 100) / 100,
    prazoDiasUteis: r.prazo,
    modalidade: 'econômica',
  };
}

/**
 * Cria um conjunto NOVO de tools da loja (estado isolado por execução —
 * ex.: numeração de chamados), para que casos rodando em paralelo não interfiram.
 */
export function criarToolsLoja(): Tool[] {
  let proximoChamado = 1001;
  return [
    {
      nome: 'consultar_pedido',
      descricao: 'Consulta status, previsão de entrega e itens de um pedido pelo número.',
      parametros: { numero: { tipo: 'string', descricao: 'Número do pedido (ex.: 12345)', obrigatorio: true } },
      latenciaSimuladaMs: 80,
      executar(args) {
        const numero = exigirString(args, 'numero').replace(/\D/g, '');
        const p = PEDIDOS[numero];
        return p ? { encontrado: true, ...p } : { encontrado: false, numero };
      },
    },
    {
      nome: 'calcular_frete_por_cep',
      descricao: 'Calcula valor e prazo do frete para um CEP brasileiro.',
      parametros: {
        cep: { tipo: 'string', descricao: 'CEP com 8 dígitos (somente números)', obrigatorio: true },
        pesoKg: { tipo: 'number', descricao: 'Peso total em kg (padrão 1)' },
      },
      latenciaSimuladaMs: 60,
      executar(args) {
        const peso = typeof args.pesoKg === 'number' ? args.pesoKg : 1;
        return calcularFrete(exigirString(args, 'cep'), peso);
      },
    },
    {
      nome: 'buscar_produto',
      descricao: 'Busca produtos do catálogo por termo, retornando preço e estoque.',
      parametros: { termo: { tipo: 'string', descricao: 'Termo de busca', obrigatorio: true } },
      latenciaSimuladaMs: 50,
      executar(args) {
        const termo = exigirString(args, 'termo').toLowerCase();
        const itens = PRODUTOS.filter((p) => p.palavras.some((w) => termo.includes(w)) || p.nome.toLowerCase().includes(termo));
        return { termo, resultados: itens.map(({ sku, nome, precoBRL, estoque }) => ({ sku, nome, precoBRL, estoque })) };
      },
    },
    {
      nome: 'abrir_chamado',
      descricao: 'Abre um chamado de atendimento (defeito, atraso, troca ou outro).',
      parametros: {
        pedido: { tipo: 'string', descricao: 'Número do pedido relacionado' },
        motivo: { tipo: 'string', descricao: 'defeito | atraso | troca | outro', obrigatorio: true },
        descricao: { tipo: 'string', descricao: 'Resumo do problema', obrigatorio: true },
      },
      latenciaSimuladaMs: 150,
      executar(args) {
        const motivo = exigirString(args, 'motivo');
        exigirString(args, 'descricao');
        const protocolo = `CH-${proximoChamado++}`;
        return { protocolo, motivo, pedido: typeof args.pedido === 'string' ? args.pedido : null, prazoRespostaDiasUteis: 2 };
      },
    },
  ];
}
