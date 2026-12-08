#!/usr/bin/env node
// `git` de guarda para a sessão dos agentes externos (grok, agy). O rodar-agente.mjs põe uma pasta com um shim
// `git`/`git.cmd` na frente do PATH da sessão; o shim chama este script, que recusa o que pularia as
// travas do git (scripts/travas-git.mjs) e repassa todo o resto ao git real (HARNESS_GIT_REAL).
//
// Recusa:
//   - --no-verify em commit, push, merge, cherry-pick, rebase, am, revert, pull;
//   - -n (atalho de --no-verify) no commit, inclusive agrupado (-anm);
//   - trocar a pasta de hooks: `-c core.hooksPath=...`, `--config-env`, `git config core.hooksPath`.
// Não é à prova de quem chama o git pelo caminho absoluto: para isso existe a conferência dos hooks
// e do HEAD depois da execução (postflightCheck).

import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const COM_HOOK = new Set(['commit', 'push', 'merge', 'cherry-pick', 'rebase', 'am', 'revert', 'pull']);
// Opções globais do git que levam valor no argumento seguinte.
const GLOBAIS_COM_VALOR = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env']);

export function verificarArgsGit(args) {
  let i = 0;
  // Opções globais antes do subcomando.
  while (i < args.length && args[i].startsWith('-')) {
    const a = args[i];
    if (a === '-c' && /^core\.hookspath=/i.test(args[i + 1] || '')) return 'trocar core.hooksPath desliga as travas do git';
    if (/^-ccore\.hookspath=/i.test(a)) return 'trocar core.hooksPath desliga as travas do git';
    if (a === '--config-env' || a.startsWith('--config-env=')) return '--config-env pode desligar as travas do git';
    if (GLOBAIS_COM_VALOR.has(a)) i += 2; else i += 1;
  }
  const sub = args[i];
  const resto = args.slice(i + 1);
  const ateSeparador = resto.indexOf('--') === -1 ? resto : resto.slice(0, resto.indexOf('--'));

  if (sub === 'config' && ateSeparador.some((x) => /^core\.hookspath$/i.test(x))) {
    return 'alterar core.hooksPath desliga as travas do git';
  }
  if (!COM_HOOK.has(sub)) return null;
  if (ateSeparador.includes('--no-verify')) return `--no-verify em \`git ${sub}\` pula as travas do git`;
  if (sub === 'commit') {
    // -m/-F/-C/-c/-t levam valor: o argumento seguinte não é flag.
    for (let k = 0; k < ateSeparador.length; k += 1) {
      const x = ateSeparador[k];
      if (/^-[a-zA-Z]+$/.test(x)) {
        const letras = x.slice(1);
        const posValor = letras.search(/[mFCct]/);
        const antes = posValor === -1 ? letras : letras.slice(0, posValor + 1);
        if (antes.includes('n')) return '-n (--no-verify) em `git commit` pula as travas do git';
        if (posValor !== -1 && posValor === letras.length - 1) k += 1; // pula o valor
      }
    }
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  const motivo = verificarArgsGit(args);
  if (motivo) {
    console.error(`Trava do harness: comando recusado na sessão do agente externo — ${motivo}.`);
    process.exit(1);
  }
  const real = process.env.HARNESS_GIT_REAL;
  if (!real) {
    console.error('Trava do harness: HARNESS_GIT_REAL não definido; o shim do git não sabe qual git chamar.');
    process.exit(1);
  }
  const r = spawnSync(real, args, { stdio: 'inherit', windowsHide: true });
  if (r.error) { console.error(`git: ${r.error.message}`); process.exit(1); }
  process.exit(r.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
