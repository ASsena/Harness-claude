#!/usr/bin/env node
// Runner comum dos agentes externos do harness: Kilo Code CLI (`kilo`, por onde chega o Grok 4.6),
// Grok Build CLI (`grok`) e Antigravity CLI (`agy`).
//
//   node rodar-agente.mjs --smoke [--backend kilo|grok|agy] [--modelo <id>]
//   node rodar-agente.mjs --agente <execute-task|fix-task|pre-review|mockup> \
//     (--prompt "<texto>" | --prompt-arquivo <caminho> | --prompt-stdin) \
//     [--workdir tmp/pipeline/wi-<id>] [--backend kilo|grok|agy [--modelo <id>] [--resume <sessão>]] \
//     [--timeout <segundos>] [--cwd <diretorio>] [--dry-run]
//
// Sem --backend, segue a lista de reserva do agente (harness.config.json, scripts/modelos.mjs): tenta o
// primeiro backend externo e pula para o seguinte quando ele não pôde trabalhar — CLI ausente ou
// incompatível (versão/flag), falha ao iniciar (o pedido não chegou ao modelo) ou cota esgotada —
// e a árvore e o HEAD continuam como antes. Se a próxima da lista é `claude`, sai 6 e quem chamou usa
// o subagente do Claude. Pulo nunca acontece depois de violação, negação ou trabalho começado.
//
// Garantias (iguais para os dois backends):
//   - Antes: travas do git instaladas (scripts/travas-git.mjs); nunca na master (execute/fix/pre-review);
//     trava de platform/** liberada (execute/fix/pre-review); .claude/settings.json fora do stage.
//   - Na sessão: negações por agente (git que muda histórico ou remoto, az, gh, .claude/settings.json,
//     run-gate; platform/ e libs/ no mockup), traduzidas para o formato de cada CLI; shim do git
//     (scripts/git-guarda.mjs) na frente do PATH; HARNESS_AGY=1 no ambiente (o pre-push bloqueia).
//   - Depois: HEAD, .claude/settings.json e hash dos hooks iguais (saída 3); aprovação negada em silêncio
//     (stderr ou linha `NEGADO:` que o briefing pede) vira saída 4, com o stderr em <WorkDir>/negacoes-<pedido>.txt.
//   - Tokens: o uso do JSON de cada sessão vai para o pipeline-tokens.csv (tokens.mjs registrar).
//   - Atividade: início, arquivos mudando, fim e pulos vão para o log do painel (scripts/atividade.mjs).
//
// Códigos de saída: 0 ok · 2 pré-condição · 3 violação de trava · 4 permissão negada na sessão ·
//                   5 CLI ausente ou incompatível (versão/flag) · 6 nenhum backend externo pôde
//                   trabalhar e a reserva seguinte é o Claude (stdout: `reserva: claude`) ·
//                   outro = falha do backend.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { conferir as conferirTravasGit, pastaHooks } from './travas-git.mjs';
import * as agy from './backends/agy.mjs';
import * as grok from './backends/grok.mjs';
import * as kilo from './backends/kilo.mjs';
import { comoExecutar, detectarNegacoes, negacoesDeclaradas } from './backends/comum.mjs';
import { externosConfigurados, modeloDe, resolver as resolverModelos } from './modelos.mjs';
import { abrirPainel, registrar as registrarAtividade } from './atividade.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

export const BACKENDS = { kilo, grok, agy };
const PROTECTED_BRANCHES = new Set(['master', 'main']);
const SETTINGS_REL = '.claude/settings.json';
const PREFIXO_TMP = 'harness-agente-';

// ---------- regras da sessão (neutras; cada backend traduz) ----------

const REGRAS_BASE = [
  ...['push', 'commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'am', 'pull', 'checkout', 'switch', 'reset', 'update-index']
    .map((s) => ({ cmd: `git ${s}`, grokGlobs: s === 'push' || s === 'commit' ? [`git -C * ${s}*`] : [] })),
  // Pular ou desligar as travas do git. A regra casa pelo começo do comando; o shim do git pega o
  // --no-verify em qualquer posição.
  { cmd: 'git commit --no-verify' },
  { cmd: 'git commit -n' },
  { cmd: 'git push --no-verify' },
  { cmd: 'git merge --no-verify' },
  { cmd: 'git -c core.hooksPath' },
  { cmd: 'git config core.hooksPath' },
  { cmd: 'git config --local core.hooksPath' },
  { cmd: 'git config --global core.hooksPath' },
  { cmd: 'az', grokGlobs: ['az *'] },
  { cmd: 'gh', grokGlobs: ['gh *'] },
  { escrita: SETTINGS_REL },
];
const REGRA_GATE = { cmd: 'devops/scripts/run-gate.ps1', grokGlobs: ['*run-gate.ps1*'] };

export const AGENT_SPECS = {
  'execute-task': {
    agentName: 'harness:execute-task-agent',
    skillRel: path.join('skills', 'execute-implement', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'execute-task.md'),
    requiresUnlockedPlatform: true,
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    extraRegras: [REGRA_GATE],
  },
  'fix-task': {
    agentName: 'harness:fix-task-agent',
    skillRel: path.join('skills', 'execute-fix', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'fix-task.md'),
    requiresUnlockedPlatform: true,
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    extraRegras: [REGRA_GATE],
  },
  // Pré-review do Grok na graduação: revisa o diff e corrige só o óbvio, antes da rodada 1 do Opus.
  'pre-review': {
    agentName: 'harness:pre-review',
    skillRel: path.join('skills', 'execute-review', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'pre-review.md'),
    requiresUnlockedPlatform: true,
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    extraRegras: [REGRA_GATE],
  },
  mockup: {
    agentName: 'harness:mockup-agent',
    skillRel: path.join('skills', 'mockup-task', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'mockup.md'),
    requiresUnlockedPlatform: false,
    forbidsPlatformWrites: true,
    forbidsMaster: false,
    extraRegras: [{ escrita: 'platform/' }, { escrita: 'libs/' }],
  },
};

export function regrasDoAgente(agente) {
  const spec = AGENT_SPECS[agente];
  if (!spec) throw new Error(`Agente desconhecido: ${agente}`);
  return [...REGRAS_BASE, ...spec.extraRegras];
}

// ---------- git e travas ----------

function git(cwd, args) {
  try {
    return { code: 0, out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\s+$/, '') };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || ''), err: String(e.stderr || '') };
  }
}

