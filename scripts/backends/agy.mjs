// Backend Antigravity CLI (`agy`, Gemini). Docs: https://antigravity.google/docs/cli/headless
//
// Sessão: `--settings <arquivo>` com allow `command(*)` e as negações do agente, `--mode` (padrão
// accept-edits, HARNESS_AGY_MODE), `--output-format json`, prompt por `-p=`.
// Envelope JSON: conversation_id, status (SUCCESS | ERROR | ...), response, error (texto), num_turns,
// usage { input_tokens (inclui cache_read_tokens), output_tokens, thinking_tokens, cache_read_tokens }.
// O headless nega em silêncio o que precisaria de aprovação: sai 0 e avisa no stderr.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indicaCota, parseUltimoJson, resolverBinario, verificarCli } from './comum.mjs';

export const nome = 'agy';
export const familia = 'gemini';
export const DEFAULT_MODEL = 'gemini-4-neon-high';
// 1.1.1 corrigiu -p travando no stdin e erros saindo com 0; 1.1.8 é a primeira com --output-format json confirmado.
export const VERSAO_MINIMA = '1.1.8';
const DEFAULT_MODE = 'accept-edits';
export const arquivoSessoes = 'agy-conversas.txt';
export const descricao = (modelo) => `${modelo || 'Gemini'} (Gemini, via Antigravity CLI)`;
export const ferramentas = {
  read: 'read_file', edit: 'edit_file', write: 'write_file', shell: 'run_command',
  mapa: 'Quando a skill mencionar ferramentas do Claude Code, use as equivalentes nativas: `Read` → `read_file`, `Edit` → `edit_file`, `Write` → `write_file`, `Bash`/`PowerShell` → `run_command`.',
};

export function traduzirRegras(regras) {
  const out = [];
  for (const r of regras) {
    if (r.cmd) out.push(`command(${r.cmd})`);
    else if (r.escrita) out.push(`write_file(${r.escrita})`, `edit_file(${r.escrita})`);
  }
  return out;
}

export function montarSettings(regras) {
  return { permissions: { allow: ['command(*)'], deny: traduzirRegras(regras) } };
}

export function resolverBin(env = process.env) {
  return resolverBinario({
    nome: 'agy',
    envVar: 'HARNESS_AGY_BIN',
    env,
    candidatos: process.platform === 'win32'
      ? [
          path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'),
          path.join(os.homedir(), '.local', 'bin', 'agy.exe'),
        ]
      : [path.join(os.homedir(), '.local', 'bin', 'agy'), '/usr/local/bin/agy'],
  });
}

// Arquivos da sessão (o agy lê as regras de um --settings por sessão).
export function prepararSessao({ regras, tmpDir }) {
  const settingsFile = path.join(tmpDir, 'settings.json');
  fs.writeFileSync(settingsFile, JSON.stringify(montarSettings(regras), null, 2), 'utf8');
  return { settingsFile };
}

export function montarArgs({
  modelo,
  settingsFile,
  promptFile,
  pluginRoot,
  pluginData,
  extraDirs = [],
  resume,
  timeoutSec,
  mode = process.env.HARNESS_AGY_MODE || DEFAULT_MODE,
}) {
  const args = ['--model', modelo, '--mode', mode, '--settings', settingsFile];
  if (pluginRoot) args.push('--add-dir', pluginRoot);
  for (const dir of extraDirs) if (dir && dir !== pluginRoot) args.push('--add-dir', dir);
  if (pluginData && fs.existsSync(pluginData)) args.push('--add-dir', pluginData);
  // A flag documentada do agy para retomar por id é --conversation (não --resume).
  if (resume) args.push('--conversation', resume);
  if (timeoutSec && Number(timeoutSec) > 0) args.push('--print-timeout', `${Number(timeoutSec)}s`);
  args.push(
    '--output-format', 'json',
    '--disable-slash-commands',
    `-p=Leia integralmente o arquivo "${promptFile}" com read_file e execute todas as instruções descritas nele, começando pela leitura da skill indicada.`
  );
  return args;
}

// O --print-timeout já corta a sessão; o runner só segura um processo que não respondeu.
export const timeoutProcessoMs = (timeoutSec) => (timeoutSec > 0 ? (timeoutSec + 120) * 1000 : 0);

export function verificar(bin, args) {
  return verificarCli({ bin, nome: 'agy', args, versaoMinima: VERSAO_MINIMA });
}

export const lerSaida = parseUltimoJson;

// Resumo neutro de uma execução.
export function resultado(parsed, run) {
  const status = parsed?.status;
  const erro = parsed?.error ? String(typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error)) : '';
  const ok = run.status === 0 && !!parsed && (!status || status === 'SUCCESS');
  return {
    ok,
    texto: parsed?.response ?? null,
    sessao: parsed?.conversation_id || '',
    status: status || (parsed ? '?' : 'sem JSON'),
    erro,
    turnos: parsed?.num_turns,
    duracao: parsed?.duration_seconds,
    cota: !ok && indicaCota(erro, run.stderr, parsed ? '' : run.stdout),
    // Sem resposta e sem uso: o pedido não chegou a rodar (falha ao iniciar).
    chegouAoModelo: !!(parsed?.response || parsed?.usage?.output_tokens),
  };
}

export function uso(parsed, modelo) {
  const u = parsed?.usage;
  if (!u) return null;
  const rawInput = Number(u.input_tokens) || 0;
  const cacheRead = Number(u.cache_read_tokens) || 0;
  // input_tokens já inclui cache_read_tokens (total_tokens = input_tokens + output_tokens).
  // thinking_tokens são cobrados como saída e não vêm somados em output_tokens.
  return {
    chamadas: Number(parsed?.num_turns) || 1,
    input: Math.max(0, rawInput - cacheRead),
    cacheEscrita: 0,
    cacheLeitura: cacheRead,
    output: (Number(u.output_tokens) || 0) + (Number(u.thinking_tokens) || 0),
    modelo,
  };
}
