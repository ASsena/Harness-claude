import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { compararLinhas, familia, linhaRegistrar } from './tokens.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tokens.mjs');

describe('tokens registrar', () => {
  it('monta a linha com contexto_total = input + cache', () => {
    const run = { runId: 'r1', wi: '3778', fase: 'onda-1' };
    const l = linhaRegistrar({ run, agente: 'harness:execute-task-agent', modelo: 'gemini-4-neon-high', agentId: 'c1', chamadas: 3, input: 100, cacheEscrita: 0, cacheLeitura: 50, output: 20, quando: 'q' });
    assert.deepEqual(l, ['r1', '3778', 'q', 'onda-1', 'harness:execute-task-agent', 'c1', 'gemini-4-neon-high', 3, 100, 0, 50, 20, 150]);
  });

  it('grava no CSV pelo CLI quando há run ativo', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-home-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-cwd-'));
    try {
      const fases = path.join(cwd, 'tmp', 'pipeline', 'wi-42', '.fases');
      fs.mkdirSync(fases, { recursive: true });
      fs.writeFileSync(path.join(fases, '_run-id'), 'run-42');
      fs.writeFileSync(path.join(fases, '_wi'), '42');
      const r = spawnSync(process.execPath, [SCRIPT, 'registrar', '--cwd', cwd, '--agente', 'harness:execute-task-agent', '--modelo', 'gemini-4-neon-high',
        '--chamadas', '2', '--input', '10', '--cache-escrita', '0', '--cache-leitura', '5', '--output', '7'],
      { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
      assert.equal(r.status, 0);
      const csv = fs.readFileSync(path.join(home, '.claude', 'brixbroker', 'pipeline-tokens.csv'), 'utf8');
      assert.match(csv, /run-42;42;[^;]+;;harness:execute-task-agent;;gemini-4-neon-high;2;10;0;5;7;15/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('tokens comparar', () => {
  it('classifica a família do modelo', () => {
    assert.equal(familia('claude-opus-5-5'), 'opus');
    assert.equal(familia('claude-sonnet-5-5'), 'sonnet');
    assert.equal(familia('gemini-4-neon-high'), 'gemini');
  });

  it('soma por WI e conta reviews e fixes distintos', () => {
    const L = (wi, agente, id, modelo, ctx) => ['r', wi, 'q', 'f', agente, id, modelo, '1', '0', '0', '0', '10', String(ctx)];
    const rows = [
      L('1', 'harness:execute-task-agent', 'a', 'gemini-4-neon-high', 100),
      L('1', 'harness:code-reviewer-agent', 'b', 'claude-opus-5-5', 300),
      L('1', 'harness:code-reviewer-agent', 'c', 'claude-opus-5-5', 200),
      L('1', 'thread-principal', 's', 'claude-sonnet-5-5', 50),
      L('2', 'harness:execute-task-agent', 'd', 'claude-sonnet-5-5', 400),
    ];
    const [w1, w2] = compararLinhas(rows);
    assert.equal(w1.wi, '1');
    assert.equal(w1.opus, 500);
    assert.equal(w1.gemini, 100);
    assert.equal(w1.claude, 550);
    assert.equal(w1.reviews, 2);
    assert.equal(w1.implementacao, 'gemini');
    assert.equal(w2.implementacao, 'claude');
    assert.equal(compararLinhas(rows, ['2']).length, 1);
  });
});

describe('tokens comparar com o grok', () => {
  it('separa a família grok', () => {
    assert.equal(familia('grok-4.6'), 'grok');
    assert.equal(familia('grok:modelo-da-empresa'), 'grok');
  });

  it('conta grok fora do "claude total", pré-reviews e fixes externos', () => {
    const L = (wi, agente, id, modelo, ctx) => ['r', wi, 'q', 'f', agente, id, modelo, '1', '0', '0', '0', '10', String(ctx)];
    const rows = [
      L('7', 'harness:execute-task-agent', 'a', 'grok-4.6', 100),
      L('7', 'harness:pre-review', 'p1', 'grok-4.6', 40),
      L('7', 'harness:pre-review', 'p2', 'grok-4.6', 30),
      L('7', 'harness:fix-task-agent', 'f1', 'grok-4.6', 20),
      L('7', 'harness:fix-task-agent', 'f2', 'claude-sonnet-5-5', 60),
      L('7', 'harness:code-reviewer-agent', 'b', 'claude-opus-5-5', 300),
      L('8', 'harness:execute-task-agent', 'c', 'grok-4.6', 10),
      L('8', 'harness:execute-task-agent', 'd', 'gemini-4-neon-high', 10),
    ];
    const [w7, w8] = compararLinhas(rows);
    assert.equal(w7.grok, 190);
    assert.equal(w7.claude, 360);
    assert.equal(w7.preReviews, 2);
    assert.equal(w7.fixes, 2);
    assert.equal(w7.fixesExternos, 1);
    assert.equal(w7.implementacao, 'grok');
    assert.equal(w8.implementacao, 'misto');
  });
});