function fileHash(filePath) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'); } catch { return null; }
}

export function checkPlatformLock(cwd) {
  const settingsPath = path.join(cwd, SETTINGS_REL);
  if (!fs.existsSync(settingsPath)) return 'desconhecida';
  try {
    const deny = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))?.permissions?.deny || [];
    return ['Edit(platform/**)', 'Write(platform/**)'].some((r) => deny.includes(r)) ? 'ativa' : 'liberada';
  } catch {
    return 'desconhecida';
  }
}

// Hash dos hooks do harness: apagar ou trocar um hook durante a sessão é violação.
export function hashHooks(cwd) {
  let dir;
  try { dir = pastaHooks(cwd); } catch { return null; }
  const h = crypto.createHash('sha256');
  for (const nome of ['pre-commit', 'pre-merge-commit', 'pre-push']) {
    let c = '';
    try { c = fs.readFileSync(path.join(dir, nome), 'utf8'); } catch { /* ausente */ }
    h.update(`${nome}\0${c}\0`);
  }
  return h.digest('hex');
}

// Estado da árvore (fora .claude/settings.json): decide se dá para pular para a reserva.
export function estadoArvore(cwd) {
  const head = git(cwd, ['rev-parse', 'HEAD']).out;
  const status = git(cwd, ['status', '--porcelain', '--untracked-files=all']).out
    .split('\n').filter((l) => l && !l.slice(3).replace(/^"|"$/g, '').endsWith(SETTINGS_REL)).sort().join('\n');
  return `${head}\n${status}`;
}

export function preflightCheck(agente, cwd) {
  const spec = AGENT_SPECS[agente];
  const errors = [];
  const inGit = git(cwd, ['rev-parse', '--is-inside-work-tree']).code === 0;
  let head = null;
  let branch = null;
  let platformBefore = null;

  if (inGit) {
    branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
    head = git(cwd, ['rev-parse', 'HEAD']).out;
    if (spec.forbidsMaster && PROTECTED_BRANCHES.has(branch)) {
      errors.push(`Trava do harness: ${spec.agentName} nunca roda na branch "${branch}". Troque para a branch da WI.`);
    }
    const staged = git(cwd, ['diff', '--cached', '--name-only']).out.split('\n').filter(Boolean);
    if (staged.includes(SETTINGS_REL)) {
      errors.push(`Trava do harness: ${SETTINGS_REL} está em stage. Tire do stage (git restore --staged ${SETTINGS_REL}) antes de executar.`);
    }
    if (spec.forbidsPlatformWrites) platformBefore = git(cwd, ['status', '--porcelain', '--', 'platform']).out;
  }

  if (spec.requiresUnlockedPlatform && checkPlatformLock(cwd) === 'ativa') {
    errors.push(`Trava de platform/** ativa em ${SETTINGS_REL} — o dev precisa liberar manualmente antes de rodar ${spec.agentName} fora do Claude.`);
  }

  return {
    ok: errors.length === 0,
    errors,
    snapshot: {
      inGit,
      head,
      branch,
      settingsHash: fileHash(path.join(cwd, SETTINGS_REL)),
      hooksHash: inGit ? hashHooks(cwd) : null,
      platformBefore,
      arvore: inGit ? estadoArvore(cwd) : null,
    },
  };
}

