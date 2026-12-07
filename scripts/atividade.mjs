#!/usr/bin/env node
// Atividade dos agentes por worktree, para acompanhar no Orca (ou em qualquer terminal).
//
//   node atividade.mjs painel [--cwd <worktree>]          mostra o log e segue (Ctrl+C sai)
//   node atividade.mjs abrir-painel [--cwd <worktree>]    abre o painel num terminal do Orca, uma vez por worktree
//   node atividade.mjs hook                               PreToolUse (Task/Agent) e SubagentStop: lê o JSON no stdin
//   node atividade.mjs caminho [--cwd <worktree>]         imprime o caminho do log
//
// O log fica fora do repositório (~/.claude/brixbroker/atividade/<worktree>-<hash>.log), para nunca
// sujar a árvore. Quem escreve: o rodar-agente.mjs (cada sessão do grok/agy: início, arquivos que ela
// está mudando, fim, pulo de reserva) e o hook (subagentes do Claude, só com run do pipeline ativo).
// Abrir no Orca usa `orca terminal create --worktree path:<worktree> --command ...` (docs do Orca CLI);
// sem o Orca, ou com HARNESS_ORCA=0, não faz nada. Nada aqui bloqueia: todo erro é engolido.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const PAINEL_VALIDO_MS = 12 * 60 * 60 * 1000;

export function raizDe(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || path.resolve(cwd);
  } catch {
    return path.resolve(cwd);
  }
}

export function caminhoLog(cwd, { home = os.homedir() } = {}) {
  const raiz = raizDe(cwd);
  const norm = raiz.replace(/\\/g, '/').toLowerCase();
  const hash = crypto.createHash('sha1').update(norm).digest('hex').slice(0, 8);
  const nome = path.basename(raiz).replace(/[^\w.-]+/g, '_') || 'raiz';
  return path.join(home, '.claude', 'brixbroker', 'atividade', `${nome}-${hash}.log`);
}

export function linha(texto, quando = new Date()) {
  const hh = quando.toTimeString().slice(0, 8);
  return `${hh}  ${String(texto).replace(/[\r\n]+/g, ' ').trim()}\n`;
}

export function registrar(cwd, texto, opts = {}) {
  try {
    const arq = caminhoLog(cwd, opts);
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    fs.appendFileSync(arq, linha(texto));
  } catch { /* nunca bloqueia */ }
}

// ---------- hook dos subagentes do Claude ----------

export function textoDoHook(input) {
  const ev = input?.hook_event_name;
  if (ev === 'PreToolUse' && /^(Task|Agent)$/.test(input.tool_name || '')) {
    const t = input.tool_input || {};
    const tipo = t.subagent_type || 'subagente';
    const desc = t.description ? `: ${t.description}` : '';
    return `▶ claude ${tipo}${desc}${t.run_in_background ? ' (segundo plano)' : ''}`;
  }
  if (ev === 'SubagentStop') return `■ claude ${input.agent_type || 'subagente'} terminou`;
  return null;
}

async function hook() {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return; }
  let input; try { input = JSON.parse(raw); } catch { return; }
  const texto = textoDoHook(input);
  if (!texto) return;
  const cwd = input.cwd || process.cwd();
  // Fora do pipeline o hook não escreve nada (como o de tokens).
  try {
    const { findRun } = await import('./tokens.mjs');
    if (!findRun(cwd)) return;
  } catch { return; }
  registrar(cwd, texto);
}

// ---------- painel ----------

