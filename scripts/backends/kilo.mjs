// Backend Kilo Code CLI (`kilo`, versão 1.0+, fork do OpenCode) — é por ele que o Grok 4.6 chega.
// Docs: https://kilo.ai/docs/cli, https://kilo.ai/docs/code-with-ai/platforms/cli-reference,
// https://kilo.ai/docs/customize/agent-permissions e a referência de config do repositório
// Kilo-Org/kilocode (packages/opencode/src/kilocode/skills/kilo-config.md).
//
// Sessão: `kilo run --auto --format json --dir <worktree> [--model <provider/model>] [--session <id>] "<mensagem>"`.
//   --auto aprova o que não estiver negado; sem ele, o run não interativo rejeita as permissões.
//   As negações vão em KILO_CONFIG_CONTENT (precedência acima da config global e da do projeto;
//   configs são mescladas e, nas regras, a última que casa vence). Só pomos regras `deny`, então a
//   ordem entre elas não importa; as nossas entram depois das que o usuário já tiver.
// Saída: NDJSON (formato do OpenCode): step_start, text, tool_use, step_finish (part.tokens: input,
//   output, reasoning, cache.read, cache.write; part.cost), error; todas com sessionID.
//   Saídas: 0 ok, 1 erro (inclusive sem resposta do modelo), 124 tempo esgotado.
// Ferramenta negada por regra volta como tool_use com estado de erro — é a negação que detectamos.
// Nada disso foi conferido numa instalação: o --smoke confirma na máquina do dev.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { indicaCota, resolverBinario, verificarCli } from './comum.mjs';

export const nome = 'kilo';
export const familia = 'grok';
// Sem id conferido para o Grok 4.6 no Kilo: vazio = o modelo padrão da config do Kilo.
export const DEFAULT_MODEL = '';
export const VERSAO_MINIMA = '1.0.0';
export const arquivoSessoes = 'kilo-sessoes.txt';
export const descricao = (modelo) => `${modelo || 'o modelo configurado no Kilo'} (via Kilo Code CLI)`;
export const ferramentas = {
  read: 'read', edit: 'edit', write: 'write', shell: 'bash',
  mapa: 'Quando a skill mencionar ferramentas do Claude Code, use as equivalentes do Kilo: `Read` → `read`, `Edit` → `edit`, `Write` → `write`, `Bash`/`PowerShell` → `bash`, `Grep` → `grep`, `Glob` → `glob`.',
};

// ---------- regras ----------

export function traduzirRegras(regras) {
  const bash = {};
  const edit = {};
  for (const r of regras) {
    if (r.cmd) {
      // O padrão casa com o comando inteiro; `*` casa com qualquer coisa.
      bash[r.cmd] = 'deny';
      bash[`${r.cmd} *`] = 'deny';
      for (const g of r.grokGlobs || []) bash[g] = 'deny';
    } else if (r.escrita) {
      const alvo = r.escrita.endsWith('/') ? `${r.escrita}**` : r.escrita;
      edit[alvo] = 'deny';
      edit[`**/${alvo}`] = 'deny';
    }
  }
  return { bash, edit };
}

export function montarConfig(regras) {
  const { bash, edit } = traduzirRegras(regras);
  // Pergunta de acompanhamento: o --auto responde mandando o agente decidir sozinho.
  return { permission: { bash, edit } };
}

// ---------- binário ----------

// npm i -g @kilocode/cli no Windows deixa só kilo.cmd/kilo.ps1 no PATH (o Node não executa .cmd sem
// shell). O script de entrada do pacote é Node: rodamos ele direto pelo node.
export function entradaDoPacoteNpm(pastaBin) {
  const pkg = path.join(pastaBin, 'node_modules', '@kilocode', 'cli');
  try {
    const bin = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin;
    const rel = typeof bin === 'string' ? bin : bin?.kilo || bin?.kilocode;
    if (rel && fs.existsSync(path.join(pkg, rel))) return path.join(pkg, rel);
  } catch { /* pacote ausente */ }
  return null;
}

export function resolverBin(env = process.env) {
  const home = os.homedir();
  const candidatos = process.platform === 'win32'
    ? [path.join(home, '.kilo', 'bin', 'kilo.exe'), path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'kilo', 'kilo.exe')]
    : [path.join(home, '.kilo', 'bin', 'kilo'), path.join(home, '.local', 'bin', 'kilo'), '/usr/local/bin/kilo'];
  try {
    return resolverBinario({ nome: 'kilo', envVar: 'HARNESS_KILO_BIN', env, candidatos });
  } catch (e) {
    if (env.HARNESS_KILO_BIN) throw e;
    const pastas = new Set();
    const probe = process.platform === 'win32' ? 'where' : 'which';
    for (const n of ['kilo', 'kilocode']) {
      const r = spawnSync(probe, [n], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).forEach((p) => pastas.add(path.dirname(p)));
    }
    if (env.APPDATA) pastas.add(path.join(env.APPDATA, 'npm'));
    for (const p of pastas) {
      const entrada = entradaDoPacoteNpm(p);
      if (entrada) return entrada;
    }
    throw e;
  }
}