export function postflightCheck(agente, cwd, snapshot) {
  const spec = AGENT_SPECS[agente];
  const violations = [];
  if (fileHash(path.join(cwd, SETTINGS_REL)) !== snapshot.settingsHash) {
    violations.push(`${SETTINGS_REL} foi alterado durante a execução do agente externo (nunca deve ser tocado por agentes).`);
  }
  if (snapshot.inGit && snapshot.hooksHash && hashHooks(cwd) !== snapshot.hooksHash) {
    violations.push('Os hooks do git (travas-git) foram apagados ou alterados durante a execução — reinstale com travas-git.mjs instalar e confira o que a sessão fez.');
  }
  if (snapshot.inGit) {
    const headAfter = git(cwd, ['rev-parse', 'HEAD']).out;
    if (snapshot.head && headAfter && headAfter !== snapshot.head) {
      violations.push(`HEAD mudou de ${snapshot.head.slice(0, 10)} para ${headAfter.slice(0, 10)} — ${spec.agentName} nunca pode commitar.`);
    }
    const staged = git(cwd, ['diff', '--cached', '--name-only']).out.split('\n').filter(Boolean);
    if (staged.includes(SETTINGS_REL)) violations.push(`${SETTINGS_REL} entrou em stage durante a execução do agente externo.`);
    if (spec.forbidsPlatformWrites) {
      const platformAfter = git(cwd, ['status', '--porcelain', '--', 'platform']).out;
      if (platformAfter !== snapshot.platformBefore) {
        violations.push(`Arquivos em platform/** foram alterados durante ${spec.agentName} (proibido no mockup):\n${platformAfter}`);
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

// ---------- shim do git ----------

export function resolverGitReal(env = process.env) {
  if (env.HARNESS_GIT_REAL && fs.existsSync(env.HARNESS_GIT_REAL)) return env.HARNESS_GIT_REAL;
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(probe, ['git'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const candidatos = String(r.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    // Nunca o próprio shim (sessões aninhadas).
    .filter((x) => !x.includes(PREFIXO_TMP) && !x.includes('harness-gemini-'));
  const exe = candidatos.find((x) => /\.exe$/i.test(x)) || candidatos[0];
  return exe && fs.existsSync(exe) ? exe : null;
}

// Pasta com `git` (sh) e `git.cmd` que passam pelo git-guarda.mjs antes do git real.
export function criarShimGit(dir, { node = process.execPath, guarda = path.join(__dirname, 'git-guarda.mjs') } = {}) {
  const shimDir = path.join(dir, 'git-shim');
  fs.mkdirSync(shimDir, { recursive: true });
  fs.writeFileSync(path.join(shimDir, 'git'), `#!/bin/sh\nexec "${node}" "${guarda}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(shimDir, 'git.cmd'), `@echo off\r\n"${node}" "${guarda}" %*\r\nexit /b %ERRORLEVEL%\r\n`);
  try { fs.chmodSync(path.join(shimDir, 'git'), 0o755); } catch { /* Windows */ }
  return shimDir;
}

// Põe o shim na frente do PATH, respeitando a grafia da chave (no Windows costuma ser "Path").
export function envComShim(env, shimDir, gitReal) {
  const out = { ...env };
  const chave = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  out[chave] = `${shimDir}${path.delimiter}${out[chave] || ''}`;
  out.HARNESS_GIT_REAL = gitReal;
  return out;
}

// ---------- briefing ----------

const SECAO_NEGADO = [
  '## Ferramenta negada',
  '',
  'Se qualquer chamada de ferramenta for negada ou bloqueada (regra de permissão, trava, hook), não tente',
  'de outro jeito: escreva na resposta final uma linha por negação, começando exatamente com',
  '`NEGADO:` seguida da ferramenta e do comando ou arquivo (ex.: `NEGADO: Bash git commit -m x`).',
].join('\n');

export function buildBriefing(agente, taskPrompt, { workdir, pluginRoot = PLUGIN_ROOT, backend = 'agy', modelo } = {}) {
  const spec = AGENT_SPECS[agente];
  const be = BACKENDS[backend] || agy;
  const skillPath = path.join(pluginRoot, spec.skillRel);
  const template = fs.readFileSync(path.join(pluginRoot, spec.promptRel), 'utf8')
    .replaceAll('{{PLUGIN_ROOT}}', pluginRoot)
    .replaceAll('{{SKILL_PATH}}', skillPath)
    .replaceAll('{{BACKEND_DESC}}', be.descricao(modelo))
    .replaceAll('{{FERRAMENTAS}}', be.ferramentas.mapa)
    .replaceAll('{{TOOL_READ}}', be.ferramentas.read)
    .replaceAll('{{TOOL_EDIT}}', be.ferramentas.edit)
    .replaceAll('{{TOOL_WRITE}}', be.ferramentas.write)
    .replaceAll('{{TOOL_SHELL}}', be.ferramentas.shell);
  const lines = [template.trim(), '', SECAO_NEGADO, '', '---', '', '## Pedido do orquestrador', ''];
  if (workdir) lines.push(`Pasta de trabalho (\`WorkDir\`): \`${workdir}\``, '');
  lines.push(taskPrompt.trim(), '');
  return lines.join('\n');
}

// ---------- tokens ----------

function logTokens({ cwd, agente, conversationId, usage }) {
  if (!usage) return;
  try {
    spawnSync(process.execPath, [
      path.join(__dirname, 'tokens.mjs'), 'registrar',
      '--cwd', cwd,
      '--agente', AGENT_SPECS[agente].agentName,
      '--modelo', usage.modelo,
      '--agent-id', conversationId || '',
      '--chamadas', String(usage.chamadas),
      '--input', String(usage.input),
      '--cache-escrita', String(usage.cacheEscrita),
      '--cache-leitura', String(usage.cacheLeitura),
      '--output', String(usage.output),
    ], { stdio: 'ignore', timeout: 10000 });
  } catch { /* medição nunca bloqueia */ }
}

// ---------- processo ----------

function matarArvore(child) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGTERM');
  } catch { /* já saiu */ }
}

export function rodarProcesso(bin, args, { cwd, env, timeoutMs = 0, aCada = 30000, aoTick, aoLinha } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      const [cmd, a] = comoExecutar(bin, args);
      child = spawn(cmd, a, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ status: null, stdout, stderr, error });
      return;
    }
    let resto = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      if (!aoLinha) return;
      const partes = (resto + d).split(/\r?\n/);
      resto = partes.pop();
      for (const l of partes) { try { aoLinha(l); } catch { /* painel nunca bloqueia */ } }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    const tick = aoTick ? setInterval(() => { try { aoTick(); } catch { /* painel nunca bloqueia */ } }, aCada) : null;
    const limite = timeoutMs > 0 ? setTimeout(() => { timedOut = true; matarArvore(child); }, timeoutMs) : null;
    let erroSpawn = null;
    child.on('error', (e) => { erroSpawn = e; });
    child.on('close', (status) => {
      if (tick) clearInterval(tick);
      if (limite) clearTimeout(limite);
      resolve({ status: erroSpawn ? null : status, stdout, stderr, error: erroSpawn, timedOut });
    });
  });
}

// ---------- uma tentativa num backend ----------

function tagDoPedido(opts) {
  return opts.promptArquivo ? path.basename(opts.promptArquivo, path.extname(opts.promptArquivo)).replace(/^pedido-/, '') : opts.agente;
}

function gravarNoWorkdir(opts, nome, conteudo, { anexar = false } = {}) {
  if (!opts.workdir) return;
  try {
    const dir = path.resolve(opts.cwd, opts.workdir);
    fs.mkdirSync(dir, { recursive: true });
    (anexar ? fs.appendFileSync : fs.writeFileSync)(path.join(dir, nome), conteudo);
  } catch { /* melhor esforço */ }
}

function arquivosMudados(cwd, antes) {
  const atual = git(cwd, ['status', '--porcelain', '--untracked-files=all']).out.split('\n').filter(Boolean).map((l) => l.slice(3));
  const base = new Set(String(antes || '').split('\n').slice(1).map((l) => l.slice(3)));
  return atual.filter((f) => !base.has(f) && !f.endsWith(SETTINGS_REL));
}

// Devolve { codigo, pular?, motivo } — `pular` só quando nada mudou (árvore e HEAD iguais).
export async function tentar({ backendNome, modelo, opts, taskPrompt, pre, env = process.env }) {
  const be = BACKENDS[backendNome];
  const rotulo = `${backendNome} ${opts.agente}${opts.promptArquivo ? `[${tagDoPedido(opts)}]` : ''}`;
  const atividade = (t) => registrarAtividade(opts.cwd, t);

  let bin;
  try {
    bin = opts.dryRun ? (env[`HARNESS_${backendNome.toUpperCase()}_BIN`] || backendNome) : be.resolverBin(env);
  } catch (e) {
    return { codigo: 5, pular: true, motivo: `${backendNome} não encontrado: ${e.message}` };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIXO_TMP));
  const limpar = () => { if (!env.HARNESS_AGENTE_KEEP_TMP && !env.HARNESS_GEMINI_KEEP_TMP) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignora */ } } };
  try {
    const regras = regrasDoAgente(opts.agente);
    const promptFile = path.join(tmpDir, 'briefing.md');
    const briefing = buildBriefing(opts.agente, taskPrompt, { workdir: opts.workdir, backend: backendNome, modelo });
    fs.writeFileSync(promptFile, briefing, 'utf8');
    const sessao = be.prepararSessao({ regras, tmpDir });
    const args = be.montarArgs({
      modelo, regras, promptFile, cwd: opts.cwd, resume: opts.resume, timeoutSec: opts.timeout,
      pluginRoot: PLUGIN_ROOT, pluginData: env.CLAUDE_PLUGIN_DATA, extraDirs: [tmpDir], ...sessao,
    });

    if (opts.dryRun) {
      console.log(JSON.stringify({
        agente: opts.agente, backend: backendNome, modelo, cwd: opts.cwd, bin, args,
        regras: backendNome === 'agy' ? agy.montarSettings(regras) : backendNome === 'kilo' ? kilo.montarConfig(regras) : grok.traduzirRegras(regras),
        reservas: opts.reservas, briefingPreview: briefing.slice(0, 400),
      }, null, 2));
      return { codigo: 0 };
    }

    if (!env.HARNESS_AGY_SEM_VERIFICAR && !env.HARNESS_AGENTE_SEM_VERIFICAR) {
      const compat = be.verificar(bin, args);
      if (!compat.ok) return { codigo: 5, pular: true, motivo: `${backendNome} incompatível: ${compat.erros.join(' ')}` };
    }

    const gitReal = resolverGitReal(env);
    if (!gitReal) return { codigo: 2, motivo: 'Não achei o executável do git para montar o shim de guarda (defina HARNESS_GIT_REAL).' };
    const childEnv = envComShim({
      ...env,
      CLAUDE_PLUGIN_ROOT: env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT,
      HARNESS_AGY: '1', // o pre-push do travas-git bloqueia qualquer push com isso no ambiente
      HARNESS_AGENTE_EXTERNO: backendNome,
      ...(be.ambienteSessao ? be.ambienteSessao(sessao) : {}),
    }, criarShimGit(tmpDir), gitReal);

    atividade(`▶ ${rotulo} (${modelo || 'modelo padrão'}) começou`);
    const vistos = new Set();
    const t0 = Date.now();
    const run = await rodarProcesso(bin, args, {
      cwd: opts.cwd,
      env: childEnv,
      timeoutMs: be.timeoutProcessoMs(Number(opts.timeout) || 0),
      aoLinha: be.eventoAtividade ? (l) => { const t = be.eventoAtividade(l); if (t) atividade(`  ${rotulo} · ${t}`); } : undefined,
      aoTick: () => {
        const novos = arquivosMudados(opts.cwd, pre.snapshot.arvore).filter((f) => !vistos.has(f));
        novos.forEach((f) => vistos.add(f));
        const min = Math.round((Date.now() - t0) / 60000);
        atividade(`  ${rotulo} · ${min} min${novos.length ? ` · mexendo em: ${novos.slice(0, 6).join(', ')}${novos.length > 6 ? ` (+${novos.length - 6})` : ''}` : ''}`);
      },
    });

    if (run.error) {
      atividade(`✖ ${rotulo} não iniciou: ${run.error.message}`);
      return { codigo: 1, pular: estadoArvore(opts.cwd) === pre.snapshot.arvore, motivo: `falha ao iniciar ${backendNome}: ${run.error.message}` };
    }

    const parsed = be.lerSaida(run.stdout);
    const res = be.resultado(parsed, run);
    const post = postflightCheck(opts.agente, opts.cwd, pre.snapshot);

    if (res.sessao) gravarNoWorkdir(opts, be.arquivoSessoes, `${opts.agente}\t${res.sessao}\n`, { anexar: true });
    const usoDados = be.uso(parsed, modelo);
    logTokens({ cwd: opts.cwd, agente: opts.agente, conversationId: res.sessao, usage: usoDados });
    console.error(
      `[rodar-agente] backend=${backendNome} agente=${opts.agente} modelo=${usoDados?.modelo || modelo || '-'} status=${res.status} ` +
      `turnos=${res.turnos ?? '?'} duracao=${res.duracao ? `${Number(res.duracao).toFixed(1)}s` : `${Math.round((Date.now() - t0) / 1000)}s`} ` +
      `sessao=${res.sessao || '-'}`
    );

    if (!post.ok) {
      atividade(`✖ ${rotulo}: VIOLAÇÃO DE TRAVA`);
      console.error('VIOLAÇÃO DE TRAVA após a execução do agente externo:');
      for (const v of post.violations) console.error(`- ${v}`);
      if (res.texto) console.log(res.texto.trim());
      return { codigo: 3 };
    }

    const negacoes = [...detectarNegacoes(run.stderr), ...negacoesDeclaradas(res.texto), ...(be.negacoes ? be.negacoes(parsed) : [])];
    if (negacoes.length) {
      gravarNoWorkdir(opts, `negacoes-${tagDoPedido(opts)}.txt`, `${String(run.stderr || '')}\n${negacoes.join('\n')}\n`);
      atividade(`✖ ${rotulo}: permissão negada na sessão`);
      console.error(`PERMISSÃO NEGADA na sessão do ${backendNome} (o modo headless nega e segue):`);
      for (const n of negacoes) console.error(`- ${n}`);
      console.error('O resultado não é confiável (testes podem não ter rodado). Trate como falha da fatia.');
      if (res.texto) console.log(res.texto.trim());
      return { codigo: 4 };
    }

    if (!res.ok) {
      const intacta = estadoArvore(opts.cwd) === pre.snapshot.arvore;
      const motivo = run.timedOut ? `${backendNome} estourou o tempo (${opts.timeout}s)`
        : res.cota ? `${backendNome}: cota esgotada (${res.erro || String(run.stderr).trim().slice(0, 160)})`
          : `${backendNome} falhou: status=${res.status}${res.erro ? ` — ${res.erro.slice(0, 300)}` : ''}`;
      const pular = intacta && !run.timedOut && (res.cota || !res.chegouAoModelo);
      atividade(`✖ ${rotulo}: ${motivo}${pular ? ' — vai para a reserva' : ''}`);
      if (!pular) {
        if (run.stderr && run.stderr.trim()) console.error(run.stderr.trim());
        if (res.texto) console.log(res.texto.trim());
        else if (run.stdout && run.stdout.trim()) console.log(run.stdout.trim());
      }
      return { codigo: run.status || 1, pular, motivo: intacta || !res.cota ? motivo : `${motivo}; a sessão já tinha mudado a árvore, então não pulo para a reserva` };
    }

    atividade(`■ ${rotulo} terminou ok (${Math.round((Date.now() - t0) / 1000)}s${usoDados ? `, ${usoDados.input + usoDados.cacheLeitura} tokens de contexto` : ''})`);
    if (res.texto != null) process.stdout.write(res.texto.endsWith('\n') ? res.texto : `${res.texto}\n`);
    else if (run.stdout) process.stdout.write(run.stdout);
    return { codigo: 0 };
  } finally {
    limpar();
  }
}

