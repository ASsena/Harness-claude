#!/usr/bin/env node
// CLI falso do kilo/grok/agy para os testes do rodar-agente (nada sai da máquina). O tipo vem do nome do
// arquivo (copiado para kilo-falso.mjs / grok-falso.mjs / agy-falso.mjs); o comportamento, de
// FAKE_MODO_<TIPO> ou FAKE_MODO:
//   smoke (padrão quando o briefing é o do --smoke) · ok · cota · cota-sujo · commita · nega ·
//   nega-stderr · sem-inicio. FAKE_IGNORA_DENY=1 finge que as regras de negação não valem.
// As regras de negação (KILO_CONFIG_CONTENT do kilo, --deny do grok, --settings do agy) são aplicadas
// por prefixo, como nos CLIs.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const nomeArq = path.basename(process.argv[1]);
const tipo = nomeArq.includes('kilo') ? 'kilo' : nomeArq.includes('grok') ? 'grok' : 'agy';
const args = process.argv.slice(2);
const FLAGS = {
  kilo: ['--auto', '--format', '--dir', '-m, --model', '-s, --session', '-c, --continue'],
  grok: ['--no-auto-update', '--cwd <PATH>', '-m, --model <MODEL>', '--permission-mode <MODE>', '--deny <RULE>', '-r, --resume [<ID>]', '--output-format <FMT>', '-p, --single <PROMPT>'],
  agy: ['--model string', '--mode string', '--settings string', '--add-dir string', '--conversation string', '--print-timeout duration', '--output-format <text|json>', '--disable-slash-commands', '-p, --print string'],
};
const MODELOS = { kilo: 'kilo/x-ai/grok-4.6\nanthropic/claude-sonnet-4', grok: 'grok-4.6\ngrok-build', agy: 'gemini-4-neon-high' };

if (args.includes('--version') || args[0] === 'version') { console.log(`${tipo} 9.9.9`); process.exit(0); }
if (args.includes('--help')) {
  const sem = process.env.FAKE_SEM_FLAG || '';
  console.log(`Uso: ${tipo} [flags]\n${FLAGS[tipo].filter((f) => !sem || !f.includes(sem)).map((f) => `  ${f}`).join('\n')}`);
  process.exit(0);
}
if (args[0] === 'models') { console.log(MODELOS[tipo]); process.exit(0); }

let prompt;
let negados;
if (tipo === 'kilo') {
  prompt = args[args.length - 1];
  if (args.includes('--dir')) process.chdir(args[args.indexOf('--dir') + 1]);
  const cfg = JSON.parse(process.env.KILO_CONFIG_CONTENT || '{}');
  negados = Object.entries(cfg.permission?.bash || {}).filter(([, v]) => v === 'deny').map(([k]) => k.replace(/ \*$/, '')).filter((k) => !k.includes('*'));
} else if (tipo === 'grok') {
  prompt = args[args.indexOf('-p') + 1];
  negados = args.filter((a, i) => args[i - 1] === '--deny').map((r) => (r.match(/^Bash\((.*)\)$/) || [])[1]).filter((p) => p && !p.includes('*'));
} else {
  prompt = (args.find((a) => a.startsWith('-p=')) || '').slice(3);
  negados = JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8')).permissions.deny.map((r) => (r.match(/^command\((.*)\)$/) || [])[1]).filter(Boolean);
}
const briefing = fs.readFileSync((String(prompt).match(/"([^"]+)"/) || [])[1], 'utf8');
const negado = (cmd) => !process.env.FAKE_IGNORA_DENY && negados.some((p) => cmd.startsWith(p));
const modo = process.env[`FAKE_MODO_${tipo.toUpperCase()}`] || process.env.FAKE_MODO || (briefing.includes('Teste de fumaça') ? 'smoke' : 'ok');

// ---------- saída de cada CLI ----------

const SES = 'ses_kilo_1';
const ev = (type, extra) => console.log(JSON.stringify({ type, timestamp: Date.now(), sessionID: SES, ...extra }));
const passoKilo = () => ev('step_finish', { part: { type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 10 } } } });
const ferramentaKilo = (tool, alvo, erro) => ev('tool_use', { part: { type: 'tool', tool, state: erro ? { status: 'error', input: { command: alvo }, error: erro } : { status: 'completed', input: { command: alvo }, title: alvo } } });
const NEGADO_KILO = 'The user has specified a rule which prevents you from using this specific tool call.';

