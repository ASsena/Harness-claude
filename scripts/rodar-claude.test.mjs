import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { buildClaudeArgs, rodar } from './rodar-claude.mjs';

const ferramentas = (args) => args[args.indexOf('--allowedTools') + 1].split(',');

describe('rodar-claude', () => {
  it('reviewer pode gravar o relatório e ler o git, mas não editar nem dar push', () => {
    const args = buildClaudeArgs('code-reviewer', { env: {} });
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'acceptEdits');
    const f = ferramentas(args);
    assert.ok(f.includes('Write'));
    assert.ok(f.includes('Bash(git diff:*)'));
    assert.ok(!f.includes('Edit'));
    assert.ok(!f.some((x) => /push|commit/.test(x)));
    assert.ok(!args.includes('--max-turns'));
  });

  it('visual-check recebe o Playwright MCP; fix-task recebe Edit e testes', () => {
    assert.ok(ferramentas(buildClaudeArgs('visual-check', { env: {} })).includes('mcp__plugin_harness_playwright'));
    const fix = ferramentas(buildClaudeArgs('fix-task', { env: {} }));
    assert.ok(fix.includes('Edit'));
    assert.ok(fix.includes('Bash(dotnet test:*)'));
  });

  it('aceita ferramentas extras por HARNESS_CLAUDE_ALLOWED', () => {
    const f = ferramentas(buildClaudeArgs('code-reviewer', { env: { HARNESS_CLAUDE_ALLOWED: 'Bash(rg:*), WebFetch' } }));
    assert.ok(f.includes('Bash(rg:*)'));
    assert.ok(f.includes('WebFetch'));
  });

  it('argumentos com espaço e parênteses chegam inteiros, também por .cmd', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness rc-')); // espaço no caminho de propósito
    const eco = path.join(dir, 'eco.mjs');
    fs.writeFileSync(eco, 'console.log(JSON.stringify(process.argv.slice(2)));\n');
    const enviados = [...buildClaudeArgs('visual-check', { env: {} }), 'a "b" c'];
    try {
      const r = await rodar({ bin: process.execPath, args: [eco, ...enviados], prompt: '', cwd: dir, timeoutSec: 20 });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(JSON.parse(r.stdout), enviados);
      if (process.platform === 'win32') {
        const cmd = path.join(dir, 'eco.cmd');
        fs.writeFileSync(cmd, `@"${process.execPath}" "%~dp0eco.mjs" %*\r\n`);
        const args = buildClaudeArgs('visual-check', { env: {} });
        const c = await rodar({ bin: cmd, args, prompt: '', cwd: dir, timeoutSec: 20 });
        assert.equal(c.status, 0, c.stderr);
        assert.deepEqual(JSON.parse(c.stdout), args);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('timeout encerra a árvore do processo e sai 124', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-rc-'));
    const fake = path.join(dir, 'lento.mjs');
    fs.writeFileSync(fake, "import { spawn } from 'node:child_process';\nspawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'inherit' });\nsetTimeout(() => {}, 60000);\n");
    try {
      const t0 = Date.now();
      const r = await rodar({ bin: process.execPath, args: [fake], prompt: 'x', cwd: dir, timeoutSec: 1 });
      assert.equal(r.status, 124);
      assert.ok(Date.now() - t0 < 10000);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
