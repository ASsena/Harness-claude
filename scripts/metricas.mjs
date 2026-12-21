#!/usr/bin/env node
// Métricas por WI, para comparar uma WI com a outra e ver se cada mudança do harness funcionou.
//
//   node metricas.mjs resumo --wi <id> [--cwd <raiz do repo>]
//        grava ~/.claude/brixbroker/metricas/wi-<id>.json e tmp/pipeline/wi-<id>/metricas.md
//   node metricas.mjs painel [--cwd <raiz>] [--out <arquivo.html>]
//        recalcula as WIs de tmp/pipeline/ (mantém as gravadas que já não têm pasta) e monta o painel HTML
//   node metricas.mjs escape --wi <id da WI de origem> --descricao "<o que escapou>" [--achado-em <WI, bug ou PR>] [--cor 🔴|🟡]
//        registra um defeito que passou pela revisão e só apareceu depois do merge
//
// Fontes (nada novo é gravado durante o pipeline, só lido):
//   ~/.claude/brixbroker/pipeline-tokens.csv   tokens por agente, modelo e fase (hook tokens.mjs)
//   ~/.claude/brixbroker/pipeline-tempos.csv   fases com tipo trabalho/espera/esteira (log-fase.ps1)
//   tmp/pipeline/wi-<id>/ (e adicional-*/)      relatórios de review, visual, pré-review, fix, escalação e esteira
//   ~/.claude/brixbroker/defeitos-escapados.csv defeitos registrados com "escape"
//
// Custo: preço de tabela da API em USD por milhão de tokens, cache escrito como 5 minutos. Serve de peso para
// comparar WIs, não é a conta: numa assinatura, o que pesa é a cota. Grok e Gemini ficam fora do custo Claude.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = () => path.join(os.homedir(), '.claude', 'brixbroker');
const CSV_TOKENS = () => path.join(base(), 'pipeline-tokens.csv');
const CSV_TEMPOS = () => path.join(base(), 'pipeline-tempos.csv');
const CSV_ESCAPES = () => path.join(base(), 'defeitos-escapados.csv');
const DIR_METRICAS = () => path.join(base(), 'metricas');

// USD por milhão: entrada, escrita de cache (5 min), leitura de cache, saída.
export const PRECOS = {
  opus: [4, 5, 0.2, 20],
  sonnet: [2, 2.5, 0.1, 10],
  haiku: [0.1, 0.125, 0.01, 0.5],
};

export function familia(modelo) {
  const m = String(modelo || '').toLowerCase();
  for (const f of ['opus', 'sonnet', 'haiku', 'grok', 'gemini']) if (m.includes(f)) return f;
  return 'outro';
}

// Etapa do fluxo a partir da fase gravada e do agente.
export function etapa(fase, agente = '') {
  const f = String(fase || '').toLowerCase();
  const a = String(agente || '').toLowerCase();
  if (a.includes('mockup') || /^(mockup|portao-mockup)/.test(f)) return 'mockup';
  if (/^(planejamento|pre-analise|ondas|portao-plano|revalid)/.test(f) || a.includes('plan-task')) return 'planejamento';
  if (/^(implementacao|reconciliacao-onda)/.test(f) || a.includes('execute-task')) return 'implementação';
  if (/esteira|^push|permissao-remoto|-c\d|^pr\b|^pr-/.test(f) || a.includes('pr-agent')) return 'PR e esteira';
  if (/review|visual|fix|compilacao|graduacao|merge-master|escalacao|gate|reconciliacao-final|commit-final/.test(f)
    || /code-reviewer|visual-check|fix-task|graduation/.test(a)) return 'revisão e correção';
  return 'thread principal';
}

const lerCsv = (file) => {
  try {
    const linhas = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
    const cab = linhas.shift().split(';');
    return linhas.map((l) => Object.fromEntries(l.split(';').map((v, i) => [cab[i], v])));
  } catch { return []; }
};
const daWi = (valor, wi) => { const v = String(valor || '').replace(/^wi-/, ''); return v === wi || v.startsWith(`${wi}-`); };

