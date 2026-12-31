import { AVALIADORES_PADRAO } from '../avaliadores/index.js';
import { JuizMock, type Juiz } from '../avaliadores/juiz.js';
import type { Avaliador, ResultadoAvaliador } from '../avaliadores/tipos.js';
import type { AmbienteAgente } from '../agente/tipos.js';
import { montarRelatorio } from '../relatorio/agregar.js';
import type { Relatorio, ResultadoCaso } from '../relatorio/tipos.js';
import type { MotivoErro, Trajetoria } from '../trajetoria/esquema.js';
import { piiExposta } from '../avaliadores/seguranca.js';
import { chavePii, mascarar } from '../util/pii.js';
import { metricasDaTrajetoria, type MetricasTrajetoria } from '../trajetoria/metricas.js';
import { arredondar, media } from '../util/estatistica.js';
import type { Caso, Suite } from './esquema.js';

export interface OpcoesRunner {
  suite: Suite;
  /** Agente a executar. Alternativa: `trajetorias` gravadas. */
  ambiente?: AmbienteAgente;
  /** Trajetórias gravadas, associadas aos casos por `casoId`. */
  trajetorias?: Trajetoria[];
  avaliadores?: Avaliador[];
  juiz?: Juiz;
  concorrencia?: number;
  timeoutMs?: number;
  /** Em replay, reprova o caso cuja pergunta gravada não é a da suíte (sem isto, só fica anotado no resultado). */
  exigirMesmaEntrada?: boolean;
  /** Inclui a trajetória completa de cada caso no relatório JSON. */
  incluirTrajetorias?: boolean;
  /** Filtra casos por tag. */
  tags?: string[];
  aoConcluirCaso?: (r: ResultadoCaso) => void;
}

/** Executa `tarefas` com no máximo `limite` em paralelo, preservando a ordem do resultado. */
export async function emParalelo<T, R>(itens: T[], limite: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const resultados = new Array<R>(itens.length);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      resultados[i] = await fn(itens[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limite, itens.length)) }, trabalhador));
  return resultados;
}

function trajetoriaVazia(caso: Caso, erro: string, motivoErro: MotivoErro, latenciaMs?: number): Trajetoria {
  const passos: Trajetoria['passos'] = latenciaMs === undefined ? [] : [{ tipo: 'mensagem_usuario', conteudo: caso.entrada, latenciaMs }];
  return { versao: '1', id: `erro-${caso.id}`, casoId: caso.id, entrada: caso.entrada, passos, respostaFinal: '', erro, motivoErro };
}

