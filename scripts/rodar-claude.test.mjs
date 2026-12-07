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
