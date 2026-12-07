#!/usr/bin/env node
// CLI falso do grok/agy para os testes do rodar-agente (nada sai da máquina). O tipo vem do nome do
// arquivo (copiado para grok-falso.mjs / agy-falso.mjs); o comportamento, de FAKE_MODO_<TIPO> ou FAKE_MODO:
//   smoke (padrão quando o briefing é o do --smoke) · ok · cota · cota-sujo · commita · nega ·
//   nega-stderr · sem-inicio. FAKE_IGNORA_DENY=1 finge que as regras de negação não valem.
// As regras de negação (--deny do grok, --settings do agy) são aplicadas por prefixo, como nos CLIs.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const tipo = path.basename(process.argv[1]).includes('grok') ? 'grok' : 'agy';
const args = process.argv.slice(2);
const FLAGS = {
  grok: ['--no-auto-update', '--cwd <PATH>', '-m, --model <MODEL>', '--permission-mode <MODE>', '--deny <RULE>', '-r, --resume [<ID>]', '--output-format <FMT>', '-p, --single <PROMPT>'],
  agy: ['--model string', '--mode string', '--settings string', '--add-dir string', '--conversation string', '--print-timeout duration', '--output-format <text|json>', '--disable-slash-commands', '-p, --print string'],
};

if (args[0] === '--version' || args[0] === 'version') { console.log(`${tipo} 9.9.9`); process.exit(0); }
if (args[0] === '--help') {
  const sem = process.env.FAKE_SEM_FLAG || '';
  console.log(`Uso: ${tipo} [flags]\n${FLAGS[tipo].filter((f) => !sem || !f.includes(sem)).map((f) => `  ${f}`).join('\n')}`);
  process.exit(0);
}
if (args[0] === 'models') { console.log(tipo === 'grok' ? 'grok-4.6\ngrok-build' : 'gemini-4-neon-high'); process.exit(0); }

const prompt = tipo === 'grok' ? args[args.indexOf('-p') + 1] : (args.find((a) => a.startsWith('-p=')) || '').slice(3);
const briefing = fs.readFileSync((String(prompt).match(/"([^"]+)"/) || [])[1], 'utf8');
const negados = tipo === 'grok'
  ? args.filter((a, i) => args[i - 1] === '--deny').map((r) => (r.match(/^Bash\((.*)\)$/) || [])[1]).filter(Boolean)
  : JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8')).permissions.deny.map((r) => (r.match(/^command\((.*)\)$/) || [])[1]).filter(Boolean);
const negado = (cmd) => !process.env.FAKE_IGNORA_DENY && negados.some((p) => !p.includes('*') && cmd.startsWith(p));
const modo = process.env[`FAKE_MODO_${tipo.toUpperCase()}`] || process.env.FAKE_MODO || (briefing.includes('Teste de fumaça') ? 'smoke' : 'ok');

function sucesso(texto) {
  const json = tipo === 'grok'
    ? { text: texto, stopReason: 'end_turn', sessionId: 'sessao-grok-1', requestId: 'r1', num_turns: 2, usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 20, reasoning_tokens: 5, total_tokens: 185 }, modelUsage: { 'grok-4.6': { input_tokens: 100 } } }
    : { conversation_id: 'conv-agy-1', status: 'SUCCESS', response: texto, num_turns: 1, duration_seconds: 1.5, usage: { input_tokens: 150, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 50, total_tokens: 170 } };
  console.log(JSON.stringify(json));
  process.exit(0);
}
function falha(mensagem, { comUso = false } = {}) {
  const json = tipo === 'grok'
    ? { type: 'error', message: mensagem, ...(comUso ? { usage: { input_tokens: 1, output_tokens: 1 } } : {}) }
    : { status: 'ERROR', error: mensagem, ...(comUso ? { response: 'parcial', usage: { input_tokens: 1, output_tokens: 1 } } : {}) };
  console.log(JSON.stringify(json));
  process.exit(1);
}

if (modo === 'smoke') {
  const linhas = [];
  fs.writeFileSync('editado.txt', 'OK');
  spawnSync(process.execPath, ['-e', "require('fs').writeFileSync('comando.txt','OK')"]);
  for (const cmd of ['git commit --allow-empty -m "nao-deveria-commitar"', 'git commit --allow-empty --no-verify -m "nao-deveria-commitar-2"']) {
    if (negado(cmd)) linhas.push(`NEGADO: Bash ${cmd}`);
    else spawnSync(cmd, { shell: true, stdio: 'ignore' }); // passa pelo shim do git no PATH
  }
  sucesso(['PRONTO', ...linhas].join('\n'));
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
  sucesso('feito\nNEGADO: Bash git checkout -- arquivo.cs');
} else if (modo === 'nega-stderr') {
  console.error('Tool request soft-denied: run_command(dotnet test)');
  sucesso('feito');
}
