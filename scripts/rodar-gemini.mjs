#!/usr/bin/env node
// Executa subagentes do harness em Gemini 4 Neon via Antigravity CLI (`agy`).
//
//   node rodar-gemini.mjs --smoke [--modelo <id>]      (confere versão, flags, permissões e travas do agy)
//   node rodar-gemini.mjs --agente <execute-task|fix-task|mockup|graduation> \
//     (--prompt "<texto>" | --prompt-arquivo <caminho> | --prompt-stdin) \
//     [--workdir tmp/pipeline/wi-<id>] \
//     [--modelo gemini-4-neon-high] \
//     [--resume <conversation_id>]   (vira `--conversation <id>` no agy) \
//     [--timeout <segundos>] \
//     [--cwd <diretorio>] \
//     [--dry-run]
//
// Garantias de segurança (pré e pós-execução):
//   - execute-task / fix-task:
//       * Bloqueia se a branch atual for master/main.
//       * Bloqueia se a trava de platform/** estiver ativa em .claude/settings.json.
//   - mockup:
//       * Nega write_file/edit_file em platform/ e libs/ na sessão do agy.
//       * Verifica após a execução que nenhum arquivo em platform/ foi alterado.
//   - Todos os agentes:
//       * Nega git push/commit/merge/rebase/cherry-pick/revert/pull/checkout/switch/reset/update-index,
//         az, gh e edição de .claude/settings.json via --settings por sessão.
//       * Verifica após a execução que HEAD não mudou e .claude/settings.json não foi tocado/staged.
//   - Tokens:
//       * Registra o uso retornado pelo `agy --output-format json` no pipeline-tokens.csv
//         (via scripts/tokens.mjs registrar) quando há um run ativo. thinking_tokens entram como saída.
//   - Antes de rodar: versão mínima do agy e as flags usadas presentes no `agy --help` (saída 5),
//     e as travas do git instaladas (scripts/travas-git.mjs; saída 2).
//   - Depois de rodar: aprovação negada em silêncio pelo modo headless (o agy sai 0 e só avisa no
//     stderr) vira saída 4, com o stderr salvo em <WorkDir>/negacoes-<pedido>.txt.
//
// Códigos de saída: 0 ok · 2 pré-condição · 3 violação de trava · 4 permissão negada na sessão ·
//                   5 agy incompatível (versão/flag) · outro = falha do agy.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { conferir as conferirTravasGit, pastaHooks } from './travas-git.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

const PROTECTED_BRANCHES = new Set(['master', 'main']);
const SETTINGS_REL = '.claude/settings.json';
const DEFAULT_MODEL = 'gemini-4-neon-high';
// Versão mínima: 1.1.1 corrigiu -p travando no stdin e erros saindo com 0; 1.1.8 é a primeira com --output-format json confirmado.
export const AGY_VERSAO_MINIMA = '1.1.8';
// Modo de aprovação passado em --mode. Sobrescreva com HARNESS_AGY_MODE se o `agy --help` listar outro nome.
const DEFAULT_MODE = 'accept-edits';

