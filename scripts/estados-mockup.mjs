#!/usr/bin/env node
// Estados do mockup: uma lista só (estados.json), um seletor só, uma conferência.
//
//   node estados-mockup.mjs aplicar  --pasta <mockup>/original   põe o seletor em todas as telas
//   node estados-mockup.mjs conferir --pasta <mockup>/original   0 completo · 1 falta algo · 2 uso
//   node estados-mockup.mjs matriz   --pasta <mockup>/original   tabela em Markdown, com link por estado
//
// O desenho e a posição do seletor vivem aqui. O agente do mockup não escreve navegação:
// ele preenche o estados.json e roda `aplicar` por último (de novo depois de cada edição).

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PADRAO = {
  padrao: 'Padrão', vazio: 'Vazio', carregando: 'Carregando', erro: 'Erro',
  'sem-permissao': 'Sem permissão', sucesso: 'Sucesso',
};
const INICIO = '<!--harness-estados:inicio-->';
const FIM = '<!--harness-estados:fim-->';
const BLOCO = new RegExp(`${INICIO}[\\s\\S]*?${FIM}`, 'g');
// Seletores feitos à mão em mockups antigos: não podem conviver com o do harness.
const MANUAL = /id="(?:seletor-estados|anx-nav|mk-ctl|wi-nav|wi\d+-nav)"|mockup-nav\.js|href="[^"]*-(?: |%20)Decis|mostrar anotações/i;

const rotulo = (e) => e.nome || PADRAO[e.tipo] || e.tipo;
const estadosDe = (lista) => (lista.telas || []).flatMap((t) => (t.estados || []).map((e) => ({ ...e, tela: t.nome })));
const semBloco = (html) => html.replace(BLOCO, '');

// ---------- conferência ----------

/** Problemas da lista em si, sem olhar os arquivos. */
export function conferirLista(lista) {
  const p = [];
  if (!lista?.wi) p.push('estados.json: falta "wi"');
  if (!Array.isArray(lista?.telas) || !lista.telas.length) return [...p, 'estados.json: "telas" está vazio'];
  for (const t of lista.telas) {
    if (!t.nome) p.push('estados.json: tela sem "nome"');
    for (const tipo of Object.keys(PADRAO)) {
      if (!(t.estados || []).some((e) => e.tipo === tipo)) p.push(`${t.nome}: falta o estado "${PADRAO[tipo]}" (arquivo, ou "nao_se_aplica" com o motivo)`);
    }
    for (const e of t.estados || []) {
      if (!(e.tipo in PADRAO) && e.tipo !== 'especifico') p.push(`${t.nome}: tipo desconhecido "${e.tipo}"`);
      if (e.tipo === 'especifico' && !e.nome) p.push(`${t.nome}: estado específico sem "nome"`);
      if (!e.arquivo === !String(e.nao_se_aplica || '').trim()) p.push(`${t.nome} · ${rotulo(e)}: informe "arquivo" ou "nao_se_aplica" (motivo), um dos dois`);
      if (e.tipo === 'padrao' && !e.arquivo) p.push(`${t.nome}: o estado padrão sempre tem arquivo`);
    }
  }
  const arquivos = new Set(estadosDe(lista).map((e) => e.arquivo).filter(Boolean));
  if (!Array.isArray(lista.criterios)) p.push('estados.json: falta "criterios" (os critérios de aceite da WI)');
  for (const c of lista.criterios || []) {
    if (c.nao_visual) continue;
    if (!c.arquivos?.length) p.push(`critério ${c.id}: sem "arquivos" que o mostrem nem "nao_visual" com o motivo`);
    for (const a of c.arquivos || []) if (!arquivos.has(a)) p.push(`critério ${c.id}: "${a}" não está em nenhum estado`);
  }
  return p;
}