export function custo(r) {
  const p = PRECOS[familia(r.modelo)];
  if (!p) return 0;
  const n = (k) => Number(r[k]) || 0;
  return (n('input') * p[0] + n('cache_escrita') * p[1] + n('cache_leitura') * p[2] + n('output') * p[3]) / 1e6;
}

export function tokensDaWi(linhas, wi) {
  const rows = linhas.filter((r) => daWi(r.wi, wi));
  const porEtapa = {}; const porAgente = {};
  let usd = 0; let contexto = 0; let contextoClaude = 0; let externo = 0;
  for (const r of rows) {
    const c = custo(r); const ctx = Number(r.contexto_total) || 0;
    const fam = familia(r.modelo);
    const e = etapa(r.fase, r.agente);
    const ag = `${String(r.agente || '?').replace(/^harness:/, '')} · ${r.modelo || '?'}`;
    for (const [mapa, chave] of [[porEtapa, e], [porAgente, ag]]) {
      const x = mapa[chave] || (mapa[chave] = { usd: 0, contexto: 0, chamadas: 0 });
      x.usd += c; x.contexto += ctx; x.chamadas += Number(r.chamadas) || 0;
    }
    usd += c; contexto += ctx;
    if (PRECOS[fam]) contextoClaude += ctx; else externo += ctx;
  }
  return { usd, contexto, contextoClaude, contextoExterno: externo, porEtapa, porAgente };
}

// União de intervalos, para não contar duas vezes fases aninhadas (pipeline > graduacao > review).
export function uniao(intervalos) {
  const s = intervalos.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0; let ini = null; let fim = null;
  for (const [a, b] of s) {
    if (fim === null || a > fim) { if (fim !== null) total += fim - ini; ini = a; fim = b; } else if (b > fim) fim = b;
  }
  if (fim !== null) total += fim - ini;
  return total / 1000;
}

// Pergunta ao dev: dúvidas e escalações. Portões e pedidos de permissão contam à parte.
const PERGUNTA = /^(pergunta|escalacao)/;
const PORTAO = /^portao-/;
const PERMISSAO = /^permissao-remoto/;
export function temposDaWi(linhas, wi) {
  const rows = linhas.filter((r) => daWi(r.wi, wi));
  const iv = (f) => rows.filter(f).map((r) => [Date.parse(r.inicio), Date.parse(r.fim)]).filter(([a, b]) => a && b);
  const total = uniao(iv(() => true));
  const esperaSeg = uniao(iv((r) => r.tipo === 'espera'));
  const esteira = uniao(iv((r) => r.tipo === 'esteira'));
  const perguntas = rows.filter((r) => r.tipo === 'espera' && PERGUNTA.test(r.fase));
  const reformuladas = perguntas.filter((r) => /reformulad/i.test(r.nota || '')).length;
  const espera = (re) => rows.filter((r) => r.tipo === 'espera' && re.test(r.fase)).length;
  // Mockup: rodadas no portão até o primeiro "aprovado" (as seguintes são de fatias adicionais ou revalidação).
  const portoes = rows.filter((r) => r.fase === 'portao-mockup' && !/cancelad|interromp/i.test(`${r.status} ${r.nota}`))
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  const iAprov = portoes.findIndex((r) => /aprovad/i.test(r.nota || ''));
  const rodadasMockup = iAprov === -1 ? portoes.length : iAprov + 1;
  const inicios = rows.map((r) => Date.parse(r.inicio)).filter(Boolean);
  const fins = rows.map((r) => Date.parse(r.fim)).filter(Boolean);
  return {
    totalSeg: total,
    esperaSeg,
    esteiraSeg: esteira,
    harnessSeg: Math.max(0, total - esperaSeg - esteira),
    calendarioSeg: inicios.length ? (Math.max(...fins) - Math.min(...inicios)) / 1000 : 0,
    perguntas: perguntas.length,
    perguntasPorTipo: perguntas.reduce((m, r) => { const k = r.fase.replace(/-[A-Z]?\d+$/i, ''); m[k] = (m[k] || 0) + 1; return m; }, {}),
    reformuladas,
    portoes: espera(PORTAO),
    permissoes: espera(PERMISSAO),
    mockup: portoes.length ? { rodadasPortao: rodadasMockup, aprovado: iAprov !== -1, aprovadoDePrimeira: iAprov === 0 } : null,
  };
}