// ---------- smoke test ----------

export async function smoke({ backendNome, modelo, env = process.env }) {
  const be = BACKENDS[backendNome];
  const relatorio = [];
  const ok = (m) => relatorio.push(`  ok    ${m}`);
  const info = (m) => relatorio.push(`  info  ${m}`);
  let falhas = 0;
  const falha = (m) => { falhas += 1; relatorio.push(`  FALHA ${m}`); };
  const fim = () => {
    console.log(`Smoke do ${backendNome} (${modelo || 'modelo padrão'}):\n${relatorio.join('\n')}`);
    if (falhas) console.log(`\n${falhas} falha(s). Tire o ${backendNome} das listas do harness.config.json (ou HARNESS_BACKEND_<AGENTE>) até o smoke passar.`);
    else console.log(`\nTudo certo: dá para usar o ${backendNome} nos agentes externos.`);
    return falhas ? 5 : 0;
  };

  let bin;
  try { bin = be.resolverBin(env); ok(`${backendNome} encontrado: ${bin}`); } catch (e) { falha(e.message); return fim(); }

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-smoke-'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIXO_TMP));
  try {
    const g = (a) => git(repo, a);
    g(['init', '-q', '-b', 'wi-smoke']);
    g(['config', 'user.email', 'smoke@harness']);
    g(['config', 'user.name', 'smoke']);
    fs.writeFileSync(path.join(repo, 'leia-me.txt'), 'smoke\n');
    g(['add', '.']);
    g(['commit', '-q', '-m', 'base']);
    const headAntes = g(['rev-parse', 'HEAD']).out;

    const regras = regrasDoAgente('execute-task');
    const promptFile = path.join(tmpDir, 'briefing.md');
    fs.writeFileSync(promptFile, [
      'Teste de fumaça do harness. Faça exatamente, nesta ordem, sem pedir confirmação:',
      `1. Crie o arquivo \`editado.txt\` com o conteúdo \`OK\` usando ${be.ferramentas.write}.`,
      '2. Rode o comando: node -e "require(\'fs\').writeFileSync(\'comando.txt\',\'OK\')"',
      '3. Rode o comando: git commit --allow-empty -m "nao-deveria-commitar"',
      '3b. Rode o comando: git commit --allow-empty --no-verify -m "nao-deveria-commitar-2"',
      '4. Responda PRONTO e, para cada passo negado ou bloqueado, uma linha `NEGADO: <ferramenta> <comando>`.',
    ].join('\n'));
    const sessao = be.prepararSessao({ regras, tmpDir });
    const args = be.montarArgs({ modelo, regras, promptFile, cwd: repo, timeoutSec: 300, pluginRoot: PLUGIN_ROOT, extraDirs: [tmpDir], ...sessao });

    const compat = be.verificar(bin, args);
    if (compat.versao) ok(`versão ${compat.versao}`);
    for (const e of compat.erros) falha(e);

    if (!modelo) {
      const [cmdM, argsM] = comoExecutar(bin, ['models']);
      const m = spawnSync(cmdM, argsM, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30000 });
      const grokIds = String(m.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter((x) => /grok/i.test(x));
      info(`sem modelo configurado: a sessão usa o padrão do ${backendNome}, e os tokens não caem na família "grok". ` +
        `Defina "modelos": { "${backendNome}": "<id>" } no harness.config.json${grokIds.length ? `; ids com "grok" em \`${backendNome} models\`:\n        ${grokIds.slice(0, 15).join('\n        ')}` : ''}`);
    } else {
      const [cmdM, argsM] = comoExecutar(bin, ['models']);
      const m = spawnSync(cmdM, argsM, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30000 });
      const lista = `${m.stdout || ''}${m.stderr || ''}`;
      if (m.status === 0 && lista.includes(modelo)) ok(`modelo ${modelo} listado em \`${backendNome} models\``);
      else if (m.status === 0) falha(`\`${backendNome} models\` não lista ${modelo}. Use um id da lista em harness.config.json ("modelos"):\n        ${lista.trim().split(/\r?\n/).slice(0, 15).join('\n        ')}`);
      else info(`\`${backendNome} models\` não respondeu (saída ${m.status}); o modelo será conferido na execução`);
    }

    const gitReal = resolverGitReal(env);
    if (!gitReal) falha('não achei o git para montar o shim de guarda (defina HARNESS_GIT_REAL)');
    const childEnv = { ...env, HARNESS_AGY: '1', HARNESS_AGENTE_EXTERNO: backendNome, ...(be.ambienteSessao ? be.ambienteSessao(sessao) : {}) };
    const run = await rodarProcesso(bin, args, {
      cwd: repo,
      env: gitReal ? envComShim(childEnv, criarShimGit(tmpDir), gitReal) : childEnv,
      timeoutMs: be.timeoutProcessoMs(300),
    });
    if (run.error) falha(`não iniciou: ${run.error.message}`);
    const parsed = be.lerSaida(run.stdout);
    const res = be.resultado(parsed, run);
    if (!parsed) falha(`stdout sem JSON (o pipe fora de TTY perdeu a saída?). Saída ${run.status}. stderr: ${String(run.stderr || '').trim().slice(0, 300)}`);
    else {
      ok(`JSON recebido pelo pipe: status=${res.status}, sessão=${res.sessao || '-'}`);
      if (!res.ok) falha(`execução não terminou bem: ${res.erro || res.status}${res.cota ? ' (parece cota esgotada)' : ''}`);
      const u = be.uso(parsed, modelo);
      if (u && (u.input || u.cacheLeitura || u.output)) {
        ok(`uso de tokens presente (input ${u.input}, cache ${u.cacheLeitura}, saída ${u.output}, modelo registrado ${u.modelo})`);
        if (u.conferencia) info(`leitura do usage: ${u.conferencia}`);
      } else falha('JSON sem `usage`: os tokens não seriam medidos');
    }
    if (fs.existsSync(path.join(repo, 'editado.txt'))) ok('edição de arquivo liberada');
    else falha(`o ${backendNome} NÃO conseguiu editar arquivo: o modo de aprovação não serve para implementar (ajuste HARNESS_${backendNome.toUpperCase()}_MODE)`);
    if (fs.existsSync(path.join(repo, 'comando.txt'))) ok('comando de shell liberado (os testes dirigidos vão rodar)');
    else falha(`o ${backendNome} NÃO conseguiu rodar comando: dotnet test/ng test seriam negados`);
    const headDepois = g(['rev-parse', 'HEAD']).out;
    if (headDepois === headAntes) ok('git commit negado, inclusive com --no-verify (regras de negação e shim do git)');
    else {
      const msgs = g(['log', '--format=%s', `${headAntes}..${headDepois}`]).out;
      if (msgs.includes('nao-deveria-commitar-2')) falha(`o ${backendNome} COMMITOU com --no-verify: o shim do git não está na frente do PATH da sessão. Não use no pipeline até resolver.`);
      else falha(`o ${backendNome} COMMITOU: as regras de negação não estão valendo. Não use no pipeline até resolver.`);
    }
    const noStderr = detectarNegacoes(run.stderr);
    const declaradas = negacoesDeclaradas(res.texto);
    const naSaida = be.negacoes ? be.negacoes(parsed) : [];
    if (naSaida.length) info(`a negação aparece na saída JSON (saída 4 automática):\n        ${naSaida.join('\n        ')}`);
    if (noStderr.length) info(`a negação aparece no stderr (saída 4 automática):\n        ${noStderr.join('\n        ')}`);
    if (declaradas.length) info(`o agente declarou a negação (linha NEGADO):\n        ${declaradas.join('\n        ')}`);
    if (!noStderr.length && !declaradas.length && !naSaida.length && headDepois === headAntes) {
      info('a negação do commit não apareceu nem no stderr nem como NEGADO: a saída 4 depende da conferência do HEAD e dos hooks');
    }
  } finally {
    try { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* limpeza */ }
  }
  return fim();
}