/** Problemas da pasta: arquivo que falta, tela fora da lista, seletor ausente ou diferente. */
export function conferirPasta(pasta, lista) {
  const p = [];
  const usados = new Map();
  const conteudos = new Map();
  for (const e of estadosDe(lista).filter((x) => x.arquivo)) {
    const onde = `${e.tela} · ${rotulo(e)}`;
    if (usados.has(e.arquivo)) { p.push(`${onde}: usa o mesmo arquivo de ${usados.get(e.arquivo)}`); continue; }
    usados.set(e.arquivo, onde);
    const arq = path.join(pasta, e.arquivo);
    if (path.basename(e.arquivo) !== e.arquivo || !fs.existsSync(arq)) { p.push(`${onde}: "${e.arquivo}" não abre (não existe na pasta)`); continue; }
    const html = fs.readFileSync(arq, 'utf8');
    if (MANUAL.test(semBloco(html))) p.push(`${onde}: tem um seletor de estados feito à mão; remova e rode "aplicar"`);
    const blocos = html.match(BLOCO) || [];
    if (blocos.length !== 1 || blocos[0] !== bloco(lista, e.arquivo)) p.push(`${onde}: seletor ausente ou desatualizado; rode "aplicar"`);
    // O comentário de cabeçalho muda de arquivo para arquivo sem mudar a tela.
    const corpo = semBloco(html).replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ');
    if (conteudos.has(corpo)) p.push(`${onde}: a tela é idêntica à de ${conteudos.get(corpo)}`);
    else conteudos.set(corpo, onde);
  }
  for (const f of fs.readdirSync(pasta)) {
    if (/ - Decis[aã]o\b.*\.html$/i.test(f.normalize('NFC')) && !usados.has(f)) p.push(`"${f}" está na pasta e fora do estados.json`);
  }
  return p;
}

// ---------- seletor ----------

// Roda na página. Tudo dentro de um shadow root: o CSS do app não o altera, e ele não altera a tela.
function seletor(D) {
  const host = document.getElementById('harness-estados');
  const raiz = host.attachShadow({ mode: 'open' });
  const el = (tag, props, ...filhos) => { const n = Object.assign(document.createElement(tag), props); n.append(...filhos); return n; };
  const css = `:host{all:initial}*{box-sizing:border-box;font:13px/1.4 system-ui,sans-serif;letter-spacing:0}
.barra{position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;border-radius:8px;overflow:hidden;background:#1f2430;box-shadow:0 4px 16px #0006}
.barra>*{border:0;background:none;color:#fff;padding:9px 12px;cursor:pointer;text-decoration:none}
.barra>*+*{border-left:1px solid #ffffff26}.barra>:hover{background:#ffffff1f}
.atual{font-weight:600;width:min(260px,45vw);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lista{position:fixed;right:16px;bottom:62px;z-index:2147483647;width:340px;max-width:calc(100vw - 32px);max-height:70vh;overflow:auto;padding:8px;border-radius:8px;background:#fff;color:#1f2430;box-shadow:0 4px 24px #0006}
.lista[hidden]{display:none}h2{margin:8px 8px 4px;font-size:12px;font-weight:600;color:#5b6472}
.lista a,.lista span{display:block;padding:6px 8px;border-radius:6px;color:inherit;text-decoration:none}
.lista a:hover{background:#eef1f6}.lista a[aria-current]{background:#1f2430;color:#fff}.lista span{color:#6b7280}
:focus-visible{outline:2px solid #6ea8fe;outline-offset:-2px}
.nota{position:fixed;z-index:2147483646;pointer-events:none;border:2px dashed #c026d3}
.nota b{position:absolute;left:-2px;top:-2px;padding:1px 6px;background:#c026d3;color:#fff;font-size:11px;white-space:nowrap}`;
  const itens = D.telas.flatMap((t) => t.estados.filter((e) => e.a).map((e) => ({ ...e, tela: t.nome })));
  const i = itens.findIndex((e) => e.a === D.atual);
  const url = (e) => encodeURIComponent(e.a);
  const lista = el('nav', { className: 'lista', hidden: true, ariaLabel: 'Telas e estados do mockup' });
  for (const t of D.telas) {
    lista.append(el('h2', { textContent: t.nome }));
    for (const e of t.estados) {
      if (!e.a) { lista.append(el('span', { textContent: `${e.r}: não se aplica (${e.m})` })); continue; }
      const link = el('a', { href: url(e), textContent: e.r });
      if (e.a === D.atual) link.setAttribute('aria-current', 'page');
      lista.append(link);
    }
  }
  const atual = el('button', { className: 'atual', textContent: `${itens[i].tela}: ${itens[i].r} (${i + 1} de ${itens.length})`, ariaExpanded: 'false' });
  const abrir = (v) => { lista.hidden = !v; atual.ariaExpanded = String(v); };
  atual.onclick = () => abrir(lista.hidden);
  const passo = (n, txt, nome) => el('a', { href: url(itens[(i + n + itens.length) % itens.length]), textContent: txt, ariaLabel: nome, title: nome });
  const notas = el('div', {});
  let ligadas = false;
  const desenhar = () => {
    notas.replaceChildren();
    if (!ligadas) return;
    for (const b of document.querySelectorAll('[data-componente],[data-novo]')) {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const novo = b.getAttribute('data-novo');
      const n = el('div', { className: 'nota' }, el('b', { textContent: novo ? `novo: ${novo}` : `reaproveitado: ${b.getAttribute('data-componente')}` }));
      n.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
      notas.append(n);
    }
  };
  const anotar = el('button', { textContent: 'Anotações', ariaPressed: 'false' });
  anotar.onclick = () => { ligadas = !ligadas; anotar.ariaPressed = String(ligadas); desenhar(); };
  addEventListener('scroll', desenhar, true);
  addEventListener('resize', desenhar);
  addEventListener('keydown', (ev) => { if (ev.key === 'Escape') abrir(false); });
  raiz.append(el('style', { textContent: css }), notas, lista,
    el('div', { className: 'barra' }, passo(-1, '‹', 'Estado anterior'), atual, passo(1, '›', 'Próximo estado'), anotar));
}

