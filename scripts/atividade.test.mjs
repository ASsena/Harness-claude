import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { abrirPainel, argsOrca, caminhoLog, linha, registrar, textoDoHook } from './atividade.mjs';

describe('atividade dos agentes', () => {
  it('log fora do repositório, um por worktree', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-ativ-'));
    try {
      const a = caminhoLog('/x/wi-1', { home });
      assert.ok(a.startsWith(path.join(home, '.claude', 'brixbroker', 'atividade')));
      assert.match(path.basename(a), /^wi-1-[0-9a-f]{8}\.log$/);
      assert.notEqual(a, caminhoLog('/x/wi-2', { home }));
      registrar('/x/wi-1', 'linha\ncom quebra', { home });
      assert.match(fs.readFileSync(a, 'utf8'), /^\d\d:\d\d:\d\d {2}linha com quebra\n$/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('texto do hook para subagentes do Claude', () => {
    assert.equal(textoDoHook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'harness:code-reviewer-agent', description: 'Rodada 1 lente A' } }),
      '▶ claude harness:code-reviewer-agent: Rodada 1 lente A');
    assert.equal(textoDoHook({ hook_event_name: 'SubagentStop', agent_type: 'harness:fix-task-agent' }), '■ claude harness:fix-task-agent terminou');
    assert.equal(textoDoHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }), null);
  });

  it('abre o painel com orca terminal create no worktree', () => {
    const a = argsOrca('C:/projects/wi-1', { node: 'node', script: 'C:/plugin/scripts/atividade.mjs' });
    assert.deepEqual(a.slice(0, 4), ['terminal', 'create', '--worktree', 'path:C:/projects/wi-1']);
    assert.equal(a[a.indexOf('--command') + 1], 'node C:/plugin/scripts/atividade.mjs painel --cwd C:/projects/wi-1');
    assert.match(argsOrca('/a b', { node: 'node', script: '/s.mjs' })[5], /--cwd "\/a b"$/);
    assert.deepEqual(abrirPainel('.', { env: { HARNESS_ORCA: '0' } }), { aberto: false, motivo: 'HARNESS_ORCA=0' });
  });

  it('linha com hora', () => {
    assert.match(linha('x', new Date(2026, 0, 1, 9, 5, 3)), /^09:05:03 {2}x\n$/);
  });
});
