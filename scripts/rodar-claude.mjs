#!/usr/bin/env node
// Roda um subagente do harness como sessão `claude -p` — usado pelo graduation-agent quando ele
// roda no Antigravity (que não tem a ferramenta Agent) e precisa do reviewer/visual-check em Claude.
//
//   node rodar-claude.mjs --agente <code-reviewer|visual-check|fix-task|execute-task> \
//     (--prompt-arquivo <caminho> | --prompt-stdin) [--cwd <dir>] [--timeout <seg>] [--dry-run]
//
// O resultado final do agente vai para o stdout; o agente grava seus relatórios na pasta de trabalho.
//
// Permissões: numa sessão -p não há ninguém para aprovar, então tudo que não está liberado é negado.
// Por isso cada agente recebe --allowedTools com o que precisa (o reviewer precisa gravar o relatório
// e ler o git; o visual-check precisa do Playwright MCP e de subir o app). O Edit continua proibido
// para reviewer e visual-check pelo frontmatter deles. Ferramentas extras: HARNESS_CLAUDE_ALLOWED
// (separadas por vírgula). O hook trava-remoto do plugin continua valendo: alteração remota é negada.
//
// --timeout encerra a árvore inteira do processo (no Windows, `claude` é um .cmd e o kill simples
// deixaria o node filho rodando).

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AGENTES = {
  'code-reviewer': 'harness:code-reviewer-agent',
  'visual-check': 'harness:visual-check-agent',
  'fix-task': 'harness:fix-task-agent',
  'execute-task': 'harness:execute-task-agent',
};

const LEITURA_GIT = [
  'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git status:*)',
  'Bash(git rev-parse:*)', 'Bash(git merge-base:*)', 'Bash(git ls-files:*)', 'Bash(git blame:*)',
];
const BASE = ['Read', 'Grep', 'Glob', 'Write', ...LEITURA_GIT];
const TESTES = ['Bash(dotnet test:*)', 'Bash(dotnet build:*)', 'Bash(npx ng test:*)', 'Bash(npx jest:*)'];

export const FERRAMENTAS = {
  'code-reviewer': [...BASE],
  'visual-check': [...BASE, 'mcp__plugin_harness_playwright', 'Bash(node:*)', 'Bash(npx:*)', 'Bash(dotnet run:*)', 'Bash(curl:*)'],
  'fix-task': [...BASE, 'Edit', ...TESTES, 'Bash(node:*)'],
  'execute-task': [...BASE, 'Edit', ...TESTES, 'Bash(node:*)'],
};

export function buildClaudeArgs(agente, { env = process.env } = {}) {
  const nome = AGENTES[agente];
  if (!nome) throw new Error(`Agente desconhecido: ${agente}`);
  const extras = String(env.HARNESS_CLAUDE_ALLOWED || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ferramentas = [...new Set([...FERRAMENTAS[agente], ...extras])];
  // acceptEdits para todos: o reviewer e o visual-check precisam gravar o relatório (Write);
  // o Edit deles está em disallowedTools no frontmatter.
  return ['-p', '--agent', nome, '--permission-mode', 'acceptEdits', '--allowedTools', ferramentas.join(',')];
}

function matarArvore(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* já saiu */ } }
  }
}

// Com shell no Windows, o Node só junta os argumentos com espaço: sem aspas, `Bash(git diff:*)` ou
// `C:\Program Files\...` chegam partidos.
export function aspasCmd(s) {
  const t = String(s);
  if (t && !/[\s"&|<>^()%!,;=]/.test(t)) return t;
  return `"${t.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

export function rodar({ bin = 'claude', args, prompt, cwd, timeoutSec }) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const [cmd, a] = win ? [[bin, ...args].map(aspasCmd).join(' '), []] : [bin, args];
    const child = spawn(cmd, a, {
      cwd,
      shell: win, // claude pode ser um .cmd no Windows
      windowsHide: true,
      detached: process.platform !== 'win32', // grupo próprio para matar a árvore no Linux/macOS
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let estourou = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const t = timeoutSec ? setTimeout(() => { estourou = true; matarArvore(child); }, timeoutSec * 1000) : null;
    child.on('error', (e) => { if (t) clearTimeout(t); resolve({ status: 1, stdout, stderr: `Falha ao iniciar ${bin}: ${e.message}` }); });
    child.on('close', (code) => {
      if (t) clearTimeout(t);
      resolve({ status: estourou ? 124 : code ?? 1, stdout, stderr: estourou ? `${stderr}\nTempo esgotado (${timeoutSec}s): sessão encerrada.` : stderr });
    });
    child.stdin.end(prompt);
  });
}

function parse(argv) {
  const o = { agente: null, arquivo: null, stdin: false, cwd: process.cwd(), timeout: 0, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--agente') o.agente = argv[++i];
    else if (a === '--prompt-arquivo') o.arquivo = argv[++i];
    else if (a === '--prompt-stdin') o.stdin = true;
    else if (a === '--cwd') o.cwd = path.resolve(argv[++i]);
    else if (a === '--timeout') o.timeout = Number(argv[++i]) || 0;
    else if (a === '--dry-run') o.dryRun = true;
  }
  return o;
}

async function main() {
  const o = parse(process.argv.slice(2));
  if (!o.agente || !AGENTES[o.agente] || (!o.arquivo && !o.stdin)) {
    console.error('Uso: node rodar-claude.mjs --agente <code-reviewer|visual-check|fix-task|execute-task> (--prompt-arquivo <f> | --prompt-stdin) [--cwd <dir>] [--timeout <seg>] [--dry-run]');
    process.exit(2);
  }
  const prompt = o.arquivo ? fs.readFileSync(o.arquivo, 'utf8') : fs.readFileSync(0, 'utf8');
  const args = buildClaudeArgs(o.agente);
  if (o.dryRun) {
    console.log(JSON.stringify({ agente: o.agente, cwd: o.cwd, bin: 'claude', args, promptBytes: prompt.length, timeout: o.timeout }, null, 2));
    return;
  }
  const r = await rodar({ args, prompt, cwd: o.cwd, timeoutSec: o.timeout });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0 && r.stderr) console.error(r.stderr.trim());
  process.exit(r.status);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