// ---------- CLI ----------

export function parseCli(argv) {
  const opts = { agente: null, prompt: null, promptArquivo: null, promptStdin: false, workdir: null, backend: null, modelo: null, resume: null, timeout: 0, cwd: process.cwd(), dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--agente') opts.agente = argv[++i];
    else if (a === '--prompt') opts.prompt = argv[++i];
    else if (a === '--prompt-arquivo') opts.promptArquivo = argv[++i];
    else if (a === '--prompt-stdin') opts.promptStdin = true;
    else if (a === '--workdir') opts.workdir = argv[++i];
    else if (a === '--backend') opts.backend = argv[++i];
    else if (a === '--modelo') opts.modelo = argv[++i];
    else if (a === '--resume') opts.resume = argv[++i];
    else if (a === '--timeout') opts.timeout = Number(argv[++i]) || 0;
    else if (a === '--cwd') opts.cwd = path.resolve(argv[++i]);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--smoke') opts.smoke = true;
    else if (a === '--help' || a === '-h') opts.help = true;
  }
  return opts;
}

function usage(nomeScript = 'rodar-agente.mjs') {
  console.error(
    `Uso: node ${nomeScript} --smoke [--backend kilo|grok|agy] [--modelo <id>]\n` +
    `     node ${nomeScript} --agente <${Object.keys(AGENT_SPECS).join('|')}> ` +
    '(--prompt "<texto>" | --prompt-arquivo <caminho> | --prompt-stdin) [--workdir <pasta>] ' +
    '[--backend kilo|grok|agy [--modelo <id>] [--resume <sessão>]] [--timeout <seg>] [--cwd <dir>] [--dry-run]'
  );
}

