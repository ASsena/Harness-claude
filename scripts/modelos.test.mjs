import test from 'node:test';
import assert from 'node:assert/strict';
import { resolver } from './modelos.mjs';

const config = {
  agentes: {
    'execute-task': { backend: 'agy', modelo: 'm1' },
    'code-reviewer': { backend: 'agy', modelo: 'm1' },
    mockup: { backend: 'claude' },
  },
};

test('agy com modelo do arquivo', () => {
  assert.deepEqual(resolver('execute-task', { config, env: {} }), { agente: 'execute-task', backend: 'agy', modelo: 'm1' });
});
test('env sobrescreve o backend', () => {
  assert.equal(resolver('execute-task', { config, env: { HARNESS_BACKEND_EXECUTE_TASK: 'claude' } }).backend, 'claude');
});
test('agente sem runner agy cai para claude', () => {
  assert.equal(resolver('code-reviewer', { config, env: {} }).backend, 'claude');
});
test('agente ausente e valor inválido caem para claude', () => {
  assert.equal(resolver('desconhecido', { config, env: {} }).backend, 'claude');
  assert.equal(resolver('mockup', { config, env: { HARNESS_BACKEND_MOCKUP: 'x' } }).backend, 'claude');
});
test('HARNESS_GEMINI_MODEL sobrescreve o modelo', () => {
  assert.equal(resolver('execute-task', { config, env: { HARNESS_GEMINI_MODEL: 'm2' } }).modelo, 'm2');
});

test('graduation nunca roda no agy (faz push e PR com permissão)', () => {
  const cfg = { agentes: { graduation: { backend: 'agy', modelo: 'm1' } } };
  assert.equal(resolver('graduation', { config: cfg, env: {} }).backend, 'claude');
  assert.equal(resolver('graduation', { config: cfg, env: { HARNESS_BACKEND_GRADUATION: 'agy' } }).backend, 'claude');
});
