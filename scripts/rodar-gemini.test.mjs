import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildAgyArgs,
  buildBriefing,
  buildSessionSettings,
  checkPlatformLock,
  compararVersao,
  criarShimGit,
  envComShim,
  resolverGitReal,
  detectarNegacoes,
  extractTokenUsage,
  flagsAusentes,
  parseAgyOutput,
  postflightCheck,
  preflightCheck,
} from './rodar-gemini.mjs';
import { instalar as instalarTravasGit } from './travas-git.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RUNNER = path.join(__dirname, 'rodar-gemini.mjs');

function makeTempGitRepo(branch = 'feature/wi-999-teste') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-gemini-test-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' });
  git(['init', '-b', 'master']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'platform'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'platform', 'app.ts'), 'export const x = 1;\n');
  fs.writeFileSync(
    path.join(dir, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { deny: ['Edit(platform/**)', 'Write(platform/**)'] } }, null, 2)
  );
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  if (branch !== 'master') {
    git(['checkout', '-b', branch]);
  }
  return { dir, git, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function unlockPlatform(dir) {
  fs.writeFileSync(
    path.join(dir, '.claude', 'settings.json'),
    JSON.stringify({ permissions: { deny: [] } }, null, 2)
  );
}

describe('buildSessionSettings', () => {
  it('bloqueia git mutável, remoto e settings.json em todos os agentes', () => {
    for (const agente of ['execute-task', 'fix-task', 'mockup']) {
      const s = buildSessionSettings(agente);
      assert.ok(s.permissions.allow.includes('command(*)'));
      assert.ok(s.permissions.deny.includes('command(git push)'));
      assert.ok(s.permissions.deny.includes('command(git commit)'));
      assert.ok(s.permissions.deny.includes('write_file(.claude/settings.json)'));
      assert.ok(s.permissions.deny.includes('edit_file(.claude/settings.json)'));
    }
  });

  it('bloqueia escrita em platform/ e libs/ apenas no mockup', () => {
    const mockup = buildSessionSettings('mockup').permissions.deny;
    assert.ok(mockup.includes('write_file(platform/)'));
    assert.ok(mockup.includes('edit_file(platform/)'));
    assert.ok(mockup.includes('write_file(libs/)'));

    const exec = buildSessionSettings('execute-task').permissions.deny;
    assert.ok(!exec.includes('write_file(platform/)'));
    assert.ok(exec.includes('command(devops/scripts/run-gate.ps1)'));
  });
});

describe('preflightCheck e postflightCheck', () => {
  it('bloqueia execute-task e fix-task na branch master', () => {
    const repo = makeTempGitRepo('master');
    try {
      unlockPlatform(repo.dir);
      const r1 = preflightCheck('execute-task', repo.dir);
      assert.equal(r1.ok, false);
      assert.match(r1.errors.join('\n'), /master/);

      const r2 = preflightCheck('fix-task', repo.dir);
      assert.equal(r2.ok, false);
      assert.match(r2.errors.join('\n'), /master/);
    } finally {
      repo.cleanup();
    }
  });

  it('bloqueia execute-task quando trava de platform/** está ativa e libera quando destravada', () => {
    const repo = makeTempGitRepo('feature/wi-123-teste');
    try {
      assert.equal(checkPlatformLock(repo.dir), 'ativa');
      const blocked = preflightCheck('execute-task', repo.dir);
      assert.equal(blocked.ok, false);
      assert.match(blocked.errors.join('\n'), /Trava de platform\/\*\*/);

      unlockPlatform(repo.dir);
      assert.equal(checkPlatformLock(repo.dir), 'liberada');
      const allowed = preflightCheck('execute-task', repo.dir);
      assert.equal(allowed.ok, true);
    } finally {
      repo.cleanup();
    }
  });

  it('permite mockup com trava de platform/** ativa e detecta escrita indevida em platform/** no postflight', () => {
    const repo = makeTempGitRepo('feature/wi-123-mockup');
    try {
      const pre = preflightCheck('mockup', repo.dir);
      assert.equal(pre.ok, true);

      // Sem tocar em platform -> OK
      assert.equal(postflightCheck('mockup', repo.dir, pre.snapshot).ok, true);

      // Tocando em platform -> violação!
      fs.writeFileSync(path.join(repo.dir, 'platform', 'app.ts'), 'export const x = 2;\n');
      const post = postflightCheck('mockup', repo.dir, pre.snapshot);
      assert.equal(post.ok, false);
      assert.match(post.violations.join('\n'), /platform\/\*\*/);
    } finally {
      repo.cleanup();
    }
  });

  it('detecta alteração em .claude/settings.json ou commit indevido no postflight', () => {
    const repo = makeTempGitRepo('feature/wi-123-exec');
    try {
      unlockPlatform(repo.dir);
      const pre = preflightCheck('execute-task', repo.dir);
      assert.equal(pre.ok, true);

      fs.writeFileSync(path.join(repo.dir, 'platform', 'app.ts'), 'export const x = 99;\n');
      repo.git(['add', 'platform/app.ts']);
      repo.git(['commit', '-m', 'commit indevido']);

      const post = postflightCheck('execute-task', repo.dir, pre.snapshot);
      assert.equal(post.ok, false);
      assert.match(post.violations.join('\n'), /HEAD mudou/);
    } finally {
      repo.cleanup();
    }
  });
});

describe('parsing de saída e tokens do agy', () => {
  it('faz parse do JSON mesmo com ruído antes da linha JSON', () => {
    const raw = 'aviso qualquer\n{"conversation_id":"c1","status":"SUCCESS","response":"ok","num_turns":2,"usage":{"input_tokens":10000,"output_tokens":500,"cache_read_tokens":4000}}';
    const parsed = parseAgyOutput(raw);
    assert.equal(parsed.conversation_id, 'c1');
    const u = extractTokenUsage(parsed);
    assert.deepEqual(u, {
      chamadas: 2,
      input: 6000,
      cacheEscrita: 0,
      cacheLeitura: 4000,
      output: 500,
    });
  });
});

describe('buildBriefing, buildAgyArgs e CLI --dry-run', () => {
  it('monta briefing resolvendo PLUGIN_ROOT e SKILL_PATH', () => {
    const b = buildBriefing('mockup', 'WI 1234 modo montar', { workdir: 'tmp/pipeline/wi-1234' });
    assert.ok(!b.includes('{{PLUGIN_ROOT}}'));
    assert.ok(!b.includes('{{SKILL_PATH}}'));
    assert.match(b, /mockup-task[\\/]SKILL\.md/);
    assert.match(b, /publicar pela thread principal/);
    assert.match(b, /WI 1234 modo montar/);
  });

  it('gera argumentos com --model, --mode accept-edits, --settings e -p=', () => {
    const args = buildAgyArgs({
      modelo: 'gemini-4-neon-high',
      settingsFile: '/tmp/s.json',
      promptFile: '/tmp/p.md',
      pluginRoot: '/plugin',
      extraDirs: ['/tmp'],
      timeoutSec: 300,
    });
    assert.ok(args.includes('--model'));
    assert.ok(args.includes('gemini-4-neon-high'));
    assert.ok(args.includes('--mode'));
    assert.ok(args.includes('accept-edits'));
    assert.ok(args.includes('--print-timeout'));
    assert.ok(args.includes('300s'));
    assert.ok(args.some((a) => a.startsWith('-p=')));
  });

  it('executa CLI em --dry-run lendo prompt via --prompt-stdin', () => {
    const repo = makeTempGitRepo('feature/wi-555-dry');
    try {
      unlockPlatform(repo.dir);
      instalarTravasGit(repo.dir);
      const r = spawnSync(
        process.execPath,
        [RUNNER, '--agente', 'execute-task', '--cwd', repo.dir, '--workdir', 'tmp/pipeline/wi-555', '--prompt-stdin', '--dry-run'],
        { input: 'Implementar fatia A do plano .cursor/plans/wi_555.plan.md', encoding: 'utf8' }
      );
      assert.equal(r.status, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.agente, 'execute-task');
      assert.equal(out.modelo, 'gemini-4-neon-high');
      assert.equal(out.cwd, repo.dir);
    } finally {
      repo.cleanup();
    }
  });
});

import { buildSessionSettings as _bss, AGENT_SPECS as _specs } from './rodar-gemini.mjs';
import { test as _t } from 'node:test';
import _assert from 'node:assert/strict';
_t('graduation: libera commit/merge, mantém push, checkout e remoto negados', () => {
  const deny = _bss('graduation').permissions.deny;
  _assert.ok(!deny.includes('command(git commit)'));
  _assert.ok(!deny.includes('command(git merge)'));
  for (const r of ['command(git push)', 'command(git checkout)', 'command(git reset)', 'command(gh)', 'command(az)', 'write_file(.claude/settings.json)', 'write_file(platform/)']) {
    _assert.ok(deny.includes(r), r);
  }
  _assert.ok(_bss('execute-task').permissions.deny.includes('command(git commit)'));
  _assert.equal(_specs.graduation.allowsCommit, true);
});

describe('compatibilidade do agy e negações silenciosas', () => {
  it('soma thinking_tokens na saída', () => {
    const u = extractTokenUsage({ num_turns: 1, usage: { input_tokens: 100, cache_read_tokens: 0, output_tokens: 10, thinking_tokens: 40 } });
    assert.equal(u.output, 50);
  });

  it('retoma com --conversation (flag documentada), não --resume', () => {
    const args = buildAgyArgs({ modelo: 'm', settingsFile: 's.json', promptFile: 'p.md', resume: 'abc' });
    assert.ok(args.includes('--conversation'));
    assert.ok(!args.includes('--resume'));
    assert.equal(args[args.indexOf('--conversation') + 1], 'abc');
  });

  it('compara versões', () => {
    assert.equal(compararVersao('1.1.8', '1.1.8'), 0);
    assert.equal(compararVersao('1.2.0', '1.1.8'), 1);
    assert.equal(compararVersao('1.0.16', '1.1.8'), -1);
  });

  it('acha flags que o --help não lista', () => {
    const help = 'Flags:\n  -p, --print string   run\n  --model string\n  --output-format <text|json>\n  --conversation=<id>\n';
    const args = ['--model', 'x', '--settings', 's', '--output-format', 'json', '--conversation', 'c', '-p=oi'];
    assert.deepEqual(flagsAusentes(args, help), ['--settings']);
  });

  it('não confunde flag com prefixo de outra', () => {
    assert.deepEqual(flagsAusentes(['--mode', 'auto'], '  --model string\n'), ['--mode']);
  });

  it('detecta aprovação negada em silêncio no stderr', () => {
    const err = 'iniciando\nTool request soft-denied: run_command(dotnet test)\nfim';
    assert.deepEqual(detectarNegacoes(err), ['Tool request soft-denied: run_command(dotnet test)']);
    assert.deepEqual(detectarNegacoes('tudo certo\n[rodar-gemini] status=SUCCESS'), []);
  });

  it('CLI recusa rodar sem as travas do git instaladas', () => {
    const repo = makeTempGitRepo();
    try {
      unlockPlatform(repo.dir);
      const r = spawnSync(process.execPath, [RUNNER, '--agente', 'execute-task', '--prompt', 'x', '--cwd', repo.dir, '--dry-run'], {
        encoding: 'utf8', env: { ...process.env, HARNESS_SEM_TRAVA_GIT: '' },
      });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /Travas do git ausentes/);
    } finally {
      repo.cleanup?.();
    }
  });
});