const CORES = { '🔴': 'vermelho', '🟡': 'amarelo', '🔵': 'azul', '🧹': 'limpeza' };
// Origem de um relatório pelo nome do arquivo.
export function origem(nome) {
  if (/^pre-review/.test(nome)) return 'pré-review';
  if (/^visual-/.test(nome)) return 'visual';
  if (/^review-final/.test(nome)) return 'revisão final';
  if (/^review-E/.test(nome)) return 'escalação';
  if (/^review-[CM]/.test(nome)) return 'recorte (master ou esteira)';
  if (/^review-R1/.test(nome)) return 'review rodada 1';
  if (/^review-/.test(nome)) return 'review rodada 2+';
  return 'outro';
}

// Achados de um relatório: só nas seções de achados novos, não no status dos anteriores.
export function achadosDoRelatorio(texto, nome) {
  const out = [];
  let secaoAchados = /^pre-review/.test(nome) ? false : true;
  let cor = null;
  for (const linha of String(texto).split(/\r?\n/)) {
    const h2 = linha.match(/^##\s+(.*)/);
    if (h2) {
      const t = h2[1].toLowerCase();
      secaoAchados = /^pre-review/.test(nome) ? /deixados|corrigidos/.test(t) : /^achados/.test(t);
      cor = null; continue;
    }
    const h3 = linha.match(/^###\s+(🔴|🟡|🔵|🧹)/u);
    if (h3) { cor = CORES[h3[1]]; continue; }
    if (!secaoAchados) continue;
    const m = linha.match(/^-\s+(?:\*\*)?([A-Z]{1,3}\d*(?:-[A-Z])?-?\d{2,})(?:\*\*)?\s*(?:\[([^\]]+)\])?/u);
    if (!m) continue;
    const corFinal = cor || CORES[(linha.match(/(🔴|🟡|🔵|🧹)\s*$/u) || [])[1]];
    if (!corFinal) continue;
    const eixo = (m[2] || (/^visual-/.test(nome) ? 'Visual' : '')).split(/[,/—–-]/)[0].trim() || 'sem eixo';
    out.push({ id: m[1], cor: corFinal, eixo, origem: origem(nome) });
  }
  return out;
}

function arquivosDaWi(dir) {
  const out = [];
  const visitar = (d) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isDirectory() && /^adicional-/.test(e.name)) visitar(path.join(d, e.name));
      else if (e.isFile() && e.name.endsWith('.md')) out.push(path.join(d, e.name));
    }
  };
  visitar(dir);
  return out;
}

export function revisaoDaPasta(dir) {
  const arqs = arquivosDaWi(dir);
  const nomes = arqs.map((f) => path.basename(f));
  const conta = (re) => nomes.filter((n) => re.test(n)).length;
  const rodadas = Math.max(0, ...nomes.map((n) => Number((n.match(/^review-R(\d+)/) || [])[1] || 0)));
  const vistos = new Set(); const achados = [];
  for (const f of arqs) {
    const nome = path.basename(f);
    if (!/^(review-|visual-R|visual-[A-Z]\d|pre-review)/.test(nome)) continue;
    let texto = ''; try { texto = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const a of achadosDoRelatorio(texto, nome)) {
      const chave = `${path.dirname(f)}|${a.id}`;
      if (vistos.has(chave)) continue; vistos.add(chave); achados.push(a);
    }
  }
  const porCor = {}; const porOrigem = {}; const porEixo = {};
  for (const a of achados) {
    porCor[a.cor] = (porCor[a.cor] || 0) + 1;
    (porOrigem[a.origem] ||= {})[a.cor] = (porOrigem[a.origem][a.cor] || 0) + 1;
    porEixo[a.eixo] = (porEixo[a.eixo] || 0) + 1;
  }
  return {
    rodadas: {
      review: rodadas,
      revisaoFinal: conta(/^review-final-\d/),
      preReview: conta(/^pre-review-\d/),
      fixes: conta(/^fix-(R|V|E|A|G)[^.]*\.md$/),
      correcoesCompilacao: conta(/^fix-B\d[^.]*\.md$/),
      correcoesMaster: conta(/^fix-M\d[^.]*\.md$/),
      escalacoes: conta(/^escalacao-E\d/),
      compilacoes: conta(/^build-B\d+\.md$/),
      correcoesEsteira: conta(/^fix-C\d[^.]*\.md$/),
      execucoesEsteira: conta(/^esteira-C\d+\.md$/),
    },
    achados: { total: achados.length, porCor, porOrigem, porEixo },
  };
}

