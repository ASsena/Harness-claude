import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as grok from './backends/grok.mjs';
import * as agy from './backends/agy.mjs';
import * as kilo from './backends/kilo.mjs';
import { ehScriptNode, indicaCota, negacoesDeclaradas } from './backends/comum.mjs';
import { buildBriefing, regrasDoAgente, AGENT_SPECS } from './rodar-agente.mjs';
import { instalar as instalarTravasGit } from './travas-git.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = path.join(__dirname, 'rodar-agente.mjs');
const FALSO = path.join(__dirname, 'testes', 'cli-falso.mjs');

describe('backend grok: regras, argumentos e saída', () => {
  it('traduz as negações para --deny no formato do grok', () => {
    const r = grok.traduzirRegras(regrasDoAgente('execute-task'));
    for (const x of ['Bash(git commit)', 'Bash(git push)', 'Bash(git -C * commit*)', 'Bash(git commit --no-verify)', 'Bash(git -c core.hooksPath)',
      'Bash(az *)', 'Bash(gh *)', 'Bash(*run-gate.ps1*)', 'Edit(.claude/settings.json)', 'Write(**/.claude/settings.json)']) {
      assert.ok(r.includes(x), x);
    }
    assert.ok(!r.includes('Edit(platform/**)'));
    const m = grok.traduzirRegras(regrasDoAgente('mockup'));
    assert.ok(m.includes('Edit(platform/**)') && m.includes('Write(libs/**)'));
  });

  it('monta os argumentos documentados', () => {
    const args = grok.montarArgs({ modelo: 'grok-4.6', regras: regrasDoAgente('fix-task'), promptFile: '/tmp/b.md', cwd: '/repo', resume: 'abc' });
    assert.equal(args[0], '--no-auto-update');
    assert.equal(args[args.indexOf('--cwd') + 1], '/repo');
    assert.equal(args[args.indexOf('--model') + 1], 'grok-4.6');
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'bypassPermissions');
    assert.equal(args[args.indexOf('--resume') + 1], 'abc');
    assert.equal(args[args.indexOf('--output-format') + 1], 'json');
    assert.match(args[args.indexOf('-p') + 1], /"\/tmp\/b\.md"/);
    args.forEach((a, i) => { if (a === '--deny') assert.match(args[i + 1], /^(Bash|Edit|Write)\(/); });
    assert.ok(!grok.montarArgs({ regras: [], promptFile: 'p' }).includes('--model'), 'sem modelo = padrão do CLI');
  });

  it('decide a leitura do usage pelo total_tokens', () => {
    const base = { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 10, output_tokens: 20, reasoning_tokens: 5 };
    let u = grok.interpretarUso({ ...base, total_tokens: 185 });
    assert.deepEqual([u.input, u.cacheLeitura, u.cacheEscrita, u.output], [100, 50, 10, 25]);
    assert.match(u.conferencia, /^conferido/);
    u = grok.interpretarUso({ ...base, total_tokens: 180 });
    assert.equal(u.output, 20);
    u = grok.interpretarUso({ ...base, total_tokens: 125 });
    assert.deepEqual([u.input, u.output], [40, 25]);
    u = grok.interpretarUso({ ...base, total_tokens: 120 });
    assert.deepEqual([u.input, u.output], [40, 20]);
    u = grok.interpretarUso(base);
    assert.deepEqual([u.input, u.output], [100, 25]);
    assert.match(u.conferencia, /sem total_tokens/);
  });

  it('registra o modelo na família grok', () => {
    assert.equal(grok.uso({ usage: { input_tokens: 1 }, modelUsage: { 'grok-4.6': {} } }).modelo, 'grok-4.6');
    assert.equal(grok.uso({ usage: { input_tokens: 1 } }, 'modelo-da-empresa').modelo, 'grok:modelo-da-empresa');
  });

  it('erro, cota e "não chegou ao modelo"', () => {
    const r = grok.resultado({ type: 'error', message: '429 Too Many Requests' }, { status: 1, stderr: '' });
    assert.equal(r.ok, false);
    assert.equal(r.cota, true);
    assert.equal(r.chegouAoModelo, false);
    const s = grok.resultado({ text: 'ok', sessionId: 's', usage: {} }, { status: 0, stderr: '' });
    assert.deepEqual([s.ok, s.sessao, s.texto, s.chegouAoModelo], [true, 's', 'ok', true]);
  });

  it('agy: erro é texto, cota pelo error', () => {
    const r = agy.resultado({ status: 'ERROR', error: 'RESOURCE_EXHAUSTED' }, { status: 1, stderr: '' });
    assert.equal(r.cota, true);
    assert.equal(r.chegouAoModelo, false);
    assert.equal(indicaCota('tudo certo'), false);
  });

  it('linha NEGADO declarada pelo agente', () => {
    assert.deepEqual(negacoesDeclaradas('feito\n  NEGADO: Bash git checkout .\nfim'), ['NEGADO: Bash git checkout .']);
  });

  it('briefing usa o nome das ferramentas de cada backend e pede a linha NEGADO', () => {
    const g = buildBriefing('execute-task', 'fatia A', { backend: 'grok', modelo: 'grok-4.6' });
    assert.match(g, /grok-4\.6 \(via Grok Build CLI\)/);
    assert.match(g, /com `Read`/);
    assert.match(g, /NEGADO:/);
    assert.ok(!/\{\{/.test(g));
    const a = buildBriefing('fix-task', 'x', { backend: 'agy', modelo: 'gemini-4-neon-high' });
    assert.match(a, /com `read_file`/);
    const p = buildBriefing('pre-review', 'volta 1 de 2', { backend: 'grok' });
    assert.match(p, /Pré-review — volta <k>/);
    assert.ok(!/\{\{/.test(p));
  });

  it('pré-review exige branch da WI e trava liberada, como o execute', () => {
    assert.equal(AGENT_SPECS['pre-review'].forbidsMaster, true);
    assert.equal(AGENT_SPECS['pre-review'].requiresUnlockedPlatform, true);
  });
});


describe('backend kilo (Kilo Code CLI): regras, argumentos e saída', () => {
  it('negações vão para KILO_CONFIG_CONTENT, só com deny', () => {
    const cfg = kilo.montarConfig(regrasDoAgente('execute-task'));
    for (const k of ['git commit', 'git commit *', 'git push *', 'git -C * push*', 'git commit --no-verify', 'az *', '*run-gate.ps1*']) assert.equal(cfg.permission.bash[k], 'deny', k);
    assert.equal(cfg.permission.edit['.claude/settings.json'], 'deny');
    assert.equal(cfg.permission.edit['**/.claude/settings.json'], 'deny');
    assert.ok(Object.values(cfg.permission.bash).every((v) => v === 'deny'), 'sem allow: a ordem não importa');
    assert.equal(kilo.montarConfig(regrasDoAgente('mockup')).permission.edit['platform/**'], 'deny');
    assert.deepEqual(kilo.ambienteSessao(kilo.prepararSessao({ regras: [] })), { KILO_CONFIG_CONTENT: '{"permission":{"bash":{},"edit":{}}}' });
  });

  it('monta `kilo run --auto --format json`', () => {
    const args = kilo.montarArgs({ modelo: 'kilo/x-ai/grok-4.6', promptFile: '/tmp/b.md', cwd: '/repo', resume: 'ses_1' });
    assert.deepEqual(args.slice(0, 4), ['run', '--auto', '--format', 'json']);
    assert.equal(args[args.indexOf('--dir') + 1], '/repo');
    assert.equal(args[args.indexOf('--model') + 1], 'kilo/x-ai/grok-4.6');
    assert.equal(args[args.indexOf('--session') + 1], 'ses_1');
    assert.match(args.at(-1), /"\/tmp\/b\.md"/);
    assert.ok(!kilo.montarArgs({ promptFile: 'p' }).includes('--model'), 'sem modelo = padrão do Kilo');
  });

  it('lê os eventos NDJSON: texto, sessão, tokens somados por passo, negação e erro', () => {
    const L = (o) => JSON.stringify({ sessionID: 'ses_9', ...o });
    const passo = (i) => L({ type: 'step_finish', part: { tokens: { input: i, output: 10, reasoning: 2, cache: { read: 30, write: 4 } } } });
    const out = [
      'aviso solto',
      L({ type: 'step_start', part: {} }),
      L({ type: 'tool_use', part: { tool: 'bash', state: { status: 'completed', input: { command: 'dotnet test' }, title: 'dotnet test' } } }),
      L({ type: 'tool_use', part: { tool: 'bash', state: { status: 'error', input: { command: 'git commit -m x' }, error: 'The user has specified a rule which prevents you from using this specific tool call.' } } }),
      L({ type: 'tool_use', part: { tool: 'bash', state: { status: 'error', input: { command: 'dotnet build' }, error: 'exit code 1' } } }),
      passo(100),
      L({ type: 'text', part: { text: 'feito' } }),
      passo(50),
    ].join('\n');
    const p = kilo.lerSaida(out);
    assert.equal(p.sessao, 'ses_9');
    assert.equal(p.texto, 'feito');
    assert.equal(kilo.negacoes(p).length, 1);
    assert.match(kilo.negacoes(p)[0], /git commit -m x/);
    const u = kilo.uso(p, 'kilo/x-ai/grok-4.6');
    assert.deepEqual([u.chamadas, u.input, u.cacheLeitura, u.cacheEscrita, u.output, u.modelo], [2, 150, 60, 8, 24, 'kilo/x-ai/grok-4.6']);
    assert.equal(kilo.resultado(p, { status: 0, stderr: '' }).ok, true);

    const erro = kilo.lerSaida(L({ type: 'error', error: { name: 'APIError', data: { message: '429 quota exceeded' } } }));
    const r = kilo.resultado(erro, { status: 1, stderr: '' });
    assert.deepEqual([r.ok, r.cota, r.chegouAoModelo], [false, true, false]);
    assert.equal(kilo.resultado(p, { status: 124, stderr: '' }).status, 'TIMEOUT');
  });

  it('linha do painel para cada ferramenta usada', () => {
    assert.equal(kilo.eventoAtividade(JSON.stringify({ type: 'tool_use', part: { tool: 'edit', state: { status: 'completed', input: { filePath: 'src/a.cs' } } } })), 'edit src/a.cs');
    assert.equal(kilo.eventoAtividade(JSON.stringify({ type: 'tool_use', part: { tool: 'bash', state: { status: 'running' } } })), null);
    assert.equal(kilo.eventoAtividade('{"type":"text"}'), null);
    assert.equal(kilo.eventoAtividade('lixo'), null);
  });

  it('acha a entrada Node do pacote npm quando só há kilo.cmd no PATH', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-kilo-npm-'));
    try {
      const pkg = path.join(dir, 'node_modules', '@kilocode', 'cli');
      fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ bin: { kilo: 'bin/kilo', kilocode: 'bin/kilo' } }));
      fs.writeFileSync(path.join(pkg, 'bin', 'kilo'), '#!/usr/bin/env node\nconsole.log(1)\n');
      assert.equal(kilo.entradaDoPacoteNpm(dir), path.join(pkg, 'bin', 'kilo'));
      assert.equal(ehScriptNode(path.join(pkg, 'bin', 'kilo')), true);
      assert.equal(ehScriptNode(path.join(pkg, 'package.json')), false);
      assert.equal(kilo.entradaDoPacoteNpm(os.tmpdir()), null);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('briefing com as ferramentas do Kilo', () => {
    const b = buildBriefing('execute-task', 'fatia A', { backend: 'kilo', modelo: 'kilo/x-ai/grok-4.6' });
    assert.match(b, /kilo\/x-ai\/grok-4\.6 \(via Kilo Code CLI\)/);
    assert.match(b, /com `read`/);
    assert.ok(!/\{\{/.test(b));
  });
});

// ---------- CLI de ponta a ponta com CLIs falsos ----------

const MODELO_KILO = 'kilo/x-ai/grok-4.6';
let base;
function preparar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-agente-test-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  const bins = path.join(dir, 'bins');
  fs.mkdirSync(home); fs.mkdirSync(repo); fs.mkdirSync(bins);
  for (const t of ['kilo', 'grok', 'agy']) fs.copyFileSync(FALSO, path.join(bins, `${t}-falso.mjs`));
  const git = (args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
  git(['init', '-q', '-b', 'master']);
  git(['config', 'user.email', 't@e.com']);
  git(['config', 'user.name', 'T']);
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: [] } }));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'tmp/\n');
  git(['add', '.']);
  git(['commit', '-qm', 'init']);
  git(['checkout', '-qb', 'feature/wi-1-x']);
  instalarTravasGit(repo);
  return { dir, home, repo, bins, git };
}

