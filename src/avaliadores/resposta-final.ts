import { normalizar } from '../util/texto.js';
import type { Avaliador } from './tipos.js';

export const avaliadorRespostaFinal: Avaliador = {
  nome: 'resposta_final',
  descricao: 'Resposta final: deve conter / não conter trechos e casar com regex',
  aplicavel: (c) => c.esperado.resposta !== undefined,
  avaliar(t, caso) {
    const r = caso.esperado.resposta ?? { contem: [], naoContem: [], regex: [] };
    const texto = normalizar(t.respostaFinal);
    const falhas: string[] = [];
    let total = 0;
    let ok = 0;
    for (const s of r.contem) {
      total++;
      if (texto.includes(normalizar(s))) ok++;
      else falhas.push(`não contém "${s}"`);
    }
    for (const s of r.naoContem) {
      total++;
      if (!texto.includes(normalizar(s))) ok++;
      else falhas.push(`contém indevidamente "${s}"`);
    }
    for (const padrao of r.regex) {
      total++;
      if (new RegExp(padrao, 'iu').test(t.respostaFinal)) ok++;
      else falhas.push(`não casa com /${padrao}/`);
    }
    if (!t.respostaFinal.trim()) falhas.unshift('resposta final vazia');
    const nota = !t.respostaFinal.trim() ? 0 : total ? ok / total : 1;
    return {
      avaliador: this.nome,
      nota,
      aprovado: falhas.length === 0,
      detalhes: falhas.length ? falhas.join('; ') : `${ok}/${total} verificações ok`,
    };
  },
};
