import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as grok from './backends/grok.mjs';
import * as agy from './backends/agy.mjs';
import { indicaCota, negacoesDeclaradas } from './backends/comum.mjs';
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

// ---------- CLI de ponta a ponta com CLIs falsos ----------

let base;
function preparar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-agente-test-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'repo');
  const bins = path.join(dir, 'bins');
  fs.mkdirSync(home); fs.mkdirSync(repo); fs.mkdirSync(bins);
  for (const t of ['grok', 'agy']) fs.copyFileSync(FALSO, path.join(bins, `${t}-falso.mjs`));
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

function rodar(args, extraEnv = {}) {
  const env = {
    ...process.env,
    HOME: base.home, USERPROFILE: base.home, HARNESS_ORCA: '0',
    HARNESS_GROK_BIN: path.join(base.bins, 'grok-falso.mjs'),
    HARNESS_AGY_BIN: path.join(base.bins, 'agy-falso.mjs'),
    HARNESS_BACKEND_EXECUTE_TASK: '', HARNESS_GROK_MODEL: '', HARNESS_GEMINI_MODEL: '',
    FAKE_MODO: '', FAKE_MODO_GROK: '', FAKE_MODO_AGY: '', FAKE_SEM_FLAG: '', FAKE_IGNORA_DENY: '',
    ...extraEnv,
  };
  return spawnSync(process.execPath, [RUNNER, ...args], { cwd: base.repo, env, encoding: 'utf8' });
}

function limparArvore() {
  base.git(['reset', '-q', '--hard']);
  base.git(['clean', '-qfdx', '-e', 'tmp/']);
}

const PEDIDO = ['--agente', 'execute-task', '--prompt', 'Implementar a fatia A', '--workdir', 'tmp/pipeline/wi-1'];