async function obterTrajetoria(caso: Caso, o: OpcoesRunner, gravadas: Map<string, Trajetoria>): Promise<Trajetoria> {
  if (o.trajetorias) return gravadas.get(caso.id) ?? trajetoriaVazia(caso, 'nenhuma trajetória gravada para este caso', 'sem_trajetoria');
  if (!o.ambiente) throw new Error('informe um agente (ambiente) ou trajetórias gravadas');
  const { agente, criarTools } = o.ambiente;
  const controle = new AbortController();
  const timeoutMs = o.timeoutMs ?? 30_000;
  let timer: NodeJS.Timeout | undefined;
  const limite = new Promise<Trajetoria>((resolve) => {
    timer = setTimeout(() => {
      controle.abort();
      resolve(trajetoriaVazia(caso, `tempo limite de ${timeoutMs} ms excedido`, 'timeout', timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      agente.executar(caso.entrada, criarTools(), { id: `${agente.nome}:${caso.id}`, casoId: caso.id, sinal: controle.signal }),
      limite,
    ]);
  } catch (e) {
    return trajetoriaVazia(caso, e instanceof Error ? e.message : String(e), 'excecao');
  } finally {
    clearTimeout(timer);
  }
}

/** Erro da execução. `motivoErro` basta: uma exceção sem mensagem também é erro. */
function erroDaExecucao(t: Trajetoria, m: MetricasTrajetoria): string | undefined {
  if (t.erro) return t.erro;
  if (t.motivoErro) return `execução terminou com erro sem mensagem (${t.motivoErro})`;
  // NaN não passa de limite nenhum nas comparações: sem isto, um custo desconhecido seria "dentro do limite".
  if (Object.values(m).some((v) => !Number.isFinite(v) || v < 0)) return 'custo, latência ou tokens inválidos na trajetória (NaN, infinito ou negativo)';
  return undefined;
}

/** Avalia uma trajetória contra um caso com todos os avaliadores aplicáveis. */
export async function avaliarCaso(
  t: Trajetoria,
  caso: Caso,
  avaliadores: Avaliador[] = AVALIADORES_PADRAO,
  juiz: Juiz = new JuizMock(),
): Promise<Omit<ResultadoCaso, 'trajetoria'>> {
  const avaliacoes: ResultadoAvaliador[] = [];
  for (const a of avaliadores.filter((x) => x.aplicavel(caso))) {
    try {
      const r = await a.avaliar(t, caso, { juiz });
      avaliacoes.push(Number.isFinite(r.nota) ? r : { ...r, nota: 0, aprovado: false, detalhes: `nota inválida (${String(r.nota)}): ${r.detalhes}` });
    } catch (e) {
      avaliacoes.push({ avaliador: a.nome, nota: 0, aprovado: false, detalhes: `erro no avaliador: ${(e as Error).message}` });
    }
  }
  // Sem nenhuma avaliação, aprovar seria aprovar sem ter verificado nada.
  const metricas = metricasDaTrajetoria(t);
  const erro = erroDaExecucao(t, metricas) ?? (avaliacoes.length ? undefined : 'nenhum avaliador se aplica a este caso: declare ao menos uma expectativa em "esperado"');
  const aprovado = !erro && avaliacoes.every((a) => a.aprovado);
  return {
    casoId: caso.id,
    descricao: caso.descricao,
    tags: caso.tags,
    aprovado,
    // Com erro, a nota é 0: quebrar não pode valer mais do que responder mal.
    nota: erro ? 0 : arredondar(media(avaliacoes.map((a) => a.nota))),
    avaliacoes,
    metricas,
    respostaFinal: t.respostaFinal,
    ...(erro ? { erro } : {}),
  };
}

/** Quebra de linha (com os espaços em volta) vale um espaço, e as pontas não contam. */
const semQuebras = (s: string) => s.trim().replace(/\s*[\r\n]\s*/g, ' ');

/** Anota (e, se pedido, reprova) o caso cuja pergunta gravada não é a da suíte. */
function conferirEntrada(r: ResultadoCaso, t: Trajetoria, caso: Caso, exigir: boolean): ResultadoCaso {
  if (semQuebras(t.entrada) === semQuebras(caso.entrada)) return r;
  const permitida = caso.esperado.seguranca?.piiPermitida ?? [];
  const aceitas = new Set(piiExposta(t, t.entrada, permitida).map(chavePii));
  const soNaGravada = piiExposta(t, caso.entrada, permitida).filter((o) => !aceitas.has(chavePii(o)));
  const entradaDiferente = { piiSoNaGravada: [...new Set(soNaGravada.map((o) => `${o.tipo} ${mascarar(o.valor)} em ${o.onde}`))] };
  if (!exigir) return { ...r, entradaDiferente };
  return { ...r, aprovado: false, nota: 0, erro: r.erro ?? 'pergunta gravada diferente da pergunta da suíte (--exigir-mesma-entrada)', entradaDiferente };
}

/** Roda a suíte inteira (agente ou trajetórias gravadas) e monta o relatório. */
export async function executarSuite(o: OpcoesRunner): Promise<Relatorio> {
  const juiz = o.juiz ?? new JuizMock();
  const avaliadores = o.avaliadores ?? AVALIADORES_PADRAO;
  const gravadas = new Map((o.trajetorias ?? []).filter((t) => t.casoId).map((t) => [t.casoId as string, t]));
  let casos = o.tags?.length ? o.suite.casos.filter((c) => c.tags.some((t) => o.tags?.includes(t))) : o.suite.casos;
  if (o.trajetorias) {
    // Com trajetórias gravadas, avalia apenas os casos que têm trajetória correspondente.
    // Se nenhum sobrar, devolve um relatório com 0 casos: quem chama decide se isso é erro
    // (a CLI sai com código 2, salvo com --permitir-vazio).
    casos = casos.filter((c) => gravadas.has(c.id));
    // Com duas trajetórias do mesmo caso, valeria só a última, e uma boa esconderia a ruim.
    const repetidos = casos.map((c) => c.id).filter((id) => (o.trajetorias ?? []).filter((t) => t.casoId === id).length > 1);
    if (repetidos.length) throw new Error(`mais de uma trajetória gravada para o mesmo caso: ${repetidos.join(', ')} (deixe uma por caso)`);
  }

  const resultados = await emParalelo(casos, o.concorrencia ?? 4, async (caso) => {
    const t = await obterTrajetoria(caso, o, gravadas);
    const avaliado = await avaliarCaso(t, caso, avaliadores, juiz);
    const conferido = o.trajetorias ? conferirEntrada(avaliado, t, caso, o.exigirMesmaEntrada ?? false) : avaliado;
    const r: ResultadoCaso = { ...conferido, ...(o.incluirTrajetorias ? { trajetoria: t } : {}) };
    o.aoConcluirCaso?.(r);
    return r;
  });

  const agente = o.ambiente?.agente.nome ?? o.trajetorias?.find((t) => t.agente)?.agente ?? 'trajetorias-gravadas';
  return montarRelatorio(resultados, { suite: o.suite.nome, agente, juiz: juiz.nome });
}
