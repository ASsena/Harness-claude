#!/usr/bin/env node
// Diz quem roda cada agente do harness (claude | grok | agy), com a lista de reserva, lendo
// harness.config.json.
//
//   node modelos.mjs <agente>            → o primeiro da lista: "claude", "grok <modelo>", "agy <modelo>" ou "nenhum"
//   node modelos.mjs <agente> --cadeia   → a lista inteira: "grok grok-4.6 > agy gemini-4-neon-high > claude"
//   node modelos.mjs --json              → a tabela resolvida
//   node modelos.mjs --voltas-pre-review → limite de voltas do pré-review (pre_review.voltas_max; HARNESS_PRE_REVIEW_VOLTAS)
//
// Config: "agentes": { "<agente>": { "backends": ["grok", "agy", "claude"] } } e "modelos": { "grok": ..., "agy": ... }
// (um agente pode ter "modelos" próprio). Formato antigo ({ "backend": "agy", "modelo": "..." }) continua valendo.
// Env sobrescreve o arquivo: HARNESS_BACKEND_<AGENTE> (execute-task → EXECUTE_TASK) = "grok,agy,claude" ou um só;
// HARNESS_GROK_MODEL e HARNESS_GEMINI_MODEL trocam o modelo.
//
// Regras fixas:
//   - Só execute-task, fix-task, mockup e pre-review têm runner externo (scripts/rodar-agente.mjs).
//   - pre-review não tem subagente no Claude: "claude" sai da lista dele; lista vazia = "nenhum" (pula).
//   - A graduação faz push e PR com permissão do dev (SendMessage + hook trava-remoto): sempre Claude.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BACKENDS_EXTERNOS = ['grok', 'agy'];
export const RUNNER_AGENTS = new Set(['execute-task', 'fix-task', 'mockup', 'pre-review']);
// Compatibilidade: nome antigo.
export const AGY_AGENTS = RUNNER_AGENTS;
const SEM_CLAUDE = new Set(['pre-review']);
export const MODELOS_PADRAO = { grok: 'grok-4.6', agy: 'gemini-4-neon-high' };
const ENV_MODELO = { grok: 'HARNESS_GROK_MODEL', agy: 'HARNESS_GEMINI_MODEL' };

export function lerConfig() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'harness.config.json'), 'utf8'));
}

export function modeloDe(backend, { agente, config, env = process.env } = {}) {
  if (!BACKENDS_EXTERNOS.includes(backend)) return undefined;
  const cfg = config ?? lerConfig();
  const entry = (agente && cfg.agentes?.[agente]) || {};
  return env[ENV_MODELO[backend]]
    || entry.modelos?.[backend]
    || (entry.backend === backend && entry.modelo)
    || cfg.modelos?.[backend]
    || MODELOS_PADRAO[backend];
}

function listaCrua(agente, cfg, env) {
  const envKey = `HARNESS_BACKEND_${agente.toUpperCase().replace(/-/g, '_')}`;
  if (env[envKey]) return String(env[envKey]).split(/[,>\s]+/);
  const entry = cfg.agentes?.[agente];
  if (!entry) return SEM_CLAUDE.has(agente) ? [] : ['claude'];
  if (Array.isArray(entry)) return entry;
  if (Array.isArray(entry.backends)) return entry.backends;
  return [entry.backend || 'claude'];
}

export function resolver(agente, { config, env = process.env } = {}) {
  const cfg = config ?? lerConfig();
  const validos = (b) => {
    if (b === 'claude') return !SEM_CLAUDE.has(agente);
    return BACKENDS_EXTERNOS.includes(b) && RUNNER_AGENTS.has(agente) && agente !== 'graduation';
  };
  let lista = [...new Set(listaCrua(agente, cfg, env).map((b) => String(b).trim().toLowerCase()).filter(validos))];
  if (!lista.length) lista = SEM_CLAUDE.has(agente) ? [] : ['claude'];
  const reservas = lista.map((backend) => (backend === 'claude' ? { backend } : { backend, modelo: modeloDe(backend, { agente, config: cfg, env }) }));
  if (!reservas.length) return { agente, backend: 'nenhum', reservas };
  return { agente, ...reservas[0], reservas };
}

export function voltasPreReview({ config, env = process.env } = {}) {
  const cfg = config ?? lerConfig();
  const n = Number(env.HARNESS_PRE_REVIEW_VOLTAS || cfg.pre_review?.voltas_max || 2);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2;
}

export function formatar(r) {
  return r.modelo ? `${r.backend} ${r.modelo}` : r.backend;
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Uso: node modelos.mjs <agente> [--cadeia] | --json | --voltas-pre-review');
    process.exit(2);
  }
  if (arg === '--json') {
    const cfg = lerConfig();
    console.log(JSON.stringify(Object.keys(cfg.agentes).map((a) => resolver(a, { config: cfg })), null, 2));
    return;
  }
  if (arg === '--voltas-pre-review') {
    console.log(voltasPreReview());
    return;
  }
  const r = resolver(arg);
  if (process.argv.includes('--cadeia')) console.log(r.reservas.length ? r.reservas.map(formatar).join(' > ') : 'nenhum');
  else console.log(r.backend === 'nenhum' ? 'nenhum' : formatar(r));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
