import test from 'node:test';
import assert from 'node:assert/strict';
import { resolver, voltasPreReview } from './modelos.mjs';

const config = {
  agentes: {
    'execute-task': { backend: 'agy', modelo: 'm1' },
    'code-reviewer': { backend: 'agy', modelo: 'm1' },
    mockup: { backend: 'claude' },
  },
};

const novo = {
  modelos: { grok: 'g1', agy: 'a1' },
  agentes: {
    'execute-task': { backends: ['grok', 'agy', 'claude'] },
    'fix-task': ['grok', 'claude'],
    'pre-review': { backends: ['grok', 'agy', 'claude'] },
    'code-reviewer': { backends: ['grok', 'claude'] },
    graduation: { backends: ['grok', 'agy'] },
  },
};

test('formato antigo: agy com modelo do arquivo', () => {
  const r = resolver('execute-task', { config, env: {} });
  assert.equal(r.backend, 'agy');
  assert.equal(r.modelo, 'm1');
  assert.deepEqual(r.reservas, [{ backend: 'agy', modelo: 'm1' }]);
});
test('env sobrescreve o backend', () => {
  assert.equal(resolver('execute-task', { config, env: { HARNESS_BACKEND_EXECUTE_TASK: 'claude' } }).backend, 'claude');
});
test('agente sem runner externo cai para claude', () => {
  assert.equal(resolver('code-reviewer', { config, env: {} }).backend, 'claude');
  assert.deepEqual(resolver('code-reviewer', { config: novo, env: {} }).reservas, [{ backend: 'claude' }]);
});
test('agente ausente e valor inválido caem para claude', () => {
  assert.equal(resolver('desconhecido', { config, env: {} }).backend, 'claude');
  assert.equal(resolver('mockup', { config, env: { HARNESS_BACKEND_MOCKUP: 'x' } }).backend, 'claude');
});
test('HARNESS_GEMINI_MODEL sobrescreve o modelo', () => {
  assert.equal(resolver('execute-task', { config, env: { HARNESS_GEMINI_MODEL: 'm2' } }).modelo, 'm2');
});

test('graduation nunca roda fora do Claude (faz push e PR com permissão)', () => {
  const cfg = { agentes: { graduation: { backend: 'agy', modelo: 'm1' } } };
  assert.equal(resolver('graduation', { config: cfg, env: {} }).backend, 'claude');
  assert.equal(resolver('graduation', { config: cfg, env: { HARNESS_BACKEND_GRADUATION: 'agy' } }).backend, 'claude');
  assert.deepEqual(resolver('graduation', { config: novo, env: {} }).reservas, [{ backend: 'claude' }]);
});

test('pr nunca roda fora do Claude (só ele altera o remoto, com permissão)', () => {
  const cfg = { agentes: { pr: { backends: ['kilo', 'claude'] } } };
  assert.equal(resolver('pr', { config: cfg, env: {} }).backend, 'claude');
  assert.equal(resolver('pr', { config: cfg, env: { HARNESS_BACKEND_PR: 'agy' } }).backend, 'claude');
});

test('lista de reserva com modelos por backend', () => {
  const r = resolver('execute-task', { config: novo, env: {} });
  assert.equal(r.backend, 'grok');
  assert.equal(r.modelo, 'g1');
  assert.deepEqual(r.reservas, [{ backend: 'grok', modelo: 'g1' }, { backend: 'agy', modelo: 'a1' }, { backend: 'claude' }]);
  assert.deepEqual(resolver('fix-task', { config: novo, env: {} }).reservas.map((x) => x.backend), ['grok', 'claude']);
});

test('env com lista e HARNESS_GROK_MODEL', () => {
  const r = resolver('execute-task', { config: novo, env: { HARNESS_BACKEND_EXECUTE_TASK: 'agy,claude', HARNESS_GROK_MODEL: 'g9' } });
  assert.deepEqual(r.reservas.map((x) => x.backend), ['agy', 'claude']);
  assert.equal(resolver('execute-task', { config: novo, env: { HARNESS_GROK_MODEL: 'g9' } }).modelo, 'g9');
});

test('pre-review não tem subagente no Claude: sai da lista; vazia = nenhum', () => {
  assert.deepEqual(resolver('pre-review', { config: novo, env: {} }).reservas.map((x) => x.backend), ['grok', 'agy']);
  const r = resolver('pre-review', { config: novo, env: { HARNESS_BACKEND_PRE_REVIEW: 'claude' } });
  assert.equal(r.backend, 'nenhum');
  assert.equal(resolver('pre-review', { config: { agentes: {} }, env: {} }).backend, 'nenhum');
});

test('limite de voltas do pré-review', () => {
  assert.equal(voltasPreReview({ config: { pre_review: { voltas_max: 3 } }, env: {} }), 3);
  assert.equal(voltasPreReview({ config: {}, env: {} }), 2);
  assert.equal(voltasPreReview({ config: {}, env: { HARNESS_PRE_REVIEW_VOLTAS: '0' } }), 0);
});

test('kilo: modelo vazio = padrão do Kilo; HARNESS_KILO_MODEL troca', () => {
  const cfg = { modelos: { kilo: '' }, agentes: { 'execute-task': { backends: ['kilo', 'agy', 'claude'] } } };
  const r = resolver('execute-task', { config: cfg, env: {} });
  assert.deepEqual(r.reservas[0], { backend: 'kilo', modelo: '' });
  assert.equal(resolver('execute-task', { config: cfg, env: { HARNESS_KILO_MODEL: 'kilo/x-ai/grok-4.6' } }).modelo, 'kilo/x-ai/grok-4.6');
});

test('backends externos das listas (para o --smoke sem --backend)', async () => {
  const { externosConfigurados } = await import('./modelos.mjs');
  const cfg = { agentes: { 'execute-task': ['kilo', 'agy', 'claude'], 'pre-review': ['kilo'], mockup: ['claude'] } };
  assert.deepEqual(externosConfigurados({ config: cfg, env: {} }), ['kilo', 'agy']);
});