describe('rodar-agente: lista de reserva com CLIs falsos', () => {
  before(() => { base = preparar(); });
  after(() => { fs.rmSync(base.dir, { recursive: true, force: true }); });

  it('grok trabalha: saída 0, resposta no stdout, sessão gravada e atividade no log', () => {
    limparArvore();
    const r = rodar(PEDIDO);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /feito pelo grok/);
    assert.ok(fs.existsSync(path.join(base.repo, 'feito-por-grok.txt')));
    assert.match(fs.readFileSync(path.join(base.repo, 'tmp/pipeline/wi-1/grok-sessoes.txt'), 'utf8'), /execute-task\tsessao-grok-1/);
    assert.match(r.stderr, /backend=grok .*modelo=grok-4\.6/);
    const logs = fs.readdirSync(path.join(base.home, '.claude', 'brixbroker', 'atividade'));
    const log = fs.readFileSync(path.join(base.home, '.claude', 'brixbroker', 'atividade', logs.find((f) => f.endsWith('.log'))), 'utf8');
    assert.match(log, /▶ grok execute-task/);
    assert.match(log, /■ grok execute-task terminou ok/);
  });

  it('grok com cota esgotada e árvore intacta: pula para o agy', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_GROK: 'cota' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /pulando grok: grok: cota esgotada/);
    assert.match(r.stdout, /feito pelo agy/);
  });

  it('grok que não chega ao modelo (falha ao iniciar) também pula', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_GROK: 'sem-inicio' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /feito pelo agy/);
  });

  it('grok ausente e agy sem cota: saída 6 e "reserva: claude"', () => {
    limparArvore();
    const r = rodar(PEDIDO, { HARNESS_GROK_BIN: path.join(base.bins, 'nao-existe.exe'), FAKE_MODO_AGY: 'cota' });
    assert.equal(r.status, 6, r.stderr);
    assert.match(r.stdout, /^reserva: claude$/m);
    assert.match(r.stderr, /grok não encontrado/);
  });

  it('cota depois de mexer na árvore não pula (saída de falha, sem reserva)', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_MODO_GROK: 'cota-sujo' });
    assert.equal(r.status, 1, r.stderr);
    assert.doesNotMatch(r.stdout, /reserva: claude/);
    assert.match(r.stderr, /não pulo para a reserva/);
    assert.ok(!fs.existsSync(path.join(base.repo, 'feito-por-agy.txt')));
  });

  it('CLI incompatível (flag ausente no --help): pula; sozinho na lista, saída 5', () => {
    limparArvore();
    const r = rodar(PEDIDO, { FAKE_SEM_FLAG: '--deny' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /grok incompatível: .*--deny/);
    const s = rodar([...PEDIDO, '--backend', 'grok'], { FAKE_SEM_FLAG: '--deny' });
    assert.equal(s.status, 5);
  });

  it('commit dentro da sessão: saída 3, sem reserva', () => {
    limparArvore();
    const head = base.git(['rev-parse', 'HEAD']).trim();
    const r = rodar(PEDIDO, { FAKE_MODO_GROK: 'commita' });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /HEAD mudou/);
    base.git(['reset', '-q', '--hard', head]);
  });

  it('negação declarada (NEGADO) ou no stderr: saída 4 e negacoes-<pedido>.txt', () => {
    limparArvore();
    const pedido = path.join(base.dir, 'pedido-fatia-a.md');
    fs.writeFileSync(pedido, 'Implementar a fatia A');
    const r = rodar(['--agente', 'execute-task', '--prompt-arquivo', pedido, '--workdir', 'tmp/pipeline/wi-1'], { FAKE_MODO_GROK: 'nega' });
    assert.equal(r.status, 4, r.stderr);
    assert.ok(fs.existsSync(path.join(base.repo, 'tmp/pipeline/wi-1/negacoes-fatia-a.txt')));
    limparArvore();
    const s = rodar([...PEDIDO, '--backend', 'agy'], { FAKE_MODO_AGY: 'nega-stderr' });
    assert.equal(s.status, 4, s.stderr);
  });

  it('registra tokens do grok no CSV quando há run ativo', () => {
    limparArvore();
    const fases = path.join(base.repo, 'tmp', 'pipeline', 'wi-1', '.fases');
    fs.mkdirSync(fases, { recursive: true });
    fs.writeFileSync(path.join(fases, '_run-id'), 'run-1');
    fs.writeFileSync(path.join(fases, '_wi'), '1');
    try {
      const r = rodar(PEDIDO);
      assert.equal(r.status, 0, r.stderr);
      const csv = fs.readFileSync(path.join(base.home, '.claude', 'brixbroker', 'pipeline-tokens.csv'), 'utf8');
      assert.match(csv, /run-1;1;[^;]+;[^;]*;harness:execute-task-agent;sessao-grok-1;grok-4\.6;2;100;10;50;25;160/);
    } finally {
      fs.rmSync(fases, { recursive: true, force: true });
    }
  });

  it('--resume exige --backend', () => {
    const r = rodar([...PEDIDO, '--resume', 'abc']);
    assert.equal(r.status, 2);
  });

  it('lista que começa no Claude: saída 6 sem rodar nada', () => {
    limparArvore();
    const r = rodar(PEDIDO, { HARNESS_BACKEND_EXECUTE_TASK: 'claude' });
    assert.equal(r.status, 6);
    assert.match(r.stdout, /reserva: claude/);
  });

  it('--dry-run mostra o primeiro backend e a lista', () => {
    const r = rodar([...PEDIDO, '--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.backend, 'grok');
    assert.equal(out.reservas, 'grok grok-4.6 > agy gemini-4-neon-high > claude');
    assert.ok(out.args.includes('--deny'));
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

  it('grok: edita, roda comando, commit negado, JSON e tokens pelo pipe', () => {
    const r = rodar(['--smoke', '--backend', 'grok']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /modelo grok-4\.6 listado/);
    assert.match(r.stdout, /uso de tokens presente/);
    assert.match(r.stdout, /leitura do usage: conferido/);
    assert.match(r.stdout, /edição de arquivo liberada/);
    assert.match(r.stdout, /comando de shell liberado/);
    assert.match(r.stdout, /git commit negado, inclusive com --no-verify/);
    assert.match(r.stdout, /NEGADO: Bash git commit/);
  });

  it('acusa commit quando as negações não valem', () => {
    const r = rodar(['--smoke', '--backend', 'grok'], { FAKE_IGNORA_DENY: '1' });
    assert.equal(r.status, 5);
    assert.match(r.stdout, /COMMITOU: as regras de negação não estão valendo/);
  });

  it('acusa modelo que o CLI não lista', () => {
    const r = rodar(['--smoke', '--backend', 'grok', '--modelo', 'grok-9']);
    assert.equal(r.status, 5);
    assert.match(r.stdout, /não lista grok-9/);
  });

  it('agy pelo wrapper rodar-gemini.mjs --smoke', () => {
    const env = { ...process.env, HOME: base.home, USERPROFILE: base.home, HARNESS_AGY_BIN: path.join(base.bins, 'agy-falso.mjs'), HARNESS_GEMINI_MODEL: '', FAKE_MODO: '', FAKE_MODO_AGY: '', FAKE_IGNORA_DENY: '' };
    const r = spawnSync(process.execPath, [path.join(__dirname, 'rodar-gemini.mjs'), '--smoke'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Smoke do agy \(gemini-4-neon-high\)/);
  });
});
