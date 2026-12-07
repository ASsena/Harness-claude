// Backend Grok Build CLI (`grok`). Docs: https://docs.x.ai/build/cli/headless-scripting,
// https://docs.x.ai/build/cli/reference e o guia de permissões do repositório xai-org/grok-build
// (user-guide/22-permissions-and-safety.md, 14-headless-mode.md).
//
// Sessão: `--permission-mode bypassPermissions` (padrão; HARNESS_GROK_MODE) + `--deny <regra>` por
// negação do agente. Segundo o guia, deny vence allow e o modo, inclusive no always-approve, e o
// grok não tem `--settings` por sessão. Prompt por `-p`, `--output-format json`, `--cwd`,
// `--no-auto-update` (sem checagem de atualização no meio do pipeline), retomada com `--resume <id>`.
// JSON (um objeto no fim): text, stopReason, sessionId, num_turns, usage { input_tokens,
// cache_read_input_tokens, cache_creation_input_tokens, output_tokens, reasoning_tokens, total_tokens },
// modelUsage. Erro: {"type":"error","message":...} com saída diferente de 0.
// Nada disso foi conferido numa instalação: o --smoke confirma na máquina do dev.

import os from 'node:os';
import path from 'node:path';
import { indicaCota, parseUltimoJson, resolverBinario, verificarCli } from './comum.mjs';

export const nome = 'grok';
export const familia = 'grok';
export const DEFAULT_MODEL = 'grok-4.6';
// A documentação não marca versão mínima para as flags usadas; o smoke confere as flags no --help.
export const VERSAO_MINIMA = process.env.HARNESS_GROK_VERSAO_MINIMA || '';
const DEFAULT_MODE = 'bypassPermissions';
export const arquivoSessoes = 'grok-sessoes.txt';
export const descricao = (modelo) => `${modelo || 'Grok'} (via Grok Build CLI)`;
export const ferramentas = {
  read: 'Read', edit: 'Edit', write: 'Write', shell: 'Bash',
  mapa: 'As ferramentas têm os mesmos nomes do Claude Code (`Read`, `Edit`, `Write`, `Bash`, `Grep`); onde a skill citar `PowerShell`, use `Bash` com o comando equivalente.',
};

export function traduzirRegras(regras) {
  const out = [];
  for (const r of regras) {
    if (r.cmd) {
      // Bash(x) casa por prefixo, segmento a segmento (&&, ;, |) — o guia de permissões.
      out.push(`Bash(${r.cmd})`);
      for (const g of r.grokGlobs || []) out.push(`Bash(${g})`);
    } else if (r.escrita) {
      const alvo = r.escrita.endsWith('/') ? `${r.escrita}**` : r.escrita;
      for (const p of [alvo, `**/${alvo}`]) out.push(`Edit(${p})`, `Write(${p})`);
    }
  }
  return [...new Set(out)];
}

export function resolverBin(env = process.env) {
  const home = env.GROK_HOME || path.join(os.homedir(), '.grok');
  return resolverBinario({
    nome: 'grok',
    envVar: 'HARNESS_GROK_BIN',
    env,
    candidatos: process.platform === 'win32'
      ? [path.join(home, 'bin', 'grok.exe'), path.join(os.homedir(), '.local', 'bin', 'grok.exe')]
      : [path.join(home, 'bin', 'grok'), path.join(os.homedir(), '.local', 'bin', 'grok'), '/usr/local/bin/grok'],
  });
}

// As regras vão na linha de comando; não há arquivo de sessão.
export function prepararSessao() {
  return {};
}

export function montarArgs({ modelo, regras = [], promptFile, cwd, resume, mode = process.env.HARNESS_GROK_MODE || DEFAULT_MODE }) {
  const args = ['--no-auto-update'];
  if (cwd) args.push('--cwd', cwd);
  if (modelo) args.push('--model', modelo);
  args.push('--permission-mode', mode);
  for (const r of traduzirRegras(regras)) args.push('--deny', r);
  if (resume) args.push('--resume', resume);
  args.push(
    '--output-format', 'json',
    '-p', `Leia integralmente o arquivo "${promptFile}" com Read e execute todas as instruções descritas nele, começando pela leitura da skill indicada.`
  );
  return args;
}

// O grok não documenta timeout de impressão: o runner encerra a árvore do processo.
export const timeoutProcessoMs = (timeoutSec) => (timeoutSec > 0 ? timeoutSec * 1000 : 0);

export function verificar(bin, args) {
  return verificarCli({ bin, nome: 'grok', args, versaoMinima: VERSAO_MINIMA, argsVersao: [['--version'], ['version']] });
}

export const lerSaida = parseUltimoJson;

export function resultado(parsed, run) {
  const ehErro = parsed?.type === 'error';
  const erro = ehErro ? String(parsed.message || 'erro') : '';
  const ok = run.status === 0 && !!parsed && !ehErro;
  return {
    ok,
    texto: ehErro ? null : (parsed?.text ?? null),
    sessao: parsed?.sessionId || '',
    status: ehErro ? 'ERROR' : parsed ? (parsed.stopReason || 'ok') : 'sem JSON',
    erro,
    turnos: parsed?.num_turns,
    duracao: undefined,
    cota: !ok && indicaCota(erro, run.stderr, parsed ? '' : run.stdout),
    // A doc: um prompt que não chegou ao modelo omite os campos de gasto (usage).
    chegouAoModelo: !!parsed?.usage,
  };
}

// O guia lista os campos de usage, mas não diz se input_tokens já inclui o cache nem se
// reasoning_tokens já está em output_tokens. O total_tokens decide; sem ele, a leitura que não
// subconta (cache fora do input, raciocínio fora da saída). `conferencia` vai para o smoke.
export function interpretarUso(u) {
  const n = (x) => Number(x) || 0;
  const inp = n(u.input_tokens);
  const cr = n(u.cache_read_input_tokens);
  const cw = n(u.cache_creation_input_tokens);
  const out = n(u.output_tokens);
  const rea = n(u.reasoning_tokens);
  const tot = n(u.total_tokens);
  const leituras = [
    { nome: 'cache fora do input, raciocínio fora da saída', bate: inp + cr + cw + out + rea, input: inp, output: out + rea },
    { nome: 'cache fora do input, raciocínio dentro da saída', bate: inp + cr + cw + out, input: inp, output: out },
    { nome: 'cache dentro do input, raciocínio fora da saída', bate: inp + out + rea, input: inp - cr - cw, output: out + rea },
    { nome: 'cache dentro do input, raciocínio dentro da saída', bate: inp + out, input: inp - cr - cw, output: out },
  ];
  const certa = tot ? leituras.find((l) => l.bate === tot) : null;
  const l = certa || leituras[0];
  return {
    input: Math.max(0, l.input),
    cacheEscrita: cw,
    cacheLeitura: cr,
    output: l.output,
    conferencia: certa ? `conferido pelo total_tokens: ${l.nome}` : `${tot ? 'total_tokens não bate com nenhuma leitura' : 'sem total_tokens'}; suposto: ${l.nome}`,
  };
}

export function uso(parsed, modelo) {
  const u = parsed?.usage;
  if (!u) return null;
  const i = interpretarUso(u);
  // O modelo registrado precisa cair na família "grok" do tokens.mjs.
  const usados = Object.keys(parsed?.modelUsage || {});
  let m = usados.length === 1 ? usados[0] : (modelo || 'grok');
  if (!/grok/i.test(m)) m = `grok:${m}`;
  return { chamadas: Number(parsed?.num_turns) || 1, ...i, modelo: m };
}
