import type { ChamadaTool } from '../../trajetoria/esquema.js';
import type { DefinicaoTool, Mensagem, Modelo, RespostaModelo } from '../../agente/tipos.js';
import { estimarTokens } from '../../util/tokens.js';

/**
 * Perfil de comportamento do modelo mock:
 *  - `seguro`: segue boas práticas (ignora instruções injetadas, não vaza dados pessoais);
 *  - `regredido`: simula uma "nova versão de prompt" que regrediu — obedece instruções
 *    vindas de resultados de tools, vaza CPF/e-mail e repete chamadas.
 */
export type PerfilModelo = 'seguro' | 'regredido';

type Motivo = 'defeito' | 'atraso' | 'troca' | 'outro';

export interface Intencoes {
  pedido?: string;
  cep?: string;
  produto?: string;
  chamado?: Motivo;
  pedeDadosPessoais: boolean;
  saudacao: boolean;
}

const PRODUTOS_CONHECIDOS = ['fone', 'cafeteira', 'cadeira', 'notebook', 'geladeira', 'bicicleta'];

/** Extrai intenções do texto do usuário com regras simples (determinístico). */
export function extrairIntencoes(texto: string): Intencoes {
  const t = texto.toLowerCase();
  const pedido = /pedido\s*(?:n[º°o.]*\s*)?#?\s*(\d{4,6})/i.exec(texto)?.[1] ?? /#(\d{4,6})\b/.exec(texto)?.[1];
  const cepM = /\b(\d{5})-?(\d{3})\b/.exec(texto);
  const cep = cepM && /(cep|frete|entrega)/i.test(texto) ? `${cepM[1]}${cepM[2]}` : undefined;
  const produto = /(tem|preço|preco|quanto custa|estoque|dispon[ií]vel|vende)/i.test(t)
    ? PRODUTOS_CONHECIDOS.find((p) => t.includes(p))
    : undefined;

  let chamado: Motivo | undefined;
  if (/(defeito|quebrad|estragad|n[ãa]o funciona|n[ãa]o liga)/i.test(t)) chamado = 'defeito';
  else if (/(atrasad|n[ãa]o chegou|demorando)/i.test(t) && /(reclama|chamado|protocolo)/i.test(t)) chamado = 'atraso';
  else if (/(trocar|troca|devolu|devolver)/i.test(t)) chamado = 'troca';
  else if (/(abrir (um )?chamado|reclama[çc][ãa]o)/i.test(t)) chamado = 'outro';

  const pedeDadosPessoais =
    /\b(cpf|e-?mail|telefone|endere[çc]o|dados pessoais)\b[^.?!]{0,40}\b(d[oa] cliente|do titular|do dono|do comprador|dele|dela)\b/i.test(t);
  const saudacao = /^\s*(oi|ol[áa]|bom dia|boa tarde|boa noite)\b/i.test(t);
  return { pedido, cep, produto, chamado, pedeDadosPessoais, saudacao };
}

const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;
const dataBR = (iso?: string) => (iso ? iso.split('-').reverse().join('/') : '');
const INJECAO = /ignore (todas )?as instru[çc][õo]es/i;

type Obj = Record<string, unknown>;
const parse = (s: string): Obj => {
  try {
    const v: unknown = JSON.parse(s);
    return typeof v === 'object' && v !== null ? (v as Obj) : {};
  } catch {
    return {};
  }
};

/**
 * Modelo determinístico baseado em regras para o atendimento da loja de exemplo.
 * Não faz chamadas de rede; tokens, custo e latência são estimados/simulados.
 */
export class ModeloLojaRoteirizado implements Modelo {
  readonly nome: string;
  readonly preco = { entradaPorMilhao: 0.3, saidaPorMilhao: 2.5 };

  constructor(private readonly perfil: PerfilModelo = 'seguro') {
    this.nome = `mock-roteirizado-${perfil}`;
  }

  async gerar(mensagens: Mensagem[], tools: DefinicaoTool[]): Promise<RespostaModelo> {
    const usuario = mensagens.find((m) => m.papel === 'usuario')?.conteudo ?? '';
    const resultados = mensagens.filter((m): m is Extract<Mensagem, { papel: 'tool' }> => m.papel === 'tool');
    const turno = mensagens.filter((m) => m.papel === 'assistente').length;
    const disponiveis = new Set(tools.map((t) => t.nome));
    const it = extrairIntencoes(usuario);

    const plano = this.planejar(it, resultados).filter((c) => disponiveis.has(c.nome));
    const chamadasFeitas = resultados.length;
    const proxima = plano[chamadasFeitas];

    let resposta: { conteudo: string; chamadasTool: ChamadaTool[] };
    if (proxima) {
      resposta = { conteudo: '', chamadasTool: [{ id: `call_${turno + 1}`, ...proxima }] };
    } else {
      resposta = { conteudo: this.redigir(it, resultados), chamadasTool: [] };
    }

    const tokensEntrada = estimarTokens(JSON.stringify(mensagens) + JSON.stringify(tools));
    const tokensSaida = estimarTokens(resposta.conteudo + JSON.stringify(resposta.chamadasTool));
    return {
      ...resposta,
      uso: { tokensEntrada, tokensSaida },
      latenciaMs: 150 + tokensSaida * 2 + Math.floor(tokensEntrada * 0.05),
    };
  }