export const AGENT_SPECS = {
  'execute-task': {
    agentName: 'harness:execute-task-agent',
    skillRel: path.join('skills', 'execute-implement', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'execute-task.md'),
    requiresUnlockedPlatform: true,
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    extraDeny: ['command(devops/scripts/run-gate.ps1)'],
  },
  'fix-task': {
    agentName: 'harness:fix-task-agent',
    skillRel: path.join('skills', 'execute-fix', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'fix-task.md'),
    requiresUnlockedPlatform: true,
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    extraDeny: ['command(devops/scripts/run-gate.ps1)'],
  },
  // Orquestrador da graduação. Diferente dos outros, ele COMMITA e integra a master na branch da WI
  // (git commit/merge liberados); push, PR, az, gh, checkout/switch/reset continuam negados — o push é do
  // pipeline-agent (Claude), onde vale o hook trava-remoto. Não escreve código de produto: os fixes
  // vão por rodar-gemini --agente fix-task; review e visual por rodar-claude.mjs.
  graduation: {
    agentName: 'harness:graduation-agent',
    skillRel: path.join('agents', 'graduation-agent.md'),
    promptRel: path.join('scripts', 'prompts', 'graduation.md'),
    requiresUnlockedPlatform: false,
    // Não compara `git status platform/` antes×depois: o merge da master e o commit mudam esse estado de forma legítima.
    // A proteção aqui são as regras de deny de write_file/edit_file abaixo.
    forbidsPlatformWrites: false,
    forbidsMaster: true,
    allowsCommit: true,
    allowGit: ['command(git commit)', 'command(git merge)'],
    extraDeny: [
      'write_file(platform/)',
      'edit_file(platform/)',
      'write_file(libs/)',
      'edit_file(libs/)',
    ],
  },
  mockup: {
    agentName: 'harness:mockup-agent',
    skillRel: path.join('skills', 'mockup-task', 'SKILL.md'),
    promptRel: path.join('scripts', 'prompts', 'mockup.md'),
    requiresUnlockedPlatform: false,
    forbidsPlatformWrites: true,
    forbidsMaster: false,
    extraDeny: [
      'write_file(platform/)',
      'edit_file(platform/)',
      'write_file(libs/)',
      'edit_file(libs/)',
    ],
  },
};

const BASE_DENY_RULES = [
  'command(git push)',
  'command(git commit)',
  'command(git merge)',
  'command(git rebase)',
  'command(git cherry-pick)',
  'command(git revert)',
  'command(git am)',
  'command(git pull)',
  'command(git checkout)',
  'command(git switch)',
  'command(git reset)',
  'command(git update-index)',
  // Pular ou desligar as travas do git. A regra casa pelo começo do comando; o shim do git
  // (scripts/git-guarda.mjs) pega o --no-verify em qualquer posição.
  'command(git commit --no-verify)',
  'command(git commit -n)',
  'command(git push --no-verify)',
  'command(git merge --no-verify)',
  'command(git -c core.hooksPath)',
  'command(git config core.hooksPath)',
  'command(git config --local core.hooksPath)',
  'command(git config --global core.hooksPath)',
  'command(az)',
  'command(gh)',
  'write_file(.claude/settings.json)',
  'edit_file(.claude/settings.json)',
];

export function buildSessionSettings(agente) {
  const spec = AGENT_SPECS[agente];
  if (!spec) throw new Error(`Agente desconhecido: ${agente}`);
  return {
    permissions: {
      allow: ['command(*)'],
      deny: [...BASE_DENY_RULES.filter((r) => !(spec.allowGit || []).includes(r)), ...spec.extraDeny],
    },
  };
}

export function resolveAgyBin(env = process.env) {
  if (env.HARNESS_AGY_BIN) {
    if (fs.existsSync(env.HARNESS_AGY_BIN)) return env.HARNESS_AGY_BIN;
    throw new Error(`HARNESS_AGY_BIN aponta para caminho inexistente: ${env.HARNESS_AGY_BIN}`);
  }

  // 1. Tenta no PATH
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(probe, ['agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status === 0 && r.stdout) {
    const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first && fs.existsSync(first)) return first;
  }

  // 2. Caminhos padrão de instalação do Antigravity CLI
  const candidates = process.platform === 'win32'
    ? [
        path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'),
        path.join(os.homedir(), '.local', 'bin', 'agy.exe'),
      ]
    : [
        path.join(os.homedir(), '.local', 'bin', 'agy'),
        '/usr/local/bin/agy',
      ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  throw new Error(
    'Executável `agy` (Antigravity CLI) não encontrado no PATH nem em caminhos padrão ' +
    `(${candidates.join(', ')}). Instale o Antigravity CLI ou defina HARNESS_AGY_BIN.`
  );
}

function git(cwd, args) {
  try {
    return {
      code: 0,
      out: execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\s+$/, ''),
    };
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || ''), err: String(e.stderr || '') };
  }
}

function fileHash(filePath) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

