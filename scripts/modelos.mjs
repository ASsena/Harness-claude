#!/usr/bin/env node
// Diz qual backend roda cada agente do harness (claude | agy), lendo harness.config.json.
//
//   node modelos.mjs <agente>          → imprime "claude" ou "agy <modelo>"
//   node modelos.mjs --json            → imprime a tabela resolvida
//
// Env sobrescreve o arquivo: HARNESS_BACKEND_<AGENTE> (execute-task → EXECUTE_TASK).
// Só `execute-task`, `fix-task` e `mockup` têm runner agy; qualquer outro agente em `agy` cai para claude.
// A graduação faz push e PR com permissão do dev (SendMessage + hook trava-remoto): sempre Claude.
// Recomendado hoje: só execute-task em agy (ver README, "Medir antes de mover mais coisa para o Gemini").

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AGY_AGENTS = new Set(['execute-task', 'fix-task', 'mockup']);
const DEFAULT_MODEL = 'gemini-4-neon-high';

export function resolver(agente, { config, env = process.env } = {}) {
  const cfg = config ?? JSON.parse(fs.readFileSync(path.join(ROOT, 'harness.config.json'), 'utf8'));
  const entry = cfg.agentes?.[agente] ?? { backend: 'claude' };
  const envKey = `HARNESS_BACKEND_${agente.toUpperCase().replace(/-/g, '_')}`;
  let backend = String(env[envKey] || entry.backend || 'claude').toLowerCase();
  if (backend !== 'agy' && backend !== 'claude') backend = 'claude';
  if (backend === 'agy' && !AGY_AGENTS.has(agente)) backend = 'claude';
  if (backend === 'claude') return { agente, backend };
  return { agente, backend, modelo: env.HARNESS_GEMINI_MODEL || entry.modelo || DEFAULT_MODEL };
}

function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Uso: node modelos.mjs <agente> | --json');
    process.exit(2);
  }
  if (arg === '--json') {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'harness.config.json'), 'utf8'));
    const tabela = Object.keys(cfg.agentes).map((a) => resolver(a, { config: cfg }));
    console.log(JSON.stringify(tabela, null, 2));
    return;
  }
  const r = resolver(arg);
  console.log(r.backend === 'agy' ? `agy ${r.modelo}` : 'claude');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
