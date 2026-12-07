#!/usr/bin/env node
// Travas no próprio git, que valem para qualquer ferramenta (Claude, Grok, Antigravity, você no terminal):
//   - pre-commit / pre-merge-commit: bloqueia commit e merge com a master/main em checkout.
//   - pre-push: bloqueia push para master/main e qualquer push feito de dentro de um agente externo
//     (o rodar-agente.mjs põe HARNESS_AGY=1 no ambiente da sessão do grok e do agy).
//
//   node travas-git.mjs instalar [--cwd <repo>]   instala (uma vez por repositório: os worktrees dividem os hooks)
//   node travas-git.mjs conferir [--cwd <repo>]   sai 0 se instaladas, 1 se não
//
// Hook que já existia e não é do harness é preservado como <nome>.harness-original e chamado
// depois da trava. Nada aqui altera o remoto.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MARCA = '# harness:trava-git v2';

const TRAVA_COMMIT = `#!/bin/sh
${MARCA}
branch=$(git symbolic-ref --short -q HEAD 2>/dev/null)
case "$branch" in
  master|main)
    echo "Trava do harness: commit/merge com a $branch em checkout está bloqueado. Use a branch da WI." >&2
    exit 1;;
esac
orig="$0.harness-original"
if [ -f "$orig" ]; then exec sh "$orig" "$@"; fi
exit 0
`;

const TRAVA_PUSH = `#!/bin/sh
${MARCA}
if [ -n "$HARNESS_AGY" ]; then
  echo "Trava do harness: push bloqueado dentro de um agente externo (grok/agy). O push é do pipeline-agent, com a sua confirmação." >&2
  exit 1
fi
input=$(cat)
alvo=$(printf '%s\\n' "$input" | while read -r local_ref local_sha remote_ref remote_sha; do
  case "$remote_ref" in refs/heads/master|refs/heads/main) echo "$remote_ref";; esac
done)
if [ -n "$alvo" ]; then
  echo "Trava do harness: push para \${alvo#refs/heads/} bloqueado. A master só muda por PR." >&2
  exit 1
fi
orig="$0.harness-original"
if [ -f "$orig" ]; then printf '%s\\n' "$input" | sh "$orig" "$@"; exit $?; fi
exit 0
`;

export const HOOKS = {
  'pre-commit': TRAVA_COMMIT,
  'pre-merge-commit': TRAVA_COMMIT,
  'pre-push': TRAVA_PUSH,
};

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function pastaHooks(cwd) {
  let custom = '';
  try { custom = git(cwd, ['config', '--get', 'core.hooksPath']); } catch { /* não configurado */ }
  if (custom) {
    const raiz = git(cwd, ['rev-parse', '--show-toplevel']);
    return path.resolve(raiz, custom);
  }
  const comum = git(cwd, ['rev-parse', '--git-common-dir']);
  return path.join(path.resolve(cwd, comum), 'hooks');
}

export function conferir(cwd) {
  const dir = pastaHooks(cwd);
  const faltando = Object.keys(HOOKS).filter((nome) => {
    try { return !fs.readFileSync(path.join(dir, nome), 'utf8').includes(MARCA); } catch { return true; }
  });
  return { ok: faltando.length === 0, faltando, dir };
}

export function instalar(cwd) {
  const dir = pastaHooks(cwd);
  fs.mkdirSync(dir, { recursive: true });
  const feitos = [];
  for (const [nome, conteudo] of Object.entries(HOOKS)) {
    const alvo = path.join(dir, nome);
    if (fs.existsSync(alvo)) {
      const atual = fs.readFileSync(alvo, 'utf8');
      if (!atual.includes('# harness:trava-git')) {
        const orig = `${alvo}.harness-original`;
        if (!fs.existsSync(orig)) fs.renameSync(alvo, orig);
        feitos.push(`${nome} (o hook anterior foi preservado em ${path.basename(orig)})`);
      } else {
        feitos.push(`${nome} (atualizado)`);
      }
    } else {
      feitos.push(nome);
    }
    fs.writeFileSync(alvo, conteudo, { encoding: 'utf8', mode: 0o755 });
    try { fs.chmodSync(alvo, 0o755); } catch { /* Windows */ }
  }
  return { dir, feitos };
}

function main() {
  const acao = process.argv[2];
  const i = process.argv.indexOf('--cwd');
  const cwd = i !== -1 ? path.resolve(process.argv[i + 1]) : process.cwd();
  if (acao === 'instalar') {
    const r = instalar(cwd);
    console.log(`Travas do git instaladas em ${r.dir}:\n- ${r.feitos.join('\n- ')}`);
    console.log('Valem para todos os worktrees deste repositório.');
  } else if (acao === 'conferir') {
    const r = conferir(cwd);
    if (r.ok) console.log(`Travas do git: instaladas (${r.dir}).`);
    else {
      console.log(`Travas do git: faltando ${r.faltando.join(', ')} em ${r.dir}. Rode: node "<plugin>/scripts/travas-git.mjs" instalar`);
      process.exit(1);
    }
  } else {
    console.error('Uso: node travas-git.mjs instalar | conferir [--cwd <repo>]');
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