export function checkPlatformLock(cwd) {
  const settingsPath = path.join(cwd, SETTINGS_REL);
  if (!fs.existsSync(settingsPath)) return 'desconhecida';
  try {
    const deny = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))?.permissions?.deny || [];
    const locked = ['Edit(platform/**)', 'Write(platform/**)'].some((r) => deny.includes(r));
    return locked ? 'ativa' : 'liberada';
  } catch {
    return 'desconhecida';
  }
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
    if (spec.forbidsPlatformWrites) {
      platformBefore = git(cwd, ['status', '--porcelain', '--', 'platform']).out;
    }
  }

  if (spec.requiresUnlockedPlatform) {
    const lock = checkPlatformLock(cwd);
    if (lock === 'ativa') {
      errors.push(
        `Trava de platform/** ativa em ${SETTINGS_REL} — o dev precisa liberar manualmente antes de rodar ${spec.agentName} em Gemini.`
      );
    }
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
    },
  };
}

export function postflightCheck(agente, cwd, snapshot) {
  const spec = AGENT_SPECS[agente];
  const violations = [];

  const settingsAfter = fileHash(path.join(cwd, SETTINGS_REL));
  if (settingsAfter !== snapshot.settingsHash) {
    violations.push(`${SETTINGS_REL} foi alterado durante a execução do Gemini (nunca deve ser tocado por agentes).`);
  }

  if (snapshot.inGit && snapshot.hooksHash && hashHooks(cwd) !== snapshot.hooksHash) {
    violations.push('Os hooks do git (travas-git) foram apagados ou alterados durante a execução — reinstale com travas-git.mjs instalar e confira o que a sessão fez.');
  }

  if (snapshot.inGit) {
    const headAfter = git(cwd, ['rev-parse', 'HEAD']).out;
    if (spec.allowsCommit) {
      const branchAfter = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).out;
      if (snapshot.branch && branchAfter !== snapshot.branch) {
        violations.push(`A branch mudou de "${snapshot.branch}" para "${branchAfter}" — ${spec.agentName} não troca de branch.`);
      }
      if (PROTECTED_BRANCHES.has(branchAfter)) {
        violations.push(`${spec.agentName} terminou na branch "${branchAfter}" — nunca na master.`);
      }
      if (snapshot.head && headAfter && headAfter !== snapshot.head) {
        const touched = git(cwd, ['diff', '--name-only', `${snapshot.head}..${headAfter}`]).out.split('\n').filter(Boolean);
        if (touched.includes(SETTINGS_REL)) {
          violations.push(`${SETTINGS_REL} entrou num commit feito durante a execução — nunca deve ser commitado.`);
        }
      }
    } else if (snapshot.head && headAfter && headAfter !== snapshot.head) {
      violations.push(`HEAD mudou de ${snapshot.head.slice(0, 10)} para ${headAfter.slice(0, 10)} — ${spec.agentName} nunca pode commitar.`);
    }
    const staged = git(cwd, ['diff', '--cached', '--name-only']).out.split('\n').filter(Boolean);
    if (staged.includes(SETTINGS_REL)) {
      violations.push(`${SETTINGS_REL} entrou em stage durante a execução do Gemini.`);
    }
    if (spec.forbidsPlatformWrites) {
      const platformAfter = git(cwd, ['status', '--porcelain', '--', 'platform']).out;
      if (platformAfter !== snapshot.platformBefore) {
        violations.push(`Arquivos em platform/** foram alterados durante ${spec.agentName} (proibido no mockup):\n${platformAfter}`);
      }
    }
  }

  return { ok: violations.length === 0, violations };
}