export function escapesDaWi(linhas, wi) {
  return linhas.filter((r) => daWi(r.wi, wi)).map((r) => ({ quando: r.quando, descricao: r.descricao, achadoEm: r.achado_em, cor: r.cor }));
}

export function calcular(wi, { cwd = process.cwd() } = {}) {
  const dir = path.join(cwd, 'tmp', 'pipeline', `wi-${wi}`);
  const rev = revisaoDaPasta(dir);
  const tempos = temposDaWi(lerCsv(CSV_TEMPOS()), wi);
  const escapes = escapesDaWi(lerCsv(CSV_ESCAPES()), wi);
  let titulo = '';
  try { titulo = (fs.readFileSync(path.join(dir, 'wi-resumo.md'), 'utf8').match(/^\*\*Título:\*\*\s*(.*)/m) || [])[1] || ''; } catch { /* sem resumo */ }
  return {
    wi, titulo, geradoEm: new Date().toISOString(),
    tokens: tokensDaWi(lerCsv(CSV_TOKENS()), wi),
    revisao: rev.rodadas,
    achados: rev.achados,
    escapes: { total: escapes.length, pegosNaEsteira: rev.rodadas.correcoesEsteira, itens: escapes },
    perguntas: { total: tempos.perguntas, reformuladas: tempos.reformuladas, porTipo: tempos.perguntasPorTipo, portoes: tempos.portoes, permissoes: tempos.permissoes },
    mockup: tempos.mockup,
    tempo: { totalSeg: tempos.totalSeg, harnessSeg: tempos.harnessSeg, esperaSeg: tempos.esperaSeg, esteiraSeg: tempos.esteiraSeg, calendarioSeg: tempos.calendarioSeg },
  };
}

export const horas = (s) => { const m = Math.round((s || 0) / 60); return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
const usd = (n) => `$${(n || 0).toFixed(2)}`;
const mil = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));