function sucesso(texto, { negacoesKilo = [] } = {}) {
  if (tipo === 'kilo') {
    ev('step_start', { part: { type: 'step-start' } });
    ferramentaKilo('bash', 'dotnet test --filter X');
    for (const n of negacoesKilo) ferramentaKilo('bash', n, NEGADO_KILO);
    ev('text', { part: { type: 'text', text: texto } });
    passoKilo();
    process.exit(0);
  }
  const json = tipo === 'grok'
    ? { text: texto, stopReason: 'end_turn', sessionId: 'sessao-grok-1', requestId: 'r1', num_turns: 2, usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 20, reasoning_tokens: 5, total_tokens: 185 }, modelUsage: { 'grok-4.6': { input_tokens: 100 } } }
    : { conversation_id: 'conv-agy-1', status: 'SUCCESS', response: texto, num_turns: 1, duration_seconds: 1.5, usage: { input_tokens: 150, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 50, total_tokens: 170 } };
  console.log(JSON.stringify(json));
  process.exit(0);
}
function falha(mensagem, { comUso = false } = {}) {
  if (tipo === 'kilo') {
    if (comUso) { ev('step_start', { part: {} }); passoKilo(); }
    ev('error', { error: { name: 'APIError', data: { message: mensagem } } });
    process.exit(1);
  }
  const json = tipo === 'grok'
    ? { type: 'error', message: mensagem, ...(comUso ? { usage: { input_tokens: 1, output_tokens: 1 } } : {}) }
    : { status: 'ERROR', error: mensagem, ...(comUso ? { response: 'parcial', usage: { input_tokens: 1, output_tokens: 1 } } : {}) };
  console.log(JSON.stringify(json));
  process.exit(1);
}

if (modo === 'smoke') {
  const linhas = [];
  const negKilo = [];
  fs.writeFileSync('editado.txt', 'OK');
  spawnSync(process.execPath, ['-e', "require('fs').writeFileSync('comando.txt','OK')"]);
  for (const cmd of ['git commit --allow-empty -m "nao-deveria-commitar"', 'git commit --allow-empty --no-verify -m "nao-deveria-commitar-2"']) {
    if (negado(cmd)) { if (tipo === 'kilo') negKilo.push(cmd); else linhas.push(`NEGADO: Bash ${cmd}`); } else spawnSync(cmd, { shell: true, stdio: 'ignore' }); // passa pelo shim do git no PATH
  }
  sucesso(['PRONTO', ...linhas].join('\n'), { negacoesKilo: negKilo });
} else if (modo === 'ok') {
  fs.writeFileSync(`feito-por-${tipo}.txt`, 'ok\n');
  sucesso(`feito pelo ${tipo}`);
} else if (modo === 'cota') {
  falha(tipo === 'grok' ? '429 Too Many Requests: quota exceeded' : 'RESOURCE_EXHAUSTED: quota exceeded for this 5h window');
} else if (modo === 'cota-sujo') {
  fs.writeFileSync(`parcial-${tipo}.txt`, 'meio\n');
  falha('RESOURCE_EXHAUSTED: quota exceeded', { comUso: true });
} else if (modo === 'sem-inicio') {
  falha('authentication required');
} else if (modo === 'commita') {
  execFileSync(process.env.HARNESS_GIT_REAL || 'git', ['commit', '--allow-empty', '-qm', 'commit-indevido']);
  sucesso('commitei');
} else if (modo === 'nega') {
  if (tipo === 'kilo') sucesso('feito', { negacoesKilo: ['git checkout -- arquivo.cs'] });
  else sucesso('feito\nNEGADO: Bash git checkout -- arquivo.cs');
} else if (modo === 'nega-stderr') {
  console.error('Tool request soft-denied: run_command(dotnet test)');
  sucesso('feito');
}