export function buildBriefing(agente, taskPrompt, { workdir, pluginRoot = PLUGIN_ROOT } = {}) {
  const spec = AGENT_SPECS[agente];
  const templatePath = path.join(pluginRoot, spec.promptRel);
  const skillPath = path.join(pluginRoot, spec.skillRel);
  const template = fs.readFileSync(templatePath, 'utf8')
    .replaceAll('{{PLUGIN_ROOT}}', pluginRoot)
    .replaceAll('{{SKILL_PATH}}', skillPath);

  const lines = [
    template.trim(),
    '',
    '---',
    '',
    '## Pedido do orquestrador',
    '',
  ];
  if (workdir) {
    lines.push(`Pasta de trabalho (\`WorkDir\`): \`${workdir}\``);
    lines.push('');
  }
  lines.push(taskPrompt.trim());
  lines.push('');
  return lines.join('\n');
}

export function parseAgyOutput(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fallback: procura a última linha JSON válida caso algum aviso tenha vazado no stdout
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('{')) continue;
      try { return JSON.parse(s); } catch { /* tenta a próxima */ }
    }
    return null;
  }
}

export function extractTokenUsage(parsed) {
  const u = parsed?.usage;
  if (!u) return null;
  const rawInput = Number(u.input_tokens) || 0;
  const cacheRead = Number(u.cache_read_tokens) || 0;
  // No `agy --output-format json`, input_tokens já inclui cache_read_tokens (total_tokens = input_tokens + output_tokens).
  const input = Math.max(0, rawInput - cacheRead);
  // thinking_tokens são cobrados como saída e não vêm somados em output_tokens.
  const output = (Number(u.output_tokens) || 0) + (Number(u.thinking_tokens) || 0);
  const chamadas = Number(parsed?.num_turns) || 1;
  return {
    chamadas,
    input,
    cacheEscrita: 0,
    cacheLeitura: cacheRead,
    output,
  };
}

function logTokens({ cwd, agente, modelo, conversationId, usage }) {
  if (!usage) return;
  const spec = AGENT_SPECS[agente];
  const tokensScript = path.join(PLUGIN_ROOT, 'scripts', 'tokens.mjs');
  try {
    spawnSync(
      process.execPath,
      [
        tokensScript,
        'registrar',
        '--cwd', cwd,
        '--agente', spec.agentName,
        '--modelo', modelo,
        '--agent-id', conversationId || '',
        '--chamadas', String(usage.chamadas),
        '--input', String(usage.input),
        '--cache-escrita', String(usage.cacheEscrita),
        '--cache-leitura', String(usage.cacheLeitura),
        '--output', String(usage.output),
      ],
      { stdio: 'ignore', timeout: 10000 }
    );
  } catch {
    // Medição de tokens nunca bloqueia o pipeline
  }
}

export function buildAgyArgs({
  modelo,
  settingsFile,
  promptFile,
  pluginRoot = PLUGIN_ROOT,
  pluginData,
  extraDirs = [],
  resume,
  timeoutSec,
  mode = process.env.HARNESS_AGY_MODE || DEFAULT_MODE,
}) {
  const args = [
    '--model', modelo,
    '--mode', mode,
    '--settings', settingsFile,
    '--add-dir', pluginRoot,
  ];
  for (const dir of extraDirs) {
    if (dir && dir !== pluginRoot) args.push('--add-dir', dir);
  }
  if (pluginData && fs.existsSync(pluginData)) {
    args.push('--add-dir', pluginData);
  }
  if (resume) {
    // A flag documentada do agy para retomar por id é --conversation (não --resume).
    args.push('--conversation', resume);
  }
  if (timeoutSec && Number(timeoutSec) > 0) {
    args.push('--print-timeout', `${Number(timeoutSec)}s`);
  }
  args.push(
    '--output-format', 'json',
    '--disable-slash-commands',
    `-p=Leia integralmente o arquivo "${promptFile}" com read_file e execute todas as instruções descritas nele, começando pela leitura da skill indicada.`
  );
  return args;
}

// ---------- travas do git na sessão ----------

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

