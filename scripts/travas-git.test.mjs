import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';

import { conferir, instalar, pastaHooks } from './travas-git.mjs';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-travas-'));
  const git = (args, env = {}) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
  git(['init', '-q', '-b', 'master']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  return { dir, git, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('travas-git', () => {
  it('bloqueia commit na master (inclusive o primeiro) e libera na branch da WI', () => {
    const r = repo();
    try {
      instalar(r.dir);
      fs.writeFileSync(path.join(r.dir, 'a'), 'x');
      r.git(['add', 'a']);
      assert.notEqual(r.git(['commit', '-qm', 'x']).status, 0);
      r.git(['checkout', '-qb', 'wi-1']);
      assert.equal(r.git(['commit', '-qm', 'x']).status, 0);
    } finally { r.cleanup(); }
  });

  it('bloqueia push para a master e qualquer push com HARNESS_AGY', () => {
    const r = repo();
    const remoto = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-remoto-'));
    try {
      execFileSync('git', ['init', '-q', '--bare', remoto]);
      instalar(r.dir);
      r.git(['checkout', '-qb', 'wi-1']);
      fs.writeFileSync(path.join(r.dir, 'a'), 'x');
      r.git(['add', 'a']);
      r.git(['commit', '-qm', 'x']);
      r.git(['remote', 'add', 'origin', remoto]);
      assert.equal(r.git(['push', '-q', 'origin', 'wi-1']).status, 0);
      assert.notEqual(r.git(['push', '-q', 'origin', 'wi-1:master']).status, 0);
      assert.notEqual(r.git(['push', '-q', 'origin', 'wi-1'], { HARNESS_AGY: '1' }).status, 0);
    } finally { r.cleanup(); fs.rmSync(remoto, { recursive: true, force: true }); }
  });

  it('preserva hook existente e o chama depois da trava', () => {
    const r = repo();
    try {
      const dir = pastaHooks(r.dir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'pre-commit'), '#!/bin/sh\necho original > "$(git rev-parse --show-toplevel)/rodou"\nexit 0\n', { mode: 0o755 });
      assert.equal(conferir(r.dir).ok, false);
      instalar(r.dir);
      assert.equal(conferir(r.dir).ok, true);
      assert.ok(fs.existsSync(path.join(dir, 'pre-commit.harness-original')));
      r.git(['checkout', '-qb', 'wi-1']);
      fs.writeFileSync(path.join(r.dir, 'a'), 'x');
      r.git(['add', 'a']);
      assert.equal(r.git(['commit', '-qm', 'x']).status, 0);
      assert.ok(fs.existsSync(path.join(r.dir, 'rodou')));
    } finally { r.cleanup(); }
  });

  it('worktree enxerga as travas do repositório principal', () => {
    const r = repo();
    const wt = path.join(os.tmpdir(), `harness-wt-${Date.now()}`);
    try {
      r.git(['checkout', '-qb', 'wi-1']);
      fs.writeFileSync(path.join(r.dir, 'a'), 'x');
      r.git(['add', 'a']);
      r.git(['commit', '-qm', 'x']);
      instalar(r.dir);
      r.git(['worktree', 'add', '-q', wt, '-b', 'wi-2']);
      assert.equal(conferir(wt).ok, true);
    } finally { r.cleanup(); fs.rmSync(wt, { recursive: true, force: true }); }
  });
});