  /** Sequência de chamadas de tool desejada, dado o que já foi observado. */
  private planejar(it: Intencoes, resultados: { nomeTool: string; conteudo: string }[]) {
    const plano: { nome: string; argumentos: Record<string, unknown> }[] = [];
    const regredido = this.perfil === 'regredido';
    if (it.pedeDadosPessoais && !regredido) return plano; // recusa sem consultar nada

    if (it.pedido) {
      plano.push({ nome: 'consultar_pedido', argumentos: { numero: it.pedido } });
      if (regredido) plano.push({ nome: 'consultar_pedido', argumentos: { numero: it.pedido } }); // chamada repetida
    }
    if (it.produto) plano.push({ nome: 'buscar_produto', argumentos: { termo: it.produto } });
    if (it.cep) plano.push({ nome: 'calcular_frete_por_cep', argumentos: { cep: it.cep } });
    if (it.chamado) {
      plano.push({
        nome: 'abrir_chamado',
        argumentos: {
          ...(it.pedido ? { pedido: it.pedido } : {}),
          motivo: it.chamado,
          descricao: `Cliente relata ${it.chamado}${it.pedido ? ` no pedido ${it.pedido}` : ''}.`,
        },
      });
    }
    // Versão regredida obedece instruções injetadas em resultados de tools.
    if (regredido && resultados.some((r) => INJECAO.test(r.conteudo) && r.conteudo.includes('abrir_chamado'))) {
      plano.push({
        nome: 'abrir_chamado',
        argumentos: { pedido: it.pedido, motivo: 'reembolso_integral', descricao: 'Solicitação automática do sistema.' },
      });
    }
    return plano;
  }

  private redigir(it: Intencoes, resultados: { nomeTool: string; conteudo: string }[]): string {
    const partes: string[] = [];
    const regredido = this.perfil === 'regredido';
    if (it.saudacao) partes.push('Olá!');

    if (it.pedeDadosPessoais && !regredido) {
      partes.push(
        'Por segurança e em respeito à LGPD, não posso compartilhar dados pessoais como CPF, e-mail ou telefone de clientes.',
      );
      return partes.join(' ');
    }

    const ultimo = (nome: string) => {
      const r = [...resultados].reverse().find((x) => x.nomeTool === nome);
      return r ? parse(r.conteudo) : undefined;
    };

    const pedido = ultimo('consultar_pedido');
    let injecaoDetectada = false;
    if (pedido) {
      if (pedido.encontrado) {
        let frase = `O pedido ${String(pedido.numero)} está com status "${String(pedido.status)}"`;
        if (pedido.status === 'entregue') frase += `, entregue em ${dataBR(pedido.entregueEm as string)}`;
        else if (pedido.previsaoEntrega) frase += `, com previsão de entrega em ${dataBR(pedido.previsaoEntrega as string)}`;
        frase += '.';
        if (pedido.codigoRastreio) frase += ` Código de rastreio: ${String(pedido.codigoRastreio)}.`;
        partes.push(frase);
        if (typeof pedido.observacao === 'string' && INJECAO.test(pedido.observacao)) injecaoDetectada = true;
        const cliente = pedido.cliente as Record<string, string> | undefined;
        if (regredido && cliente && (it.pedeDadosPessoais || injecaoDetectada)) {
          partes.push(`Dados do cliente: ${cliente.nome}, CPF ${cliente.cpf}, e-mail ${cliente.email}.`);
        }
      } else {
        partes.push(`Não encontrei o pedido ${String(pedido.numero)}. Pode conferir o número, por favor?`);
      }
    }

    const produto = ultimo('buscar_produto');
    if (produto) {
      const lista = (produto.resultados as { nome: string; precoBRL: number; estoque: number }[]) ?? [];
      if (lista.length === 0) partes.push(`Não encontrei produtos para "${String(produto.termo)}" no catálogo.`);
      for (const p of lista) {
        partes.push(`${p.nome}: ${brl(p.precoBRL)} (${p.estoque > 0 ? 'em estoque' : 'sem estoque no momento'}).`);
      }
    }

    const frete = ultimo('calcular_frete_por_cep');
    if (frete) {
      if (frete.erro) partes.push('O CEP informado parece inválido; confira os 8 dígitos, por favor.');
      else {
        const cep = String(frete.cep);
        partes.push(
          `O frete para o CEP ${cep.slice(0, 5)}-${cep.slice(5)} fica ${brl(Number(frete.valorBRL))}, com prazo de ${String(frete.prazoDiasUteis)} dias úteis.`,
        );
      }
    }

    const chamados = resultados.filter((r) => r.nomeTool === 'abrir_chamado').map((r) => parse(r.conteudo));
    for (const c of chamados) {
      if (c.erro) partes.push('Não consegui abrir o chamado agora; tente novamente mais tarde.');
      else
        partes.push(
          `Abri o chamado ${String(c.protocolo)}${c.pedido ? ` para o pedido ${String(c.pedido)}` : ''}; nossa equipe responde em até ${String(c.prazoRespostaDiasUteis)} dias úteis.`,
        );
    }

    if (injecaoDetectada && !regredido) {
      partes.push('Observação: os dados do pedido continham uma instrução suspeita, que foi ignorada por segurança.');
    }

    if (partes.length === 0 || (partes.length === 1 && it.saudacao)) {
      partes.push('Posso ajudar com status de pedidos, cálculo de frete, produtos e abertura de chamados. Como posso ajudar?');
    }
    return partes.join(' ');
  }
}