// ---------- sessão ----------

export function prepararSessao({ regras }) {
  return { configConteudo: JSON.stringify(montarConfig(regras)) };
}

// Variáveis de ambiente que a sessão precisa (o runner junta ao ambiente do processo).
export function ambienteSessao({ configConteudo }) {
  return configConteudo ? { KILO_CONFIG_CONTENT: configConteudo } : {};
}

export function montarArgs({ modelo, promptFile, cwd, resume }) {
  const args = ['run', '--auto', '--format', 'json'];
  if (cwd) args.push('--dir', cwd);
  if (modelo) args.push('--model', modelo);
  if (resume) args.push('--session', resume);
  args.push(`Leia integralmente o arquivo "${promptFile}" com a ferramenta read e execute todas as instruções descritas nele, começando pela leitura da skill indicada.`);
  return args;
}

export const timeoutProcessoMs = (timeoutSec) => (timeoutSec > 0 ? timeoutSec * 1000 : 0);

export function verificar(bin, args) {
  // As flags do `run` aparecem em `kilo run --help`.
  return verificarCli({ bin, nome: 'kilo', args, versaoMinima: VERSAO_MINIMA, argsHelp: ['run', '--help'] });
}

// ---------- saída ----------

export function lerSaida(stdout) {
  const eventos = [];
  for (const linha of String(stdout || '').split(/\r?\n/)) {
    const s = linha.trim();
    if (!s.startsWith('{')) continue;
    try { eventos.push(JSON.parse(s)); } catch { /* linha quebrada */ }
  }
  if (!eventos.length) return null;
  const textos = [];
  const passos = [];
  let sessao = '';
  let erro = '';
  const negacoes = [];
  const ferramentasUsadas = [];
  for (const ev of eventos) {
    sessao = sessao || ev.sessionID || ev.part?.sessionID || '';
    if (ev.type === 'text' && ev.part?.text) textos.push(ev.part.text);
    else if (ev.type === 'step_finish') passos.push(ev.part || {});
    else if (ev.type === 'error') {
      const e = ev.error || {};
      erro = String(e.data?.message || e.message || e.name || JSON.stringify(e));
    } else if (ev.type === 'tool_use') {
      const st = ev.part?.state || {};
      const resumo = `${ev.part?.tool || 'ferramenta'} ${st.title || st.input?.command || st.input?.filePath || ''}`.trim();
      ferramentasUsadas.push(resumo);
      if (st.status === 'error' && /(rule|permission|denied|prevents|not allowed|rejected)/i.test(String(st.error || ''))) {
        negacoes.push(`negada: ${resumo} — ${String(st.error).slice(0, 160)}`);
      }
    }
  }
  return { eventos, texto: textos.join('\n'), passos, sessao, erro, negacoes, ferramentas: ferramentasUsadas };
}

export function resultado(parsed, run) {
  const erro = parsed?.erro || '';
  const ok = run.status === 0 && !!parsed && !erro;
  return {
    ok,
    texto: parsed?.texto || null,
    sessao: parsed?.sessao || '',
    status: run.status === 124 ? 'TIMEOUT' : erro ? 'ERROR' : parsed ? 'ok' : 'sem JSON',
    erro,
    turnos: parsed?.passos?.length,
    duracao: undefined,
    cota: !ok && indicaCota(erro, run.stderr, parsed ? '' : run.stdout),
    chegouAoModelo: !!parsed?.passos?.length,
  };
}

export const negacoes = (parsed) => parsed?.negacoes || [];

// Linha para o painel de atividade a cada evento (as ferramentas que a sessão está usando).
export function eventoAtividade(linha) {
  try {
    const ev = JSON.parse(linha);
    if (ev.type !== 'tool_use') return null;
    const st = ev.part?.state || {};
    if (st.status && st.status !== 'completed' && st.status !== 'error') return null;
    const alvo = st.title || st.input?.command || st.input?.filePath || '';
    return `${ev.part?.tool || 'ferramenta'}${alvo ? ` ${String(alvo).slice(0, 120)}` : ''}${st.status === 'error' ? ' (erro)' : ''}`;
  } catch {
    return null;
  }
}

// Formato do OpenCode: input sem o cache; raciocínio separado (cobrado como saída).
export function uso(parsed, modelo) {
  const p = parsed?.passos;
  if (!p?.length) return null;
  const soma = (f) => p.reduce((s, x) => s + (Number(f(x.tokens || {})) || 0), 0);
  return {
    chamadas: p.length,
    input: soma((t) => t.input),
    cacheEscrita: soma((t) => t.cache?.write),
    cacheLeitura: soma((t) => t.cache?.read),
    output: soma((t) => t.output) + soma((t) => t.reasoning),
    modelo: modelo || 'kilo (modelo padrão)',
    conferencia: 'formato do OpenCode: input sem cache, raciocínio somado à saída',
  };
}