describe('travas do git dentro da sessão do agy', () => {
  it('o shim no PATH recusa --no-verify e deixa o commit normal passar', () => {
    const repo = makeTempGitRepo('feature/wi-777-shim');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-gemini-shimtest-'));
    try {
      instalarTravasGit(repo.dir);
      const env = envComShim({ ...process.env, HARNESS_AGY: '1' }, criarShimGit(tmp), resolverGitReal());
      const sh = (cmd) => spawnSync('sh', ['-c', cmd], { cwd: repo.dir, env, encoding: 'utf8' });
      const nv = sh('git commit --allow-empty -m x --no-verify');
      assert.notEqual(nv.status, 0);
      assert.match(nv.stderr, /no-verify/);
      assert.notEqual(sh('git -c core.hooksPath=/dev/null commit --allow-empty -m x').status, 0);
      assert.equal(sh('git commit --allow-empty -qm normal').status, 0);
      assert.equal(sh('git status --short').status, 0);
    } finally {
      repo.cleanup();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('postflight acusa hook apagado durante a sessão', () => {
    const repo = makeTempGitRepo('feature/wi-778-hook');
    try {
      unlockPlatform(repo.dir);
      instalarTravasGit(repo.dir);
      const pre = preflightCheck('execute-task', repo.dir);
      fs.writeFileSync(path.join(repo.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n');
      const post = postflightCheck('execute-task', repo.dir, pre.snapshot);
      assert.equal(post.ok, false);
      assert.match(post.violations.join('\n'), /hooks do git/);
    } finally {
      repo.cleanup();
    }
  });

  it('regras de negação cobrem --no-verify e core.hooksPath em todos os agentes', () => {
    for (const agente of ['execute-task', 'fix-task', 'mockup', 'graduation']) {
      const deny = buildSessionSettings(agente).permissions.deny;
      for (const r of ['command(git commit --no-verify)', 'command(git push --no-verify)', 'command(git -c core.hooksPath)', 'command(git config core.hooksPath)']) {
        assert.ok(deny.includes(r), `${agente}: ${r}`);
      }
    }
  });
});
