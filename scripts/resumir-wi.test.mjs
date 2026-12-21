import test from 'node:test';
import assert from 'node:assert/strict';
import { texto, resumir } from './resumir-wi.mjs';

test('limpa HTML e entidades sem perder conteúdo', () => {
  assert.equal(texto('<div>a &amp;&nbsp;b</div><ul><li>um</li><li>dois</li></ul>'), 'a & b\n\n- um\n- dois');
  assert.equal(texto('usa &quot;x&quot; em wi-<id> se a < b'), 'usa "x" em wi-<id> se a < b');
  assert.match(texto('<p>ver <img alt="" src="https://x/1.png"></p>'), /\[imagem: https:\/\/x\/1\.png\]/);
});

test('resumo traz critérios, comentários em ordem, anexos e ligados', () => {
  const md = resumir({ id: 7, fields: { 'System.Title': 'T', 'Microsoft.VSTS.Common.AcceptanceCriteria': '<p>CA</p>' },
    relations: [{ rel: 'AttachedFile', url: 'u1', attributes: { name: 'print.png' } }, { rel: 'System.LinkTypes.Related', url: 'u2', attributes: { name: 'Related' } }] },
  { comments: [{ createdDate: '2026-02-02', text: 'novo' }, { createdDate: '2026-01-01', text: 'velho' }] });
  assert.match(md, /# WI 7 — T/); assert.match(md, /CA/); assert.ok(md.indexOf('velho') < md.indexOf('novo'));
  assert.match(md, /print\.png: u1/); assert.match(md, /Related: u2/); assert.match(md, /## Descrição\n\(vazio\)/);
});