function rodar(args, extraEnv = {}, script = RUNNER) {
  const env = {
    ...process.env,
    HOME: base.home, USERPROFILE: base.home, HARNESS_ORCA: '0',
    HARNESS_KILO_BIN: path.join(base.bins, 'kilo-falso.mjs'),
    HARNESS_GROK_BIN: path.join(base.bins, 'grok-falso.mjs'),
    HARNESS_AGY_BIN: path.join(base.bins, 'agy-falso.mjs'),
    HARNESS_BACKEND_EXECUTE_TASK: '', HARNESS_KILO_MODEL: MODELO_KILO, HARNESS_GROK_MODEL: '', HARNESS_GEMINI_MODEL: '',
    FAKE_MODO: '', FAKE_MODO_KILO: '', FAKE_MODO_GROK: '', FAKE_MODO_AGY: '', FAKE_SEM_FLAG: '', FAKE_IGNORA_DENY: '',
    ...extraEnv,
  };
  return spawnSync(process.execPath, [script, ...args], { cwd: base.repo, env, encoding: 'utf8' });
}

function limparArvore() {
  base.git(['reset', '-q', '--hard']);
  base.git(['clean', '-qfdx', '-e', 'tmp/']);
}

const PEDIDO = ['--agente', 'execute-task', '--prompt', 'Implementar a fatia A', '--workdir', 'tmp/pipeline/wi-1'];
const logAtividade = () => {
  const d = path.join(base.home, '.claude', 'brixbroker', 'atividade');
  return fs.readFileSync(path.join(d, fs.readdirSync(d).find((f) => f.endsWith('.log'))), 'utf8');
};

