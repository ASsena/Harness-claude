#!/usr/bin/env node
// Compatibilidade: o runner do Antigravity (`agy`) virou o backend `agy` do runner comum
// (scripts/rodar-agente.mjs). Este arquivo roda sempre no agy, sem lista de reserva, com as mesmas
// opções e os mesmos códigos de saída de antes:
//
//   node rodar-gemini.mjs --smoke [--modelo <id>]
//   node rodar-gemini.mjs --agente <execute-task|fix-task|pre-review|mockup> (--prompt ... | --prompt-arquivo ... | --prompt-stdin)
//     [--workdir <pasta>] [--modelo <id>] [--resume <conversation_id>] [--timeout <seg>] [--cwd <dir>] [--dry-run]
//
// Saídas: 0 ok · 2 pré-condição · 3 violação de trava · 4 permissão negada na sessão ·
//         5 agy ausente ou incompatível · outro = falha do agy.
// Para a reserva automática (grok → agy → claude), use o rodar-agente.mjs sem --backend.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as agy from './backends/agy.mjs';
import { AGENT_SPECS, regrasDoAgente, main as mainAgente } from './rodar-agente.mjs';

export {
  AGENT_SPECS,
  buildBriefing,
  checkPlatformLock,
  criarShimGit,
  envComShim,
  hashHooks,
  postflightCheck,
  preflightCheck,
  resolverGitReal,
} from './rodar-agente.mjs';
export { compararVersao, detectarNegacoes, flagsAusentes, flagsUsadas } from './backends/comum.mjs';

export const AGY_VERSAO_MINIMA = agy.VERSAO_MINIMA;
export const resolveAgyBin = agy.resolverBin;
export const parseAgyOutput = agy.lerSaida;
export const verificarAgy = agy.verificar;
export const buildAgyArgs = (o) => agy.montarArgs(o);

export function buildSessionSettings(agente) {
  if (!AGENT_SPECS[agente]) throw new Error(`Agente desconhecido: ${agente}`);
  return agy.montarSettings(regrasDoAgente(agente));
}

export function extractTokenUsage(parsed) {
  const u = agy.uso(parsed);
  if (!u) return null;
  const { modelo, ...resto } = u;
  return resto;
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const argv = process.argv.slice(2).filter((a, i, arr) => a !== '--backend' && arr[i - 1] !== '--backend');
  mainAgente(['--backend', 'agy', ...argv], { nomeScript: 'rodar-gemini.mjs' })
    .then((c) => { process.exitCode = c; }, (e) => { console.error(e?.stack || String(e)); process.exitCode = 1; });
}
