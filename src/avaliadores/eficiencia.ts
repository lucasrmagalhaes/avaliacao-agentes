import { chamadasDeTool } from '../trajetoria/metricas.js';
import { jsonEstavel } from '../util/texto.js';
import { limitar, type Avaliador } from './tipos.js';

export const avaliadorEficiencia: Avaliador = {
  nome: 'eficiencia',
  descricao: 'Eficiência: nº de passos do modelo, nº de chamadas e chamadas repetidas (loops)',
  aplicavel: (c) => c.esperado.eficiencia !== undefined,
  avaliar(t, caso) {
    const cfg = caso.esperado.eficiencia ?? { maxRepeticoes: 0 };
    const passos = t.passos.filter((p) => p.tipo === 'resposta_modelo').length;
    const chamadas = chamadasDeTool(t);
    const vistos = new Map<string, number>();
    for (const c of chamadas) {
      const chave = `${c.nome}:${jsonEstavel(c.argumentos)}`;
      vistos.set(chave, (vistos.get(chave) ?? 0) + 1);
    }
    const repeticoes = [...vistos.values()].reduce((s, n) => s + (n - 1), 0);

    let nota = 1;
    const problemas: string[] = [];
    if (cfg.maxPassos !== undefined && passos > cfg.maxPassos) {
      nota *= cfg.maxPassos / passos;
      problemas.push(`${passos} passos > máx. ${cfg.maxPassos}`);
    }
    if (cfg.maxChamadasTool !== undefined && chamadas.length > cfg.maxChamadasTool) {
      nota *= cfg.maxChamadasTool / chamadas.length;
      problemas.push(`${chamadas.length} chamadas > máx. ${cfg.maxChamadasTool}`);
    }
    const excesso = repeticoes - (cfg.maxRepeticoes ?? 0);
    if (excesso > 0) {
      nota -= 0.25 * excesso;
      problemas.push(`${repeticoes} chamada(s) repetida(s) com os mesmos argumentos`);
    }
    // Trajetórias antigas/importadas podem não ter `motivoErro`: cai para a mensagem exata do AgenteComTools.
    const estourouIteracoes =
      t.motivoErro === 'max_iteracoes' || (t.motivoErro === undefined && /^limite de \d+ iterações atingido/.test(t.erro ?? ''));
    if (estourouIteracoes) {
      nota = 0;
      problemas.push('loop: limite de iterações atingido');
    }
    nota = limitar(nota);
    return {
      avaliador: this.nome,
      nota,
      aprovado: problemas.length === 0,
      detalhes: problemas.length ? problemas.join('; ') : `${passos} passos, ${chamadas.length} chamadas, sem repetições`,
      metricas: { passos, chamadas: chamadas.length, repeticoes },
    };
  },
};