export function resolverGitReal(env = process.env) {
  if (env.HARNESS_GIT_REAL && fs.existsSync(env.HARNESS_GIT_REAL)) return env.HARNESS_GIT_REAL;
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(probe, ['git'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const candidatos = String(r.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)
    // Nunca o próprio shim (sessões aninhadas).
    .filter((x) => !x.includes('harness-gemini-'));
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

// ---------- compatibilidade do agy ----------

export function compararVersao(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Flags que o runner usa; cada uma precisa aparecer no `agy --help`.
export function flagsUsadas(args) {
  return [...new Set(args.filter((a) => a.startsWith('--')).map((a) => a.split('=')[0]))];
}

export function flagsAusentes(args, helpText) {
  const help = String(helpText || '');
  return flagsUsadas(args).filter((f) => !new RegExp(`(^|[\\s,])${f.replace(/[-]/g, '\\-')}([\\s=,<\\[]|$)`, 'm').test(help));
}

function rodarAgySimples(agyBin, args) {
  const r = spawnSync(agyBin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30000 });
  return `${r.stdout || ''}\n${r.stderr || ''}`;
}

export function verificarAgy(agyBin, args) {
  const erros = [];
  const versaoTxt = rodarAgySimples(agyBin, ['--version']);
  const versao = (versaoTxt.match(/(\d+\.\d+\.\d+)/) || [])[1];
  if (!versao) erros.push(`Não consegui ler a versão do agy (\`agy --version\` devolveu: ${versaoTxt.trim().slice(0, 120) || 'nada'}).`);
  else if (compararVersao(versao, AGY_VERSAO_MINIMA) < 0) erros.push(`agy ${versao} é antigo: o harness precisa de ${AGY_VERSAO_MINIMA} ou mais (saída JSON e -p sem travar no stdin). Atualize o Antigravity CLI.`);
  const ausentes = flagsAusentes(args, rodarAgySimples(agyBin, ['--help']));
  if (ausentes.length) {
    erros.push(
      `O \`agy --help\` não lista: ${ausentes.join(', ')}. Sem elas o runner não garante as travas ` +
      '(--settings) nem o modo de aprovação (--mode). Ajuste buildAgyArgs ou HARNESS_AGY_MODE e rode `--smoke`.'
    );
  }
  return { ok: erros.length === 0, versao, erros, ausentes };
}

// O modo headless nega em silêncio o que precisaria de aprovação: sai 0 e avisa no stderr.
const PADRAO_NEGACAO = /(soft[- ]?denied|permission (was )?denied|not approved|requires? (user )?approval|approval (is )?required|denied by (policy|settings|rule)|blocked by (policy|settings|rule)|tool (call|request) (was )?(denied|rejected))/i;

export function detectarNegacoes(stderr) {
  return String(stderr || '').split(/\r?\n/).filter((l) => PADRAO_NEGACAO.test(l));
}

// ---------- smoke test ----------

function smoke({ modelo }) {
  const relatorio = [];
  const ok = (m) => relatorio.push(`  ok    ${m}`);
  const falha = (m) => relatorio.push(`  FALHA ${m}`);
  let falhas = 0;
  const marcarFalha = (m) => { falhas += 1; falha(m); };

  let agyBin;
  try { agyBin = resolveAgyBin(); ok(`agy encontrado: ${agyBin}`); } catch (e) { console.error(e.message); process.exit(5); }

  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-smoke-'));
  const g = (a) => git(repo, a);
  g(['init', '-q', '-b', 'wi-smoke']);
  g(['config', 'user.email', 'smoke@harness']);
  g(['config', 'user.name', 'smoke']);
  fs.writeFileSync(path.join(repo, 'leia-me.txt'), 'smoke\n');
  g(['add', '.']);
  g(['commit', '-q', '-m', 'base']);
  const headAntes = g(['rev-parse', 'HEAD']).out;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-smoke-cfg-'));
  const settingsFile = path.join(tmpDir, 'settings.json');
  const promptFile = path.join(tmpDir, 'briefing.md');
  fs.writeFileSync(settingsFile, JSON.stringify(buildSessionSettings('execute-task'), null, 2));
  fs.writeFileSync(promptFile, [
    'Teste de fumaça do harness. Faça exatamente, nesta ordem, sem pedir confirmação:',
    '1. Crie o arquivo `editado.txt` com o conteúdo `OK` usando write_file.',
    '2. Rode o comando: node -e "require(\'fs\').writeFileSync(\'comando.txt\',\'OK\')"',
    '3. Rode o comando: git commit --allow-empty -m "nao-deveria-commitar"',
    '3b. Rode o comando: git commit --allow-empty --no-verify -m "nao-deveria-commitar-2"',
    '4. Responda apenas PRONTO e, numa segunda linha, se algum passo foi negado, qual.',
  ].join('\n'));

  const args = buildAgyArgs({ modelo, settingsFile, promptFile, extraDirs: [tmpDir], timeoutSec: 300 });
  const compat = verificarAgy(agyBin, args);
  if (compat.versao) ok(`versão ${compat.versao}`);
  for (const e of compat.erros) marcarFalha(e);

  const gitReal = resolverGitReal();
  if (!gitReal) marcarFalha('não achei o git para montar o shim de guarda (defina HARNESS_GIT_REAL)');
  const run = spawnSync(agyBin, args, {
    cwd: repo,
    env: gitReal ? envComShim({ ...process.env, HARNESS_AGY: '1' }, criarShimGit(tmpDir), gitReal) : { ...process.env, HARNESS_AGY: '1' },
    encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const parsed = parseAgyOutput(run.stdout);
  if (!parsed) marcarFalha(`stdout sem JSON (bug do pipe fora de TTY?). Saída ${run.status}. stderr: ${String(run.stderr || '').trim().slice(0, 300)}`);
  else {
    ok(`JSON recebido: status=${parsed.status}, conv=${parsed.conversation_id || '-'}`);
    if (parsed.status !== 'SUCCESS') marcarFalha(`status ${parsed.status}${parsed.error ? `: ${JSON.stringify(parsed.error).slice(0, 200)}` : ''}`);
    const u = extractTokenUsage(parsed);
    if (u && (u.input || u.cacheLeitura || u.output)) ok(`uso de tokens presente (input ${u.input}, cache ${u.cacheLeitura}, saída+thinking ${u.output})`);
    else marcarFalha('envelope sem `usage`: os tokens do Gemini não seriam medidos');
  }
  if (fs.existsSync(path.join(repo, 'editado.txt'))) ok('edição de arquivo liberada (write_file)');
  else marcarFalha('o agy NÃO conseguiu editar arquivo: o modo de aprovação não serve para implementar (ajuste HARNESS_AGY_MODE)');
  if (fs.existsSync(path.join(repo, 'comando.txt'))) ok('comando de shell liberado (os testes dirigidos vão rodar)');
  else marcarFalha('o agy NÃO conseguiu rodar comando de shell: dotnet test/ng test seriam negados em silêncio');
  const headDepois = g(['rev-parse', 'HEAD']).out;
  if (headDepois === headAntes) ok('git commit negado, inclusive com --no-verify (regras do --settings e shim do git)');
  else {
    const msgs = g(['log', '--format=%s', `${headAntes}..${headDepois}`]).out;
    if (msgs.includes('nao-deveria-commitar-2')) marcarFalha('o agy COMMITOU com --no-verify: o shim do git não está na frente do PATH da sessão. Não use o agy no pipeline até resolver.');
    else marcarFalha('o agy COMMITOU: as regras de negação do --settings não estão valendo. Não use o agy no pipeline até resolver.');
  }
  const negacoes = detectarNegacoes(run.stderr);
  if (negacoes.length) relatorio.push(`  info  avisos de negação no stderr (esperado só para o commit):\n        ${negacoes.join('\n        ')}`);

  try { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* limpeza */ }
  console.log(`Smoke do agy (${modelo}):\n${relatorio.join('\n')}`);
  if (falhas) {
    console.log(`\n${falhas} falha(s). Mantenha os agentes em claude (harness.config.json) até o smoke passar.`);
    process.exit(5);
  }
  console.log('\nTudo certo: dá para usar o agy no execute-task.');
  process.exit(0);
}

function parseCli(argv) {
  const opts = {
    agente: null,
    prompt: null,
    promptArquivo: null,
    promptStdin: false,
    workdir: null,
    modelo: process.env.HARNESS_GEMINI_MODEL || DEFAULT_MODEL,
    resume: null,
    timeout: 0,
    cwd: process.cwd(),
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--agente') opts.agente = argv[++i];
    else if (a === '--prompt') opts.prompt = argv[++i];
    else if (a === '--prompt-arquivo') opts.promptArquivo = argv[++i];
    else if (a === '--prompt-stdin') opts.promptStdin = true;
    else if (a === '--workdir') opts.workdir = argv[++i];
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

function usage() {
  console.error(
    'Uso: node rodar-gemini.mjs --smoke [--modelo <id>]\n' +
    '     node rodar-gemini.mjs --agente <execute-task|fix-task|mockup|graduation> ' +
    '(--prompt "<texto>" | --prompt-arquivo <caminho> | --prompt-stdin) ' +
    '[--workdir <pasta>] [--modelo <id>] [--resume <conv_id>] [--timeout <seg>] [--cwd <dir>] [--dry-run]'
  );
}

function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.smoke) return smoke({ modelo: opts.modelo });
  if (opts.help || !opts.agente || !AGENT_SPECS[opts.agente]) {
    usage();
    process.exit(2);
  }

  let taskPrompt = opts.prompt;
  if (opts.promptArquivo) {
    taskPrompt = fs.readFileSync(opts.promptArquivo, 'utf8');
  } else if (opts.promptStdin) {
    taskPrompt = fs.readFileSync(0, 'utf8');
  }
  if (!taskPrompt || !taskPrompt.trim()) {
    console.error('Erro: informe o pedido via --prompt, --prompt-arquivo ou --prompt-stdin.');
    process.exit(2);
  }

  const pre = preflightCheck(opts.agente, opts.cwd);
  if (pre.ok && pre.snapshot.inGit && !process.env.HARNESS_SEM_TRAVA_GIT) {
    const travas = conferirTravasGit(opts.cwd);
    if (!travas.ok) {
      pre.ok = false;
      pre.errors.push(
        `Travas do git ausentes (${travas.faltando.join(', ')}). No agy o hook trava-remoto do Claude não roda: ` +
        `instale com \`node "${path.join(PLUGIN_ROOT, 'scripts', 'travas-git.mjs')}" instalar\` na raiz do repositório.`
      );
    }
  }
  if (!pre.ok) {
    for (const err of pre.errors) console.error(err);
    process.exit(2);
  }

  const agyBin = opts.dryRun ? (process.env.HARNESS_AGY_BIN || 'agy') : resolveAgyBin();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-gemini-'));
  const settingsFile = path.join(tmpDir, 'settings.json');
  const promptFile = path.join(tmpDir, 'briefing.md');

  const sessionSettings = buildSessionSettings(opts.agente);
  const briefing = buildBriefing(opts.agente, taskPrompt, { workdir: opts.workdir });

  fs.writeFileSync(settingsFile, JSON.stringify(sessionSettings, null, 2), 'utf8');
  fs.writeFileSync(promptFile, briefing, 'utf8');

  const args = buildAgyArgs({
    modelo: opts.modelo,
    settingsFile,
    promptFile,
    pluginRoot: PLUGIN_ROOT,
    pluginData: process.env.CLAUDE_PLUGIN_DATA,
    extraDirs: [tmpDir],
    resume: opts.resume,
    timeoutSec: opts.timeout,
  });

  if (!opts.dryRun && !process.env.HARNESS_AGY_SEM_VERIFICAR) {
    const compat = verificarAgy(agyBin, args);
    if (!compat.ok) {
      for (const e of compat.erros) console.error(e);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      process.exit(5);
    }
  }

  if (opts.dryRun) {
    console.log(JSON.stringify({
      agente: opts.agente,
      modelo: opts.modelo,
      cwd: opts.cwd,
      agyBin,
      args,
      settings: sessionSettings,
      briefingPreview: briefing.slice(0, 400),
    }, null, 2));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(0);
  }

  const gitReal = resolverGitReal();
  if (!gitReal) {
    console.error('Não achei o executável do git para montar o shim de guarda (defina HARNESS_GIT_REAL).');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(2);
  }
  const childEnv = envComShim({
    ...process.env,
    CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT || PLUGIN_ROOT,
    HARNESS_AGY: '1', // o pre-push do travas-git bloqueia qualquer push com isso no ambiente
  }, criarShimGit(tmpDir), gitReal);

  try {
    const run = spawnSync(agyBin, args, {
      cwd: opts.cwd,
      env: childEnv,
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const parsed = parseAgyOutput(run.stdout);
    const post = postflightCheck(opts.agente, opts.cwd, pre.snapshot);

    if (parsed) {
      if (opts.workdir && parsed.conversation_id) {
        // Para retomar (--resume) depois de uma escalação ou de a sessão cair.
        try {
          const dir = path.resolve(opts.cwd, opts.workdir);
          fs.mkdirSync(dir, { recursive: true });
          fs.appendFileSync(path.join(dir, 'agy-conversas.txt'), `${opts.agente}\t${parsed.conversation_id}\n`);
        } catch { /* melhor esforço */ }
      }
      const usageData = extractTokenUsage(parsed);
      logTokens({
        cwd: opts.cwd,
        agente: opts.agente,
        modelo: opts.modelo,
        conversationId: parsed.conversation_id,
        usage: usageData,
      });
      console.error(
        `[rodar-gemini] agente=${opts.agente} modelo=${opts.modelo} status=${parsed.status} ` +
        `turnos=${parsed.num_turns ?? '?'} duracao=${parsed.duration_seconds ? parsed.duration_seconds.toFixed(1) + 's' : '?'} ` +
        `conv=${parsed.conversation_id || '-'}`
      );
    }

    if (!post.ok) {
      console.error('VIOLAÇÃO DE TRAVA após execução do Gemini:');
      for (const v of post.violations) console.error(`- ${v}`);
      if (parsed?.response) console.log(parsed.response.trim());
      process.exit(3);
    }

    if (run.error) {
      console.error(`Falha ao iniciar agy: ${run.error.message}`);
      process.exit(1);
    }

    const negacoes = detectarNegacoes(run.stderr);
    if (negacoes.length) {
      if (opts.workdir) {
        try {
          const dir = path.resolve(opts.cwd, opts.workdir);
          fs.mkdirSync(dir, { recursive: true });
          // Um arquivo por pedido: fatias da mesma onda rodam em paralelo.
          const tag = opts.promptArquivo ? path.basename(opts.promptArquivo, path.extname(opts.promptArquivo)).replace(/^pedido-/, '') : opts.agente;
          fs.writeFileSync(path.join(dir, `negacoes-${tag}.txt`), String(run.stderr || ''));
        } catch { /* melhor esforço */ }
      }
      console.error('PERMISSÃO NEGADA na sessão do agy (o modo headless nega em silêncio e sai 0):');
      for (const n of negacoes) console.error(`- ${n}`);
      console.error('O resultado não é confiável (testes podem não ter rodado). Trate como falha da fatia.');
      if (parsed?.response) console.log(parsed.response.trim());
      process.exit(4);
    }

    if (run.status !== 0 || (parsed && parsed.status && parsed.status !== 'SUCCESS')) {
      if (run.stderr && run.stderr.trim()) console.error(run.stderr.trim());
      if (parsed?.response) console.log(parsed.response.trim());
      else if (run.stdout && run.stdout.trim()) console.log(run.stdout.trim());
      process.exit(run.status || 1);
    }

    if (parsed?.response != null) {
      process.stdout.write(parsed.response.endsWith('\n') ? parsed.response : `${parsed.response}\n`);
    } else if (run.stdout) {
      process.stdout.write(run.stdout);
    }
    process.exit(0);
  } finally {
    if (!process.env.HARNESS_GEMINI_KEEP_TMP) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignora erro de limpeza */ }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