describe('rodar-agente: lista de reserva com CLIs falsos', () => {
  before(() => { base = preparar(); });
  after(() => { fs.rmSync(base.dir, { recursive: true, force: true }); });

  it('kilo trabalha: saída 0, resposta no stdout, sessão gravada e ferramentas no painel', () => {
    limparArvore();
    const r = rodar(PEDIDO);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /feito pelo kilo/);
    assert.ok(fs.existsSync(path.join(base.repo, 'feito-por-kilo.txt')));
    assert.match(fs.readFileSync(path.join(base.repo, 'tmp/pipeline/wi-1/kilo-sessoes.txt'), 'utf8'), /execute-task\tses_kilo_1/);
    assert.match(r.stderr, /backend=kilo .*modelo=kilo\/x-ai\/grok-4\.6/);
    const log = logAtividade();
    assert.match(log, /▶ kilo execute-task/);
    assert.match(log, /kilo execute-task · bash dotnet test --filter X/);
    assert.match(log, /■ kilo execute-task terminou ok/);
  });

  it('kilo com cota esgotada e árvore intacta: pula para o agy', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_KILO: 'cota' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /pulando kilo: kilo: cota esgotada/);
    assert.match(r.stdout, /feito pelo agy/);
  });

  it('kilo que não chega ao modelo (falha ao iniciar) também pula', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_KILO: 'sem-inicio' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /feito pelo agy/);
  });

  it('kilo ausente e agy sem cota: saída 6 e "reserva: claude"', () => {
    limparArvore();
    const r = rodar(PEDIDO, { HARNESS_KILO_BIN: path.join(base.bins, 'nao-existe.exe'), FAKE_MODO_AGY: 'cota' });
    assert.equal(r.status, 6, r.stderr);
    assert.match(r.stdout, /^reserva: claude$/m);
    assert.match(r.stderr, /kilo não encontrado/);
  });

  it('cota depois de mexer na árvore não pula (saída de falha, sem reserva)', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_KILO: 'cota-sujo' });
    assert.equal(r.status, 1, r.stderr);
    assert.doesNotMatch(r.stdout, /reserva: claude/);
    assert.match(r.stderr, /não pulo para a reserva/);
    assert.ok(!fs.existsSync(path.join(base.repo, 'feito-por-agy.txt')));
  });

  it('CLI incompatível (flag ausente no --help): pula; sozinho na lista, saída 5', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_SEM_FLAG: '--auto' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /kilo incompatível: .*--auto/);
    const s = rodar([...PEDIDO, '--backend', 'kilo'], { FAKE_SEM_FLAG: '--auto' });
    assert.equal(s.status, 5);
  });

  it('commit dentro da sessão: saída 3, sem reserva', () => {
    limparArvore();
    const head = base.git(['rev-parse', 'HEAD']).trim();
    const r = rodar(PEDIDO, { FAKE_MODO_KILO: 'commita' });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /HEAD mudou/);
    base.git(['reset', '-q', '--hard', head]);
  });

  it('negação na saída do kilo, NEGADO do grok ou aviso no stderr do agy: saída 4', () => {
    limparArvore();
    const pedido = path.join(base.dir, 'pedido-fatia-a.md');
    fs.writeFileSync(pedido, 'Implementar a fatia A');
    const r = rodar(['--agente', 'execute-task', '--prompt-arquivo', pedido, '--workdir', 'tmp/pipeline/wi-1'], { FAKE_MODO_KILO: 'nega' });
    assert.equal(r.status, 4, r.stderr);
    assert.match(fs.readFileSync(path.join(base.repo, 'tmp/pipeline/wi-1/negacoes-fatia-a.txt'), 'utf8'), /negada: bash git checkout -- arquivo\.cs/);
    limparArvore();
    assert.equal(rodar([...PEDIDO, '--backend', 'grok'], { FAKE_MODO_GROK: 'nega' }).status, 4);
    limparArvore();
    assert.equal(rodar([...PEDIDO, '--backend', 'agy'], { FAKE_MODO_AGY: 'nega-stderr' }).status, 4);
  });

  it('grok (Grok Build) continua funcionando com --backend grok', () => {
    limparArvore();
    const r = rodar([...PEDIDO, '--backend', 'grok']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /feito pelo grok/);
  });

  it('registra tokens do kilo no CSV, na família grok', () => {
    limparArvore();
    const fases = path.join(base.repo, 'tmp', 'pipeline', 'wi-1', '.fases');
    fs.mkdirSync(fases, { recursive: true });
    fs.writeFileSync(path.join(fases, '_run-id'), 'run-1');
    fs.writeFileSync(path.join(fases, '_wi'), '1');
    try {
      const r = rodar(PEDIDO);
      assert.equal(r.status, 0, r.stderr);
      const csv = fs.readFileSync(path.join(base.home, '.claude', 'brixbroker', 'pipeline-tokens.csv'), 'utf8');
      assert.match(csv, /run-1;1;[^;]+;[^;]*;harness:execute-task-agent;ses_kilo_1;kilo\/x-ai\/grok-4\.6;1;100;10;50;25;160/);
    } finally {
      fs.rmSync(fases, { recursive: true, force: true });
    }
  });

  it('--resume exige --backend', () => {
    assert.equal(rodar([...PEDIDO, '--resume', 'abc']).status, 2);
  });

  it('lista que começa no Claude: saída 6 sem rodar nada', () => {
    limparArvore();
    const r = rodar(PEDIDO, { HARNESS_BACKEND_EXECUTE_TASK: 'claude' });
    assert.equal(r.status, 6);
    assert.match(r.stdout, /reserva: claude/);
  });

  it('--dry-run mostra o primeiro backend, a lista e a config de negação', () => {
    const r = rodar([...PEDIDO, '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.backend, 'kilo');
    assert.equal(out.reservas, `kilo ${MODELO_KILO} > agy gemini-4-neon-high > claude`);
    assert.ok(out.args.includes('--auto'));
    assert.equal(out.regras.permission.bash['git commit'], 'deny');
  });

  it('master e travas do git continuam sendo pré-condição (saída 2)', () => {
    base.git(['checkout', '-q', 'master']);
    try {
      assert.equal(rodar(PEDIDO).status, 2);
    } finally {
      base.git(['checkout', '-q', 'feature/wi-1-x']);
    }
  });
});