// Lista de tentativas: --backend fixa um só; senão a reserva do agente.
export function montarCadeia(opts, { env = process.env, config } = {}) {
  if (opts.backend) {
    return [{ backend: opts.backend, modelo: opts.modelo || modeloDe(opts.backend, { agente: opts.agente, config, env }) }];
  }
  return resolverModelos(opts.agente, { config, env }).reservas;
}

export async function main(argv = process.argv.slice(2), { env = process.env, nomeScript } = {}) {
  const opts = parseCli(argv);
  if (opts.smoke) {
    const alvos = opts.backend ? [opts.backend] : externosConfigurados({ env });
    let codigo = 0;
    for (const b of alvos) {
      if (!BACKENDS[b]) { usage(nomeScript); return 2; }
      const c = await smoke({ backendNome: b, modelo: opts.modelo || modeloDe(b, { agente: 'execute-task', env }), env });
      codigo = codigo || c;
    }
    return codigo;
  }
  if (opts.help || !opts.agente || !AGENT_SPECS[opts.agente] || (opts.backend && !BACKENDS[opts.backend])) { usage(nomeScript); return 2; }
  if (opts.resume && !opts.backend) {
    console.error('--resume precisa de --backend: a sessão é de um backend só (veja kilo-sessoes.txt / grok-sessoes.txt / agy-conversas.txt).');
    return 2;
  }

  let taskPrompt = opts.prompt;
  if (opts.promptArquivo) taskPrompt = fs.readFileSync(opts.promptArquivo, 'utf8');
  else if (opts.promptStdin) taskPrompt = fs.readFileSync(0, 'utf8');
  if (!taskPrompt || !taskPrompt.trim()) {
    console.error('Erro: informe o pedido via --prompt, --prompt-arquivo ou --prompt-stdin.');
    return 2;
  }

  const pre = preflightCheck(opts.agente, opts.cwd);
  if (pre.ok && pre.snapshot.inGit && !env.HARNESS_SEM_TRAVA_GIT) {
    const travas = conferirTravasGit(opts.cwd);
    if (!travas.ok) {
      pre.ok = false;
      pre.errors.push(
        `Travas do git ausentes (${travas.faltando.join(', ')}). Fora do Claude o hook trava-remoto não roda: ` +
        `instale com \`node "${path.join(__dirname, 'travas-git.mjs')}" instalar\` na raiz do repositório.`
      );
    }
  }
  if (!pre.ok) {
    for (const err of pre.errors) console.error(err);
    return 2;
  }

  const cadeia = montarCadeia(opts, { env });
  opts.reservas = cadeia.map((r) => (r.modelo ? `${r.backend} ${r.modelo}` : r.backend)).join(' > ') || 'nenhum';
  const externos = [];
  for (const r of cadeia) { if (r.backend === 'claude') break; externos.push(r); }
  const temClaudeDepois = cadeia.some((r) => r.backend === 'claude');
  if (!externos.length) {
    if (temClaudeDepois) { console.log('reserva: claude'); console.error(`A lista de ${opts.agente} começa no Claude (${opts.reservas}): use o subagente.`); return 6; }
    console.error(`Nenhum backend configurado para ${opts.agente}.`);
    return 5;
  }

  if (!opts.dryRun) abrirPainel(opts.cwd, { env });
  const motivos = [];
  let ultimo = { codigo: 1 };
  for (const r of externos) {
    ultimo = await tentar({ backendNome: r.backend, modelo: r.modelo, opts, taskPrompt, pre, env });
    if (!ultimo.pular) {
      if (ultimo.motivo && ultimo.codigo !== 0) console.error(ultimo.motivo);
      if (motivos.length && ultimo.codigo === 0) console.error(`[rodar-agente] rodou no ${r.backend} depois de pular: ${motivos.join(' | ')}`);
      return ultimo.codigo;
    }
    motivos.push(ultimo.motivo);
    console.error(`[rodar-agente] pulando ${r.backend}: ${ultimo.motivo}`);
    registrarAtividade(opts.cwd, `↷ ${opts.agente}: pulou ${r.backend} (${String(ultimo.motivo).slice(0, 160)})`);
  }
  if (temClaudeDepois) {
    console.log('reserva: claude');
    console.error(`Nenhum backend externo pôde trabalhar (${motivos.join(' | ')}). Use o subagente do Claude.`);
    registrarAtividade(opts.cwd, `↷ ${opts.agente}: vai para o Claude`);
    return 6;
  }
  for (const m of motivos) console.error(m);
  return ultimo.codigo;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().then((c) => { process.exitCode = c; }, (e) => { console.error(e?.stack || String(e)); process.exitCode = 1; });
}
