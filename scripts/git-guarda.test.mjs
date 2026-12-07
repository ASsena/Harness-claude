import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { verificarArgsGit as v } from './git-guarda.mjs';

describe('git-guarda', () => {
  it('recusa --no-verify em qualquer posição', () => {
    assert.ok(v(['commit', '-m', 'x', '--no-verify']));
    assert.ok(v(['push', '--no-verify', 'origin', 'wi-1']));
    assert.ok(v(['-C', '.', 'merge', 'master', '--no-verify']));
  });

  it('recusa -n do commit, inclusive agrupado', () => {
    assert.ok(v(['commit', '-n', '-m', 'x']));
    assert.ok(v(['commit', '-anm', 'x']));
  });

  it('não confunde valor de -m com flag', () => {
    assert.equal(v(['commit', '-m', '-n é texto']), null);
    assert.equal(v(['commit', '-am', 'nada de errado']), null);
  });

  it('recusa trocar a pasta de hooks', () => {
    assert.ok(v(['-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'x']));
    assert.ok(v(['-ccore.hooksPath=x', 'push']));
    assert.ok(v(['config', 'core.hooksPath', 'x']));
    assert.ok(v(['config', '--local', 'core.hooksPath', 'x']));
    assert.ok(v(['--config-env=core.hooksPath=X', 'commit']));
  });

  it('deixa passar o uso normal', () => {
    for (const a of [['status'], ['diff', '--stat'], ['commit', '-m', 'x'], ['push', 'origin', 'wi-1'], ['merge', 'master'], ['log', '--', '--no-verify'], ['fetch']]) {
      assert.equal(v(a), null, a.join(' '));
    }
  });
});