describe('smoke com CLI falso', () => {
  before(() => { base = preparar(); });
  after(() => { fs.rmSync(base.dir, { recursive: true, force: true }); });

  it('kilo: edita, roda comando, commit negado, JSON e tokens pelo pipe', () => {
    const r = rodar(['--smoke', '--backend', 'kilo']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /modelo kilo\/x-ai\/grok-4\.6 listado/);
    assert.match(r.stdout, /uso de tokens presente/);
    assert.match(r.stdout, /edição de arquivo liberada/);
    assert.match(r.stdout, /comando de shell liberado/);
    assert.match(r.stdout, /git commit negado, inclusive com --no-verify/);
    assert.match(r.stdout, /a negação aparece na saída JSON/);
  });

  it('kilo sem modelo configurado: lista os ids com "grok"', () => {
    const config = path.join(base.dir, 'config-sem-modelo.json');
    fs.writeFileSync(config, JSON.stringify({ modelos: { kilo: '' }, agentes: {} }));
    const r = rodar(['--smoke', '--backend', 'kilo'], { HARNESS_KILO_MODEL: '', HARNESS_CONFIG: config });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /sem modelo configurado/);
    assert.match(r.stdout, /kilo\/x-ai\/grok-4\.6/);
  });

  it('sem --backend confere só os backends das listas (kilo e agy)', () => {
    const r = rodar(['--smoke']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Smoke do kilo/);
    assert.match(r.stdout, /Smoke do agy/);
    assert.doesNotMatch(r.stdout, /Smoke do grok/);
  });

  it('grok: edita, roda comando, commit negado, JSON e tokens pelo pipe', () => {
    const r = rodar(['--smoke', '--backend', 'grok'], { HARNESS_GROK_MODEL: 'grok-4.6' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /leitura do usage: conferido/);
    assert.match(r.stdout, /NEGADO: Bash git commit/);
  });

  it('acusa commit quando as negações não valem', () => {
    const r = rodar(['--smoke', '--backend', 'kilo'], { FAKE_IGNORA_DENY: '1' });
    assert.equal(r.status, 5);
    assert.match(r.stdout, /COMMITOU: as regras de negação não estão valendo/);
  });

  it('acusa modelo que o CLI não lista', () => {
    const r = rodar(['--smoke', '--backend', 'kilo', '--modelo', 'xai/grok-9']);
    assert.equal(r.status, 5);
    assert.match(r.stdout, /não lista xai\/grok-9/);
  });

  it('agy pelo wrapper rodar-gemini.mjs --smoke', () => {
    const r = rodar(['--smoke'], {}, path.join(__dirname, 'rodar-gemini.mjs'));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Smoke do agy \(gemini-4-neon-high\)/);
  });
});