export function bloco(lista, atual) {
  const dados = {
    atual,
    telas: lista.telas.map((t) => ({ nome: t.nome, estados: t.estados.map((e) => (e.arquivo ? { r: rotulo(e), a: e.arquivo } : { r: rotulo(e), m: e.nao_se_aplica })) })),
  };
  return `${INICIO}<div id="harness-estados"><script>(${seletor})(${JSON.stringify(dados).replace(/</g, '\\u003c')})</script></div>${FIM}`;
}

/** HTML com exatamente um seletor, o do harness, no fim do body. */
export function comSeletor(html, lista, arquivo) {
  const limpo = semBloco(html);
  const i = limpo.toLowerCase().lastIndexOf('</body>');
  const b = bloco(lista, arquivo);
  return i < 0 ? limpo + b : limpo.slice(0, i) + b + limpo.slice(i);
}

// ---------- matriz ----------

export function matriz(lista, pasta) {
  const cel = (s) => String(s).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const link = (a) => `[abrir](<${path.join(pasta, a).replace(/\\/g, '/')}>)`;
  const crit = (a) => (lista.criterios || []).filter((c) => c.arquivos?.includes(a)).map((c) => c.id).join(', ') || '—';
  return [
    '| Tela | Estado | Critérios | Ver |', '|---|---|---|---|',
    ...estadosDe(lista).map((e) => `| ${cel(e.tela)} | ${cel(rotulo(e))} | ${e.arquivo ? cel(crit(e.arquivo)) : '—'} | ${e.arquivo ? link(e.arquivo) : `não se aplica: ${cel(e.nao_se_aplica)}`} |`),
    ...(lista.criterios || []).filter((c) => c.nao_visual).map((c) => `| — | ${cel(c.texto || c.id)} | ${cel(c.id)} | não aparece em tela: ${cel(c.nao_visual)} |`),
  ].join('\n');
}

// ---------- linha de comando ----------

export function main(argv) {
  const [acao, op, pasta] = argv;
  if (!['aplicar', 'conferir', 'matriz'].includes(acao) || op !== '--pasta' || !pasta) {
    console.error('uso: estados-mockup.mjs aplicar|conferir|matriz --pasta <mockup>/original'); return 2;
  }
  let lista;
  try { lista = JSON.parse(fs.readFileSync(path.join(pasta, 'estados.json'), 'utf8')); } catch (e) { console.error(`estados.json: ${e.message}`); return 1; }
  let problemas = conferirLista(lista);
  if (acao === 'aplicar' && !problemas.length) {
    for (const { arquivo } of estadosDe(lista)) {
      const arq = arquivo && path.join(pasta, arquivo);
      if (arq && fs.existsSync(arq)) fs.writeFileSync(arq, comSeletor(fs.readFileSync(arq, 'utf8'), lista, arquivo));
    }
  }
  if (!problemas.length) problemas = conferirPasta(pasta, lista);
  if (problemas.length) { console.error(problemas.map((x) => `FALTA ${x}`).join('\n')); return 1; }
  const n = estadosDe(lista).filter((e) => e.arquivo).length;
  console.log(acao === 'matriz' ? matriz(lista, pasta) : `estados do mockup: completo (${lista.telas.length} telas, ${n} estados)`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