function painel(cwd) {
  const arq = caminhoLog(cwd);
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  if (!fs.existsSync(arq)) fs.writeFileSync(arq, '');
  process.stdout.write(`Atividade dos agentes — ${raizDe(cwd)}\n${arq}\n\n`);
  const inicio = fs.readFileSync(arq, 'utf8').split('\n').slice(-40).join('\n');
  process.stdout.write(inicio.endsWith('\n') || !inicio ? inicio : `${inicio}\n`);
  let pos = fs.statSync(arq).size;
  fs.watchFile(arq, { interval: 1000 }, (cur) => {
    if (cur.size < pos) pos = 0; // truncado
    if (cur.size === pos) return;
    const fd = fs.openSync(arq, 'r');
    const buf = Buffer.alloc(cur.size - pos);
    fs.readSync(fd, buf, 0, buf.length, pos);
    fs.closeSync(fd);
    pos = cur.size;
    process.stdout.write(buf.toString('utf8'));
  });
}

// ---------- Orca ----------

const q = (x) => (/[\s"]/.test(x) ? `"${String(x).replace(/"/g, '\\"')}"` : x);

export function comandoPainel(raiz, { node = process.execPath, script = __filename } = {}) {
  return [node, script, 'painel', '--cwd', raiz].map(q).join(' ');
}

export function argsOrca(raiz, opts) {
  return ['terminal', 'create', '--worktree', `path:${raiz}`, '--command', comandoPainel(raiz, opts), '--json'];
}

function binOrca() {
  const nomes = process.platform === 'linux' ? ['orca-ide', 'orca'] : ['orca'];
  const probe = process.platform === 'win32' ? 'where' : 'which';
  for (const n of nomes) {
    const r = spawnSync(probe, [n], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const achados = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (achados.length) return achados.find((x) => /\.exe$/i.test(x)) || achados[0];
  }
  return null;
}

export function abrirPainel(cwd, { env = process.env } = {}) {
  try {
    if (env.HARNESS_ORCA === '0') return { aberto: false, motivo: 'HARNESS_ORCA=0' };
    const raiz = raizDe(cwd);
    const marca = `${caminhoLog(cwd)}.painel`;
    try {
      if (Date.now() - fs.statSync(marca).mtimeMs < PAINEL_VALIDO_MS) return { aberto: false, motivo: 'já aberto' };
    } catch { /* sem marca */ }
    const bin = binOrca();
    if (!bin) return { aberto: false, motivo: 'orca fora do PATH' };
    // O Node só executa .cmd pelo shell, e aí as aspas são por nossa conta.
    const shell = /\.(cmd|bat)$/i.test(bin);
    const rodar = (args, timeout) => (shell
      ? spawnSync([q(bin), ...args.map(q)].join(' '), { encoding: 'utf8', timeout, windowsHide: true, shell: true })
      : spawnSync(bin, args, { encoding: 'utf8', timeout, windowsHide: true }));
    const st = rodar(['status', '--json'], 8000);
    if (st.status !== 0) return { aberto: false, motivo: 'orca status falhou (app fechado?)' };
    const r = rodar(argsOrca(raiz), 15000);
    if (r.status !== 0) return { aberto: false, motivo: `orca terminal create: ${String(r.stderr || r.stdout).trim().slice(0, 200)}` };
    fs.mkdirSync(path.dirname(marca), { recursive: true });
    fs.writeFileSync(marca, String(r.stdout || '').trim());
    return { aberto: true };
  } catch (e) {
    return { aberto: false, motivo: e.message };
  }
}

function argCwd() {
  const i = process.argv.indexOf('--cwd');
  return i !== -1 ? path.resolve(process.argv[i + 1]) : process.cwd();
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const acao = process.argv[2];
  if (acao === 'hook') {
    hook().catch(() => {}).finally(() => process.exit(0));
  } else if (acao === 'painel') {
    painel(argCwd());
  } else if (acao === 'abrir-painel') {
    const r = abrirPainel(argCwd());
    console.log(r.aberto ? 'Painel de atividade aberto no Orca.' : `Painel não aberto: ${r.motivo}. Acompanhe com: node "${__filename}" painel`);
  } else if (acao === 'caminho') {
    console.log(caminhoLog(argCwd()));
  } else {
    console.error('Uso: node atividade.mjs painel | abrir-painel | hook | caminho [--cwd <worktree>]');
    process.exit(2);
  }
}
