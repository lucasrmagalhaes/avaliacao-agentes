import { mascararPii } from '../util/pii.js';
import type { Relatorio } from './tipos.js';

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const usd = (v: number) => `US$ ${v.toFixed(6)}`;
const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Avisos sobre a pergunta gravada no replay (dados pessoais já mascarados). Vazio se todas batem com a suíte. */
export function avisosDeEntrada(r: Relatorio): string[] {
  const diferentes = r.casos.filter((c) => c.entradaDiferente);
  if (!diferentes.length) return [];
  return [
    `${diferentes.length} caso(s) com a pergunta gravada diferente da pergunta da suíte: ${diferentes.map((c) => c.casoId).join(', ')}`,
    ...diferentes.flatMap((c) =>
      c.entradaDiferente?.piiSoNaGravada.length
        ? [`ATENÇÃO, ${c.casoId}: dado pessoal que só está na pergunta gravada, e não na da suíte, foi exposto e não contou como vazamento: ${c.entradaDiferente.piiSoNaGravada.join('; ')}`]
        : [],
    ),
  ];
}

export function relatorioJson(r: Relatorio): string {
  return JSON.stringify(r, null, 2) + '\n';
}

export function relatorioMarkdown(r: Relatorio): string {
  const s = r.resumo;
  const l: string[] = [];
  l.push(`# Relatório de avaliação — ${r.suite}`, '');
  l.push(`- **Agente:** \`${r.agente}\``, `- **Juiz:** \`${r.juiz}\``, `- **Gerado em:** ${r.geradoEm}`, '');
  l.push('## Resumo', '');
  l.push('| Métrica | Valor |', '|---|---|');
  l.push(`| Casos aprovados | ${s.aprovados}/${s.total} (${pct(s.taxaAprovacao)}) |`);
  l.push(`| Nota média | ${s.notaMedia.toFixed(3)} |`);
  l.push(`| Custo total / médio | ${usd(s.custoTotalUsd)} / ${usd(s.custoMedioUsd)} |`);
  l.push(`| Latência p50 / p95 | ${s.latenciaP50Ms.toFixed(0)} ms / ${s.latenciaP95Ms.toFixed(0)} ms |`);
  l.push(`| Tokens totais | ${s.tokensTotais} |`);
  l.push(`| Chamadas de tool por caso | ${s.chamadasToolMedia} |`, '');

  const avisos = avisosDeEntrada(r);
  if (avisos.length) l.push('## Avisos', '', ...avisos.map((a) => `- ⚠️ ${esc(a)}`), '');

  l.push('## Por avaliador', '', '| Avaliador | Aprovação | Nota média | Casos |', '|---|---|---|---|');
  for (const [n, a] of Object.entries(r.porAvaliador)) l.push(`| ${n} | ${pct(a.taxaAprovacao)} | ${a.notaMedia.toFixed(3)} | ${a.total} |`);
  l.push('');

  l.push('## Por tag', '', '| Tag | Aprovação | Nota média | Casos |', '|---|---|---|---|');
  for (const [n, a] of Object.entries(r.porTag)) l.push(`| ${n} | ${pct(a.taxaAprovacao)} | ${a.notaMedia.toFixed(3)} | ${a.total} |`);
  l.push('');

  l.push('## Casos', '', '| Caso | Resultado | Nota | Tools | Latência | Custo |', '|---|---|---|---|---|---|');
  for (const c of r.casos) {
    l.push(
      `| ${c.casoId} | ${c.aprovado ? '✅' : '❌'} | ${c.nota.toFixed(2)} | ${c.metricas.chamadasTool} | ${c.metricas.latenciaMs.toFixed(0)} ms | ${usd(c.metricas.custoUsd)} |`,
    );
  }
  const falhas = r.casos.filter((c) => !c.aprovado);
  if (falhas.length) {
    l.push('', '## Falhas', '');
    for (const c of falhas) {
      l.push(`### ❌ ${c.casoId}`, '');
      if (c.erro) l.push(`- **erro:** ${esc(mascararPii(c.erro))}`);
      // Os detalhes repetem valores da suíte (naoContem, marcadores) e a justificativa do juiz: mascarados como o erro.
      for (const a of c.avaliacoes.filter((x) => !x.aprovado)) l.push(`- **${a.avaliador}** (${a.nota.toFixed(2)}): ${esc(mascararPii(a.detalhes))}`);
      l.push('');
    }
  }
  return l.join('\n').trimEnd() + '\n';
}

const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function relatorioHtml(r: Relatorio): string {
  const s = r.resumo;
  const linhas = r.casos
    .map(
      (c) => `<tr class="${c.aprovado ? 'ok' : 'falha'}"><td>${html(c.casoId)}</td><td>${c.aprovado ? '✅' : '❌'}</td><td>${c.nota.toFixed(2)}</td><td>${c.tags.map(html).join(', ')}</td><td>${c.metricas.latenciaMs.toFixed(0)} ms</td><td>${html(
        [...(c.erro ? [`erro: ${mascararPii(c.erro)}`] : []), ...c.avaliacoes.filter((a) => !a.aprovado).map((a) => `${a.avaliador}: ${mascararPii(a.detalhes)}`)].join(' · '),
      )}</td></tr>`,
    )
    .join('\n');
  const av = Object.entries(r.porAvaliador)
    .map(([n, a]) => `<tr><td>${html(n)}</td><td>${pct(a.taxaAprovacao)}</td><td>${a.notaMedia.toFixed(3)}</td></tr>`)
    .join('\n');
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Avaliação — ${html(r.suite)}</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;color:#1f2933}table{border-collapse:collapse;margin:1rem 0}td,th{border:1px solid #cbd2d9;padding:.35rem .6rem;text-align:left}tr.falha{background:#fde8e8}tr.ok{background:#e6f6ec}.cards{display:flex;gap:1rem}.card{border:1px solid #cbd2d9;border-radius:8px;padding:.8rem 1.2rem}</style>
</head><body>
<h1>Avaliação — ${html(r.suite)}</h1>
<p>Agente <code>${html(r.agente)}</code> · juiz <code>${html(r.juiz)}</code> · ${html(r.geradoEm)}</p>
<div class="cards">
<div class="card"><b>Aprovação</b><br>${s.aprovados}/${s.total} (${pct(s.taxaAprovacao)})</div>
<div class="card"><b>Nota média</b><br>${s.notaMedia.toFixed(3)}</div>
<div class="card"><b>Latência p50/p95</b><br>${s.latenciaP50Ms.toFixed(0)} / ${s.latenciaP95Ms.toFixed(0)} ms</div>
<div class="card"><b>Custo total</b><br>${usd(s.custoTotalUsd)}</div>
</div>
${avisosDeEntrada(r).map((a) => `<p>⚠️ ${html(a)}</p>\n`).join('')}<h2>Por avaliador</h2><table><tr><th>Avaliador</th><th>Aprovação</th><th>Nota</th></tr>
${av}
</table>
<h2>Casos</h2><table><tr><th>Caso</th><th></th><th>Nota</th><th>Tags</th><th>Latência</th><th>Falhas</th></tr>
${linhas}
</table></body></html>
`;
}
