import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { conferirLista, conferirPasta, comSeletor, matriz, main } from './estados-mockup.mjs';

const na = (tipo) => ({ tipo, nao_se_aplica: 'a WI não muda' });
const lista = () => ({
  wi: 1,
  criterios: [{ id: 'CA1', texto: 'lista', arquivos: ['Inbox - Decisão.html'] }, { id: 'CA2', texto: 'log', nao_visual: 'só backend' }],
  telas: [{ nome: 'Inbox', estados: [
    { tipo: 'padrao', arquivo: 'Inbox - Decisão.html' }, { tipo: 'vazio', arquivo: 'Inbox - Decisão - vazio.html' },
    na('carregando'), na('erro'), na('sem-permissao'), na('sucesso')] }],
});
function pasta(l = lista()) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'estados-'));
  fs.writeFileSync(path.join(d, 'estados.json'), JSON.stringify(l));
  fs.writeFileSync(path.join(d, 'Inbox - Decisão.html'), '<body><p>a</p></body>');
  fs.writeFileSync(path.join(d, 'Inbox - Decisão - vazio.html'), '<body><p>b</p></body>');
  return d;
}

test('lista completa passa; estado padrão do harness sem linha falha', () => {
  assert.deepEqual(conferirLista(lista()), []);
  const l = lista(); l.telas[0].estados.pop();
  assert.match(conferirLista(l).join(), /falta o estado "Sucesso"/);
});

test('"não se aplica" sem motivo e critério sem tela falham', () => {
  const l = lista(); l.telas[0].estados[2].nao_se_aplica = ' '; delete l.criterios[1].nao_visual;
  const p = conferirLista(l).join('\n');
  assert.match(p, /Carregando: informe/); assert.match(p, /critério CA2/);
});

test('aplicar deixa um seletor por tela e é idempotente', () => {
  const d = pasta();
  assert.equal(main(['conferir', '--pasta', d]), 1);
  assert.equal(main(['aplicar', '--pasta', d]), 0);
  const um = fs.readFileSync(path.join(d, 'Inbox - Decisão.html'), 'utf8');
  assert.equal(main(['aplicar', '--pasta', d]), 0);
  assert.equal(fs.readFileSync(path.join(d, 'Inbox - Decisão.html'), 'utf8'), um);
  assert.equal(um.split('id="harness-estados"').length, 2);
  assert.equal(main(['conferir', '--pasta', d]), 0);
});

test('acusa item que não abre, tela fora da lista, seletor feito à mão e estado repetido', () => {
  const d = pasta(); const l = lista();
  fs.rmSync(path.join(d, 'Inbox - Decisão - vazio.html'));
  fs.writeFileSync(path.join(d, 'Inbox - Decisão - filtro.html'), '<body></body>');
  fs.writeFileSync(path.join(d, 'Inbox - Decisão.html'), comSeletor('<body><div id="mk-ctl"></div></body>', l, 'Inbox - Decisão.html'));
  const p = conferirPasta(d, l).join('\n');
  assert.match(p, /vazio\.html" não abre/); assert.match(p, /filtro\.html" está na pasta e fora/); assert.match(p, /feito à mão/);
  assert.match(conferirPasta(pasta(), l).join(), /seletor ausente/);
  const d3 = pasta(); fs.writeFileSync(path.join(d3, 'Inbox - Decisão.html'), '<body><a href="Inbox%20-%20Decis%C3%A3o.html">x</a></body>');
  assert.match(conferirPasta(d3, l).join(), /feito à mão/);
  const d2 = pasta(); fs.copyFileSync(path.join(d2, 'Inbox - Decisão.html'), path.join(d2, 'Inbox - Decisão - vazio.html'));
  assert.match(conferirPasta(d2, l).join('\n'), /idêntica à de Inbox · Padrão/);
});

test('nome de tela não fecha o script; matriz traz link e motivo', () => {
  const l = lista(); l.telas[0].nome = '</script><b>';
  assert.equal(comSeletor('<body></body>', l, 'Inbox - Decisão.html').match(/<\/script>/g).length, 1);
  const m = matriz(lista(), 'tmp/x/original');
  assert.match(m, /\[abrir\]\(<tmp\/x\/original\/Inbox - Decisão - vazio\.html>\)/);
  assert.match(m, /não se aplica: a WI não muda/); assert.match(m, /não aparece em tela: só backend/);
});