export function markdown(m) {
  const cor = (c) => m.achados.porCor[c] || 0;
  const linhasEtapa = Object.entries(m.tokens.porEtapa).sort((a, b) => b[1].usd - a[1].usd)
    .map(([k, v]) => `| ${k} | ${usd(v.usd)} | ${mil(v.contexto)} |`);
  const linhasAgente = Object.entries(m.tokens.porAgente).sort((a, b) => b[1].usd - a[1].usd)
    .map(([k, v]) => `| ${k} | ${usd(v.usd)} | ${mil(v.contexto)} | ${v.chamadas} |`);
  const origens = Object.entries(m.achados.porOrigem)
    .map(([o, c]) => `| ${o} | ${c.vermelho || 0} | ${c.amarelo || 0} | ${c.azul || 0} | ${c.limpeza || 0} |`);
  return [
    `# Métricas da WI ${m.wi}${m.titulo ? ` — ${m.titulo}` : ''}`,
    '',
    `Gerado em ${m.geradoEm}. Custo em preço de tabela da API (peso para comparar WIs, não a conta).`,
    '',
    '## Resumo',
    `- **Custo Claude:** ${usd(m.tokens.usd)} · contexto Claude ${mil(m.tokens.contextoClaude)} · Grok e Gemini ${mil(m.tokens.contextoExterno)}`,
    `- **Revisão até o verde:** ${m.revisao.review} rodada(s) de review, ${m.revisao.revisaoFinal} passagem(ns) da final, ${m.revisao.fixes} fix(es) de review, ${m.revisao.escalacoes} escalação(ões); fora do review: ${m.revisao.correcoesCompilacao} de compilação, ${m.revisao.correcoesMaster} da master, ${m.revisao.correcoesEsteira} da esteira`,
    `- **Achados:** ${m.achados.total} (🔴 ${cor('vermelho')} · 🟡 ${cor('amarelo')} · 🔵 ${cor('azul')} · 🧹 ${cor('limpeza')})`,
    `- **Defeitos que escaparam:** ${m.escapes.total} depois do merge; ${m.escapes.pegosNaEsteira} correção(ões) pegas só na esteira do PR`,
    `- **Perguntas a você:** ${m.perguntas.total} (dúvidas e escalações), ${m.perguntas.reformuladas} reformulada(s); mais ${m.perguntas.portoes} portão(ões) de mockup e plano e ${m.perguntas.permissoes} pedido(s) de permissão`,
    `- **Mockup:** ${m.mockup ? (m.mockup.aprovadoDePrimeira ? 'aprovado de primeira' : `${m.mockup.rodadasPortao} rodada(s) no portão${m.mockup.aprovado ? ' até aprovar' : ', sem aprovação registrada'}`) : 'sem mockup'}`,
    `- **Tempo:** ${horas(m.tempo.totalSeg)} no total, ${horas(m.tempo.harnessSeg)} do harness, ${horas(m.tempo.esperaSeg)} esperando você, ${horas(m.tempo.esteiraSeg)} de esteira`,
    '',
    '## Custo por etapa', '| Etapa | Custo | Contexto |', '|---|---|---|', ...linhasEtapa,
    '',
    '## Custo por agente e modelo', '| Agente · modelo | Custo | Contexto | Chamadas |', '|---|---|---|---|', ...linhasAgente,
    '',
    '## Achados por origem', '| Origem | 🔴 | 🟡 | 🔵 | 🧹 |', '|---|---|---|---|---|', ...origens,
    '',
    `Achados por eixo: ${Object.entries(m.achados.porEixo).map(([k, v]) => `${k} ${v}`).join(' · ') || 'nenhum'}`,
    ...(m.escapes.itens.length ? ['', '## Defeitos que escaparam', ...m.escapes.itens.map((e) => `- ${e.quando?.slice(0, 10)} ${e.cor || ''} ${e.descricao} (achado em ${e.achadoEm || '?'})`)] : []),
    '',
  ].join('\n');
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function painelHtml(lista) {
  const ws = [...lista].sort((a, b) => Number(a.wi) - Number(b.wi));
  const max = (f) => Math.max(1e-9, ...ws.map(f));
  const etapas = ['mockup', 'planejamento', 'implementação', 'revisão e correção', 'PR e esteira', 'thread principal'];
  const coresEtapa = ['#7c6fd6', '#3b82c4', '#2f9e8f', '#d08a2e', '#c4566b', '#8a8f98'];
  const barraEmpilhada = (m) => {
    const tot = max((x) => x.tokens.usd);
    return etapas.map((e, i) => {
      const v = m.tokens.porEtapa[e]?.usd || 0;
      return v ? `<span class="seg" style="width:${(v / tot) * 100}%;background:${coresEtapa[i]}" title="${esc(e)}: ${usd(v)}"></span>` : '';
    }).join('');
  };
  const barra = (v, mx, cor) => `<span class="bar"><span style="width:${(v / mx) * 100}%;background:${cor}"></span></span>`;
  const cor = (m, c) => m.achados.porCor[c] || 0;
  const linhas = ws.map((m) => {
    const t = m.tempo;
    return `<tr>
<td><b>${esc(m.wi)}</b><div class="sub">${esc(m.titulo)}</div></td>
<td class="n">${m.tokens.contexto ? `${usd(m.tokens.usd)}<div class="stack">${barraEmpilhada(m)}</div>` : '<span class="sub">sem registro de tokens</span>'}</td>
<td class="n">${m.revisao.review} · ${m.revisao.revisaoFinal} · ${m.revisao.fixes}<div class="sub">${m.revisao.escalacoes} esc · ${m.revisao.correcoesEsteira} esteira</div></td>
<td class="n"><span class="c r">${cor(m, 'vermelho')}</span> <span class="c y">${cor(m, 'amarelo')}</span> <span class="c b">${cor(m, 'azul')}</span> <span class="c l">${cor(m, 'limpeza')}</span></td>
<td class="n">${m.escapes.total}<div class="sub">${m.escapes.pegosNaEsteira} na esteira</div></td>
<td class="n">${m.perguntas.total}<div class="sub">${m.perguntas.reformuladas} reformulada(s)</div></td>
<td class="n">${m.mockup ? (m.mockup.aprovadoDePrimeira ? '✓ de primeira' : `${m.mockup.rodadasPortao} rodadas`) : '—'}</td>
<td class="n">${horas(t.totalSeg)}${barra(t.harnessSeg, max((x) => x.tempo.totalSeg), '#2f9e8f')}<div class="sub">${horas(t.harnessSeg)} harness · ${horas(t.esperaSeg)} você · ${horas(t.esteiraSeg)} esteira</div></td>
</tr>`;
  }).join('\n');
  const legenda = etapas.map((e, i) => `<span class="lg"><i style="background:${coresEtapa[i]}"></i>${esc(e)}</span>`).join('');
  const soma = (f) => ws.reduce((s, m) => s + f(m), 0);
  const comTokens = ws.filter((m) => m.tokens.contexto > 0);
  const porAgente = {};
  for (const m of ws) for (const [k, v] of Object.entries(m.tokens.porAgente)) porAgente[k] = (porAgente[k] || 0) + v.usd;
  const agentes = Object.entries(porAgente).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const maxAg = Math.max(1e-9, ...agentes.map((a) => a[1]));
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Métricas do harness por WI</title>
<style>
:root{color-scheme:light dark;--fg:#1d2330;--mut:#667085;--bd:#e3e6ec;--bg:#fff;--card:#f7f8fa}
@media (prefers-color-scheme:dark){:root{--fg:#e6e8ee;--mut:#9aa3b2;--bd:#2c3240;--bg:#14171d;--card:#1b1f27}}
body{font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:var(--fg);background:var(--bg);margin:24px}
h1{font-size:20px;margin:0 0 4px} p.mut{color:var(--mut);margin:0 0 16px}
.kpis{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px}.kpi{background:var(--card);border:1px solid var(--bd);border-radius:8px;padding:10px 14px}
.kpi b{display:block;font-size:18px}.kpi span{color:var(--mut);font-size:12px}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--bd);padding:8px;vertical-align:top;text-align:left}
th{font-size:12px;color:var(--mut);font-weight:600}td.n{white-space:nowrap}.sub{color:var(--mut);font-size:12px;white-space:normal}td:first-child{min-width:170px}td:last-child{min-width:150px}
.stack{display:flex;height:8px;width:160px;margin-top:4px;border-radius:2px;overflow:hidden;background:var(--card)}.seg{display:block;height:100%}
.bar{display:block;width:120px;height:6px;background:var(--card);border-radius:3px;margin-top:4px}.bar span{display:block;height:100%;border-radius:3px}
.c{display:inline-block;min-width:22px;text-align:center;border-radius:4px;padding:0 4px;font-size:12px}
.c.r{background:#f6d5d9;color:#8a1c2b}.c.y{background:#f8ebc8;color:#7a5600}.c.b{background:#d6e6f7;color:#1d4f86}.c.l{background:#dcefe6;color:#1d6646}
.lg{margin-right:12px;font-size:12px;color:var(--mut)}.lg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
h2{font-size:15px;margin:24px 0 8px}.ag{display:grid;grid-template-columns:280px 1fr 70px;gap:6px;align-items:center;font-size:13px}
.ag .bar{width:100%}
</style></head><body>
<h1>Métricas do harness por WI</h1>
<p class="mut">Gerado em ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))}. Custo em preço de tabela da API (peso para comparar WIs, não a conta). Compare WIs de tamanho parecido.</p>
<div class="kpis">
<div class="kpi"><b>${ws.length}</b><span>WIs</span></div>
<div class="kpi"><b>${usd(comTokens.reduce((s, m) => s + m.tokens.usd, 0) / Math.max(1, comTokens.length))}</b><span>custo Claude médio por WI (${comTokens.length} com tokens)</span></div>
<div class="kpi"><b>${(soma((m) => m.revisao.review) / Math.max(1, ws.length)).toFixed(1)}</b><span>rodadas de review por WI</span></div>
<div class="kpi"><b>${soma((m) => m.escapes.total)}</b><span>defeitos que escaparam</span></div>
<div class="kpi"><b>${ws.filter((m) => m.mockup?.aprovadoDePrimeira).length}/${ws.filter((m) => m.mockup).length}</b><span>mockups aprovados de primeira</span></div>
</div>
<div>${legenda}</div>
<table><thead><tr><th>WI</th><th>Custo Claude por etapa</th><th>Review · final · fixes</th><th>Achados 🔴 🟡 🔵 🧹</th><th>Escaparam</th><th>Perguntas</th><th>Mockup</th><th>Tempo</th></tr></thead>
<tbody>
${linhas}
</tbody></table>
<h2>Custo somado por agente e modelo</h2>
${agentes.map(([k, v]) => `<div class="ag"><span>${esc(k)}</span>${barra(v, maxAg, '#3b82c4')}<span class="n">${usd(v)}</span></div>`).join('\n')}
</body></html>
`;
}

function arg(nome, argv = process.argv) { const i = argv.indexOf(nome); return i !== -1 ? argv[i + 1] : undefined; }

function gravar(m, cwd) {
  fs.mkdirSync(DIR_METRICAS(), { recursive: true });
  fs.writeFileSync(path.join(DIR_METRICAS(), `wi-${m.wi}.json`), JSON.stringify(m, null, 2));
  const dir = path.join(cwd, 'tmp', 'pipeline', `wi-${m.wi}`);
  if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'metricas.md'), markdown(m));
}

function main(argv) {
  const cmd = argv[2];
  const cwd = arg('--cwd', argv) || process.cwd();
  if (cmd === 'resumo') {
    const wi = String(arg('--wi', argv) || '').replace(/^wi-/, '');
    if (!wi) { console.error('uso: metricas.mjs resumo --wi <id> [--cwd <raiz>]'); process.exit(1); }
    const m = calcular(wi, { cwd });
    gravar(m, cwd);
    console.log(markdown(m));
    console.log(`Gravado em ${path.join(DIR_METRICAS(), `wi-${wi}.json`)}`);
  } else if (cmd === 'painel') {
    const pasta = path.join(cwd, 'tmp', 'pipeline');
    let wis = []; try { wis = fs.readdirSync(pasta).filter((n) => /^wi-\d+$/.test(n)).map((n) => n.slice(3)); } catch { /* sem pasta */ }
    const porWi = new Map();
    try {
      for (const f of fs.readdirSync(DIR_METRICAS())) {
        if (!/^wi-.*\.json$/.test(f)) continue;
        try { const m = JSON.parse(fs.readFileSync(path.join(DIR_METRICAS(), f), 'utf8')); porWi.set(String(m.wi), m); } catch { /* ignora */ }
      }
    } catch { /* sem gravadas */ }
    for (const wi of wis) { const m = calcular(wi, { cwd }); gravar(m, cwd); porWi.set(wi, m); }
    const out = arg('--out', argv) || path.join(DIR_METRICAS(), 'painel.html');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, painelHtml([...porWi.values()]));
    console.log(`Painel com ${porWi.size} WI(s): ${out}`);
  } else if (cmd === 'escape') {
    const wi = String(arg('--wi', argv) || '').replace(/^wi-/, '');
    const descricao = arg('--descricao', argv);
    if (!wi || !descricao) { console.error('uso: metricas.mjs escape --wi <id> --descricao "<texto>" [--achado-em <ref>] [--cor 🔴|🟡]'); process.exit(1); }
    const limpa = (s) => String(s ?? '').replace(/;/g, ',').replace(/[\r\n]+/g, ' ').trim();
    fs.mkdirSync(base(), { recursive: true });
    if (!fs.existsSync(CSV_ESCAPES())) fs.writeFileSync(CSV_ESCAPES(), '\uFEFFwi;quando;descricao;achado_em;cor\r\n');
    fs.appendFileSync(CSV_ESCAPES(), [wi, new Date().toISOString(), descricao, arg('--achado-em', argv) || '', arg('--cor', argv) || ''].map(limpa).join(';') + '\r\n');
    console.log(`Defeito registrado na WI ${wi}: ${CSV_ESCAPES()}`);
  } else {
    console.error('uso: metricas.mjs resumo --wi <id> | painel [--out <html>] | escape --wi <id> --descricao "<texto>"');
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main(process.argv);
