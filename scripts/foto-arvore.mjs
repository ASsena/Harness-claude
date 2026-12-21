#!/usr/bin/env node
// Fotografa a árvore de trabalho (inclusive arquivos novos) e tira o diff entre duas fotos.
// Entre a rodada 1 e a 3 do review nada está commitado: é assim que a rodada seguinte lê
// só o que o fix mudou, em vez do diff inteiro da WI.
//
//   node foto-arvore.mjs foto --workdir tmp/pipeline/wi-<id> --nome r1
//   node foto-arvore.mjs diff --workdir tmp/pipeline/wi-<id> --de r1 [--ate <nome|sha>] \
//        --saida tmp/pipeline/wi-<id>/delta-R2.diff [--arquivos a.cs b.ts] [--anexar]
//
// --anexar soma ao arquivo de saída em vez de trocar. Sem --ate, compara com a árvore de agora. --de e --ate aceitam nome de foto ou commit.
// A foto usa um índice temporário: o stage e os
// arquivos do dev não são tocados. .claude/settings.json (trava do dev) fica sempre de fora.
// Rode na raiz do repositório. Saída: 0 ok; 1 erro (foto ausente ou podada pelo git: passe o
// diff inteiro ao revisor); 2 uso.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SETTINGS = '.claude/settings.json';
const NOME_OK = /^[A-Za-z0-9._-]+$/;

function git(cwd, args, env) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
  });
}

// Hash de uma tree com o estado atual da árvore de trabalho.
export function fotografar(cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foto-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    // Parte do índice real (cópia) para o git reaproveitar os hashes e não reler tudo.
    const real = path.resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'index']).trim());
    if (fs.existsSync(real)) fs.copyFileSync(real, env.GIT_INDEX_FILE);
    else git(cwd, ['read-tree', 'HEAD'], env);
    git(cwd, ['add', '-A', '--', '.'], env);
    return git(cwd, ['write-tree'], env).trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const arquivoFotos = (workdir) => path.join(workdir, 'fotos.json');

function lerFotos(workdir) {
  try { return JSON.parse(fs.readFileSync(arquivoFotos(workdir), 'utf8')); } catch { return {}; }
}

export function guardarFoto(cwd, workdir, nome) {
  if (!NOME_OK.test(nome || '')) throw new Error(`nome de foto inválido: ${nome}`);
  const tree = fotografar(cwd);
  const fotos = lerFotos(workdir);
  fotos[nome] = tree;
  fs.mkdirSync(workdir, { recursive: true });
  fs.writeFileSync(arquivoFotos(workdir), `${JSON.stringify(fotos, null, 2)}\n`);
  return tree;
}

function resolver(cwd, workdir, ref) {
  const alvo = lerFotos(workdir)[ref] || ref;
  try {
    return git(cwd, ['rev-parse', '--verify', '--quiet', `${alvo}^{tree}`]).trim();
  } catch {
    throw new Error(`foto ou commit "${ref}" não existe mais no git. Use o diff inteiro da baseline nesta revisão.`);
  }
}

export function diffEntre(cwd, workdir, { de, ate, arquivos = [] }) {
  const a = resolver(cwd, workdir, de);
  const b = ate ? resolver(cwd, workdir, ate) : fotografar(cwd);
  const alvo = ['--', ...(arquivos.length ? arquivos : ['.']), `:(exclude)${SETTINGS}`];
  return {
    texto: git(cwd, ['diff', '--no-color', '--no-ext-diff', '-M', a, b, ...alvo]),
    nomes: git(cwd, ['-c', 'core.quotepath=false', 'diff', '--name-only', a, b, ...alvo]).split('\n').filter(Boolean),
  };
}

function main(argv) {
  const [acao, ...resto] = argv;
  const opts = { arquivos: [] };
  const anexar = resto.includes('--anexar');
  resto.splice(0, resto.length, ...resto.filter((a) => a !== '--anexar'));
  for (let i = 0; i < resto.length; i++) {
    if (resto[i] === '--arquivos') { while (resto[i + 1] && !resto[i + 1].startsWith('--')) opts.arquivos.push(resto[++i]); }
    else if (resto[i].startsWith('--')) opts[resto[i].slice(2)] = resto[++i];
  }
  const cwd = process.cwd();
  if (acao === 'foto' && opts.workdir && opts.nome) {
    console.log(`foto ${opts.nome}: ${guardarFoto(cwd, opts.workdir, opts.nome)}`);
    return 0;
  }
  if (acao === 'diff' && opts.workdir && opts.de && opts.saida) {
    const { texto, nomes } = diffEntre(cwd, opts.workdir, opts);
    (anexar ? fs.appendFileSync : fs.writeFileSync)(opts.saida, texto);
    console.log(`${opts.saida}: ${nomes.length} arquivo(s), ${texto ? texto.split('\n').length : 0} linhas`);
    for (const n of nomes) console.log(`  ${n}`);
    return 0;
  }
  console.error('uso: foto-arvore.mjs foto --workdir <dir> --nome <n> | diff --workdir <dir> --de <n|sha> [--ate <n|sha>] --saida <arq> [--arquivos …]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.stderr || e.message); process.exitCode = 1; }
}
