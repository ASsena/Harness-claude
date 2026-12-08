#!/usr/bin/env node
// Conferência determinística de uma fatia implementada fora do Claude (grok ou agy).
// O orquestrador não confia só no impl-<fatia>.md que o próprio implementador escreveu.
//
//   node conferir-fatia.mjs --workdir tmp/pipeline/wi-<id> --fatia <nome> [--head <sha>] [--cwd <raiz>]
//
// Confere:
//   - impl-<fatia>.md existe e não está vazio;
//   - não há negacoes-<fatia>.txt (aprovação negada em silêncio no grok/agy);
//   - HEAD igual ao --head (a fatia não commita);
//   - o impl tem ciclo TDD com comando de teste e rótulos [visto]/[raciocinado];
//   - arquivos alterados na árvore que nenhum impl-*.md da pasta menciona.
// Imprime os comandos de teste citados no impl, para o orquestrador rodar de novo ele mesmo.
// Saída 0 = ok, 1 = problema (listado), 2 = uso errado.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RE_TESTE = /(dotnet test[^`\n]*|npx ng test[^`\n]*|ng test[^`\n]*|npx jest[^`\n]*|npm (?:run )?test[^`\n]*)/g;

export function comandosDeTeste(texto) {
  return [...new Set((String(texto).match(RE_TESTE) || []).map((c) => c.trim()))];
}

export function arquivosSemDono(alterados, textosImpl) {
  const todos = textosImpl.join('\n').replace(/\\/g, '/');
  return alterados.filter((f) => {
    const n = f.replace(/\\/g, '/');
    return !todos.includes(n) && !todos.includes(path.posix.basename(n));
  });
}

export function conferirFatia({ cwd, workdir, fatia, head }) {
  const dir = path.resolve(cwd, workdir);
  const problemas = [];
  const avisos = [];

  const implPath = path.join(dir, `impl-${fatia}.md`);
  let impl = '';
  try { impl = fs.readFileSync(implPath, 'utf8'); } catch { /* ausente */ }
  if (impl.trim().length < 80) problemas.push(`impl-${fatia}.md ausente ou vazio: o implementador não entregou a saída.`);

  const neg = path.join(dir, `negacoes-${fatia}.txt`);
  if (fs.existsSync(neg)) problemas.push(`negacoes-${fatia}.txt existe: o agente externo teve ferramentas negadas; o resultado não é confiável.`);

  const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (head) {
    const atual = git(['rev-parse', 'HEAD']);
    if (!atual.startsWith(head) && !head.startsWith(atual)) problemas.push(`HEAD mudou (${head.slice(0, 10)} → ${atual.slice(0, 10)}): a fatia commitou.`);
  }

  const testes = comandosDeTeste(impl);
  if (impl && !testes.length) problemas.push('o impl não cita nenhum comando de teste: o ciclo TDD pode não ter rodado.');
  if (impl && !/\[visto\]|\[raciocinado\]/.test(impl)) avisos.push('nenhum rótulo [visto]/[raciocinado] no impl.');

  const status = git(['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop())
    .filter((f) => !f.startsWith('tmp/') && f !== '.claude/settings.json');
  const impls = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^impl-.*\.md$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : [];
  const semDono = arquivosSemDono(status, impls);
  if (semDono.length) avisos.push(`arquivos alterados que nenhum impl-*.md menciona: ${semDono.join(', ')}`);

  return { ok: problemas.length === 0, problemas, avisos, testes, alterados: status };
}

function main() {
  const arg = (n) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : undefined; };
  const workdir = arg('--workdir');
  const fatia = arg('--fatia');
  if (!workdir || !fatia) {
    console.error('Uso: node conferir-fatia.mjs --workdir <pasta> --fatia <nome> [--head <sha>] [--cwd <raiz>]');
    process.exit(2);
  }
  const r = conferirFatia({ cwd: path.resolve(arg('--cwd') || process.cwd()), workdir, fatia, head: arg('--head') });
  console.log(`fatia ${fatia}: ${r.ok ? 'ok' : 'PROBLEMA'}`);
  for (const p of r.problemas) console.log(`  problema: ${p}`);
  for (const a of r.avisos) console.log(`  aviso: ${a}`);
  console.log(r.testes.length ? `  rode de novo:\n${r.testes.map((t) => `    ${t}`).join('\n')}` : '  rode de novo: (nenhum comando citado)');
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
