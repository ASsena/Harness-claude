#!/usr/bin/env node
// Resume a WI baixada em arquivo (az rest --output-file), para o JSON cru não entrar no contexto.
//
//   node resumir-wi.mjs --wi <wi.json> [--comentarios <comments.json>] --out <wi-resumo.md>
//
// O pedido vai inteiro (descrição, critérios, comentários); ficam de fora os metadados do board.

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const ENT = { nbsp: ' ', quot: '"', apos: "'", lt: '<', gt: '>' };
export function texto(html) {
  return String(html || '')
    .replace(/<img\b[^>]*?src="([^"]*)"[^>]*>/gi, ' [imagem: $1] ')
    .replace(/<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, u, t) => (t.trim() === u ? u : `${t} (${u})`))
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<br\s*\/?>|<\/(?:p|div|tr|h\d|ul|ol|table)>/gi, '\n')
    // Só tags de verdade: "<id>" ou "a < b" na descrição em Markdown é texto.
    .replace(/<\/?(?:p|div|span|br|b|i|u|s|strong|em|ul|ol|li|table|t[rdh]|thead|tbody|h\d|a|font|pre|code|blockquote|hr|img)\b[^>]*>/gi, '')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(nbsp|quot|apos|lt|gt);/g, (m, e) => ENT[e]).replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function resumir(wi, comentarios) {
  const f = wi.fields || {};
  const rel = wi.relations || [];
  const anexos = rel.filter((r) => r.rel === 'AttachedFile').map((r) => `- ${r.attributes?.name}: ${r.url}`);
  const ligados = rel.filter((r) => r.rel !== 'AttachedFile').map((r) => `- ${r.attributes?.name || r.rel}: ${r.url}`);
  const coment = [...(comentarios?.comments || [])].sort((a, b) => String(a.createdDate).localeCompare(String(b.createdDate)))
    .map((c) => `### ${String(c.createdDate).slice(0, 10)} · ${c.createdBy?.displayName || '?'}\n${texto(c.text)}`);
  const sec = (t, c) => `## ${t}\n${c || '(vazio)'}`;
  return [
    `# WI ${wi.id} — ${f['System.Title'] || ''}`,
    `Tipo: ${f['System.WorkItemType']} · Estado: ${f['System.State']} · Coluna: ${f['System.BoardColumn'] || '—'} · Responsável: ${f['System.AssignedTo']?.displayName || '—'}`,
    sec('Descrição', texto(f['System.Description'])),
    sec('Critérios de aceite', texto(f['Microsoft.VSTS.Common.AcceptanceCriteria'])),
    sec('Comentários', comentarios ? coment.join('\n\n') : '(não baixados)'),
    sec('Anexos', anexos.join('\n')), sec('Itens ligados', ligados.join('\n')),
  ].join('\n\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opt = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
  if (!opt('wi') || !opt('out')) { console.error('uso: resumir-wi.mjs --wi <json> [--comentarios <json>] --out <md>'); process.exit(2); }
  const ler = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  const md = resumir(ler(opt('wi')), opt('comentarios') && ler(opt('comentarios')));
  fs.writeFileSync(opt('out'), md);
  console.log(`${opt('out')}: ${md.split('\n').length} linhas, ${md.length} caracteres`);
}
