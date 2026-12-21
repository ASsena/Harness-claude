import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { alcanca, linhasDeErro, decidirVolta, lerVeredito, comentarioNaDescricao } from './graduacao.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'graduacao.mjs');

function repo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'grad-teste-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const grava = (f, c) => { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); };
  git('init', '-q', '-b', 'master'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
  grava('.gitignore', 'tmp/\n'); grava('.claude/settings.json', '{}\n'); grava('platform/backend/a.cs', '1\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'feature/wi-1');
  const roda = (...a) => spawnSync(process.execPath, [SCRIPT, ...a], { cwd, encoding: 'utf8' });
  return { cwd, git, grava, base, roda, wd: 'tmp/pipeline/wi-1' };
}

test('alcanca: prefixos, exclusão e comando sem "quando"', () => {
  const q = ['platform/frontend/', '!platform/frontend/_imports/'];
  assert.equal(alcanca(q, ['platform/frontend/x.ts']), true);
  assert.equal(alcanca(q, ['platform/frontend/_imports/x.html']), false);
  assert.equal(alcanca(undefined, []), true);
});

test('linhasDeErro junta repetidas e ignora "0 errors"', () => {
  const r = linhasDeErro('a.cs(1): error CS1\na.cs(1): error CS1\nBuild: 0 Errors\nok');
  assert.deepEqual(r.linhas, ['a.cs(1): error CS1']);
});

test('decidirVolta: só "corrigiu" abre outra volta; violação de trava sai 3', () => {
  assert.equal(decidirVolta({ codigo: 0, veredito: 'corrigiu' }).segue, true);
  assert.equal(decidirVolta({ codigo: 0, veredito: 'limpo' }).segue, false);
  assert.equal(decidirVolta({ codigo: 3 }).saida, 3);
  assert.match(decidirVolta({ codigo: 6 }).estado, /^pulado/);
  assert.match(decidirVolta({ codigo: 0 }).estado, /sem veredito/);
  assert.equal(lerVeredito('# x\n**veredito:** corrigiu\n'), 'corrigiu');
});

test('compilar roda só o que o diff alcança e sai 1 com as linhas de erro', (t) => {
  const { grava, base, roda, wd } = repo(t);
  grava('platform/backend/a.cs', '2\n');
  grava(`${wd}/compilacao.json`, JSON.stringify({ comandos: [
    { cmd: 'node -e "console.log(\'a.cs error CS9\');process.exit(1)"', quando: ['platform/backend/'] },
    { cmd: 'node -e "process.exit(1)"', quando: ['platform/frontend/'] },
  ] }));
  const r = roda('compilar', '--workdir', wd, '--base', base, '--n', '1');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /a\.cs error CS9/);
  assert.match(r.stdout, /pulado/);
  assert.match(r.stdout, /B1: VERMELHO \(1 comando/);
});

test('conferir-pr: reprova compilação velha e aprova a nova; settings em commit reprova', (t) => {
  const { cwd, git, grava, base, roda, wd } = repo(t);
  grava('platform/backend/a.cs', '2\n'); git('commit', '-qam', 'impl');
  grava(`${wd}/build-B1.log`, 'x');
  const velho = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(cwd, wd, 'build-B1.log'), velho, velho);
  assert.equal(roda('conferir-pr', '--workdir', wd, '--sha-master', base).status, 1);
  const novo = new Date(Date.now() + 60000);
  fs.utimesSync(path.join(cwd, wd, 'build-B1.log'), novo, novo);
  const r = roda('conferir-pr', '--workdir', wd, '--sha-master', base);
  assert.equal(r.status, 0, r.stdout);
  grava('.claude/settings.json', '{"a":1}\n'); git('commit', '-qam', 'errado');
  assert.equal(roda('conferir-pr', '--workdir', wd, '--sha-master', base).status, 1);
});

test('pedido: comandos exatos, corpo do PR e não sobrescreve pedido anterior', (t) => {
  const { cwd, git, grava, roda, wd } = repo(t);
  grava('platform/backend/a.cs', '2\n'); git('commit', '-qam', 'impl');
  grava(`${wd}/pr-descricao.md`, 'WI 1');
  const args = ['pedido', '--workdir', wd, '--n', '1', '--wi', '1', '--por-que', 'falta a esteira', '--titulo', 'WI 1: Título com ção'];
  const r = roda(...args);
  assert.equal(r.status, 0, r.stderr);
  const txt = fs.readFileSync(path.join(cwd, wd, 'remoto-P1.md'), 'utf8');
  assert.match(txt, /git push -u origin feature\/wi-1/);
  assert.match(txt, /criar-pr\.mjs/);
  assert.match(txt, /- [0-9a-f]+ impl/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, wd, 'pr-body.json'), 'utf8')).title, 'WI 1: Título com ção');
  assert.equal(roda(...args).status, 1);
  assert.equal(roda('pedido', '--workdir', wd, '--n', '2', '--wi', '1', '--por-que', 'x', '--pr', '9').status, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(cwd, wd, 'remoto-P2.md'), 'utf8'), /criar-pr/);
});

test('comentarioNaDescricao: aponta comentário do processo e deixa passar o que a entrega faz', () => {
  assert.deepEqual(comentarioNaDescricao('WI 4079: Aba Anexos\n\n- Aba com Grade e Lista\n- Revisa o limite de upload no servidor'), []);
  const ruins = ['- Sugestões 🔵 abertas: R2-03', '- Pendente (RF1-06)', 'Revisão: 3 rodadas', '### Pendências', '🤖 Generated with X', '- Decidido na E1-04'];
  assert.equal(comentarioNaDescricao(ruins.join('\n')).length, ruins.length);
});
