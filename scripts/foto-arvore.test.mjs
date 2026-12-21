import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { guardarFoto, diffEntre } from './foto-arvore.mjs';

function repo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'foto-teste-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
  const grava = (f, c) => { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); };
  grava('.gitignore', 'tmp/\n'); grava('a.txt', 'a1\n'); grava('b.txt', 'b1\n'); grava('.claude/settings.json', '{}\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  return { cwd, git, grava, wd: path.join(cwd, 'tmp', 'wi-1') };
}

test('o diff traz só o que mudou depois da foto, com arquivo novo, e não toca no stage', (t) => {
  const { cwd, git, grava, wd } = repo(t);
  grava('a.txt', 'a2 da implementação\n'); grava('novo.txt', 'n1\n');
  git('add', 'a.txt');
  const antes = git('status', '--porcelain');
  guardarFoto(cwd, wd, 'r1');
  assert.equal(git('status', '--porcelain'), antes);
  grava('b.txt', 'b2 do fix\n'); grava('novo.txt', 'n2\n'); grava('.claude/settings.json', '{"x":1}\n');
  const { texto, nomes } = diffEntre(cwd, wd, { de: 'r1' });
  assert.deepEqual(nomes.sort(), ['b.txt', 'novo.txt']);
  assert.doesNotMatch(texto, /a2 da implementação/);
  assert.match(texto, /\+n2/);
});

test('compara foto com commit e recorta por arquivo', (t) => {
  const { cwd, git, grava, wd } = repo(t);
  guardarFoto(cwd, wd, 'r1');
  grava('a.txt', 'a2\n'); grava('b.txt', 'b2\n'); git('commit', '-qam', 'impl');
  assert.deepEqual(diffEntre(cwd, wd, { de: 'r1', ate: 'HEAD', arquivos: ['a.txt'] }).nomes, ['a.txt']);
});

test('foto que não existe dá erro que manda usar o diff inteiro', (t) => {
  const { cwd, wd } = repo(t);
  assert.throws(() => diffEntre(cwd, wd, { de: 'r9' }), /diff inteiro/);
});
