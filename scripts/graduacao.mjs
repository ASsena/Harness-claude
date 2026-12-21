#!/usr/bin/env node
// Parte mecânica da graduação: o que não pede julgamento roda aqui e devolve poucas linhas.
// Rode na raiz do repositório.
//
//   node graduacao.mjs pre-review  --workdir <dir> --plano <p> --baseline <sha>
//   node graduacao.mjs compilar    --workdir <dir> --base <sha> --n <n>
//   node graduacao.mjs conferir-pr --workdir <dir> --sha-master <sha>
//   node graduacao.mjs pedido      --workdir <dir> --n <n> --wi <id> --por-que "<texto>" [--titulo "<t>" | --pr <id>]
//
// pre-review: até `pre_review.voltas_max` voltas do pré-review externo; grava pre-review.json.
// compilar:   roda os comandos de <workdir>/compilacao.json que o diff alcança; log em
//             build-B<n>.log; imprime só as linhas de erro. 0 verde, 1 vermelho.
// conferir-pr: conferências antes de pedir o push. 0 ok, 1 falha.
// pedido:     grava remoto-P<n>.md com os comandos exatos (e pr-body.json quando há --titulo).
//
// Nenhum subcomando faz commit, push ou escreve no remoto.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = '.claude/settings.json';

const git = (args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\s+$/, '');
const linhas = (s) => s.split('\n').filter(Boolean);
const ler = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

function alterados(base) {
  return [...new Set([
    ...linhas(git(['diff', '--name-only', base])),
    ...linhas(git(['ls-files', '--others', '--exclude-standard'])),
  ])].filter((f) => f !== SETTINGS);
}

// ---------- compilar ----------

// "quando": prefixos de caminho; "!" na frente exclui. Sem "quando", o comando sempre roda.
export function alcanca(quando, arquivos) {
  if (!quando?.length) return true;
  const sim = quando.filter((q) => !q.startsWith('!'));
  const nao = quando.filter((q) => q.startsWith('!')).map((q) => q.slice(1));
  return arquivos.some((f) => sim.some((q) => f.startsWith(q)) && !nao.some((q) => f.startsWith(q)));
}

export function linhasDeErro(texto, max = 40) {
  const re = /\berror\b|✖|\bNOVA\b|CRESCEU|CONFIG PROIBIDA|SUPRESSÃO INVÁLIDA/i;
  const semErro = /\b0 errors?\b|\b0 erro/i;
  const vistas = new Set();
  for (const l of texto.split(/\r?\n/)) if (re.test(l) && !semErro.test(l)) vistas.add(l.trim().slice(0, 300));
  const todas = [...vistas];
  return { linhas: todas.slice(0, max), resto: Math.max(0, todas.length - max) };
}

function compilar({ workdir, base, n }) {
  const cfg = JSON.parse(ler(path.join(workdir, 'compilacao.json')) || 'null');
  if (!cfg?.comandos?.length) { console.error(`${workdir}/compilacao.json ausente ou sem "comandos": descubra os comandos da esteira primeiro.`); return 2; }
  const arquivos = alterados(base);
  const log = path.join(workdir, `build-B${n}.log`);
  fs.writeFileSync(log, '');
  let vermelho = false; let rodou = 0;
  for (const c of cfg.comandos) {
    if (!alcanca(c.quando, arquivos)) { console.log(`pulado  ${c.cmd}`); continue; }
    rodou++;
    const t0 = Date.now();
    const r = spawnSync(c.cmd, { shell: true, cwd: c.cwd || '.', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const saida = `${r.stdout || ''}${r.stderr || ''}${r.error ? `\nerror: ${r.error.message}` : ''}`;
    fs.appendFileSync(log, `\n$ ${c.cmd}   (em ${c.cwd || '.'})\n${saida}\n[saída ${r.status}]\n`);
    const ok = r.status === 0;
    console.log(`${ok ? 'ok     ' : 'FALHA  '} ${c.cmd} (${Math.round((Date.now() - t0) / 1000)}s)`);
    if (!ok) {
      vermelho = true;
      const e = linhasDeErro(saida);
      const mostra = e.linhas.length ? e.linhas : saida.trim().split(/\r?\n/).slice(-15);
      for (const l of mostra) console.log(`    ${l}`);
      if (e.resto) console.log(`    … mais ${e.resto} em ${log}`);
    }
  }
  console.log(`B${n}: ${vermelho ? 'VERMELHO' : 'VERDE'} (${rodou} comando(s), log em ${log})`);
  return vermelho ? 1 : 0;
}

// ---------- pre-review ----------

// O que fazer com cada volta. Separado do processo para dar para testar.
export function decidirVolta({ codigo, veredito }) {
  if (codigo === 0) {
    if (veredito === 'corrigiu') return { segue: true, estado: 'corrigiu' };
    if (veredito === 'limpo' || veredito === 'parou') return { segue: false, estado: veredito };
    return { segue: false, estado: 'interrompido: relatório sem veredito' };
  }
  if (codigo === 3) return { segue: false, estado: 'violação de trava', saida: 3 };
  if (codigo === 4) return { segue: false, estado: 'não confiável: permissão negada na sessão' };
  if (codigo === 2 || codigo === 5 || codigo === 6) return { segue: false, estado: 'pulado: nenhum backend pôde trabalhar' };
  return { segue: false, estado: `interrompido: saída ${codigo}` };
}

export const lerVeredito = (txt) => (/^\W*veredito\W*:\W*(limpo|corrigiu|parou)/im.exec(txt || '') || [])[1]?.toLowerCase();

function node(script, args) {
  return spawnSync(process.execPath, [path.join(RAIZ, 'scripts', script), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function preReview({ workdir, plano, baseline }) {
  const grava = (o) => { fs.writeFileSync(path.join(workdir, 'pre-review.json'), `${JSON.stringify(o, null, 2)}\n`); console.log(`pre_review: ${o.voltas}/${o.max} ${o.estado}${o.backend ? ` (${o.backend})` : ''}`); };
  const max = Number(node('modelos.mjs', ['--voltas-pre-review']).stdout.trim()) || 0;
  const quem = node('modelos.mjs', ['pre-review']).stdout.trim();
  if (!max || !quem || quem.startsWith('nenhum')) { grava({ voltas: 0, max, estado: 'pulado: config' }); return 0; }
  let fim; let backend = ''; let k = 0;
  do {
    k++;
    const pedido = path.join(workdir, `pedido-pre-review-${k}.md`);
    const saida = path.join(workdir, `pre-review-${k}.md`).replace(/\\/g, '/');
    fs.writeFileSync(pedido, [
      `Pré-review, volta ${k} de ${max}.`, `- Plano: ${plano}`, `- Baseline (SHA-base): ${baseline}`,
      `- Regras da WI: ${workdir}/regras-wi.md (se existir)`, `- Saída: ${saida}`,
      '- Testes só dirigidos (--filter ou spec único); nunca run-gate.ps1 nem suíte inteira.',
      `- Nunca edite ${SETTINGS} nem o ponha em stage; se platform/** estiver travado, pare e registre.`, '',
    ].join('\n'));
    const r = node('rodar-agente.mjs', ['--agente', 'pre-review', '--workdir', workdir, '--prompt-arquivo', pedido]);
    fs.writeFileSync(path.join(workdir, `pre-review-${k}.log`), `${r.stdout || ''}\n--- stderr\n${r.stderr || ''}`);
    backend = [...`${r.stdout}\n${r.stderr}`.matchAll(/backend=(\w+)/g)].pop()?.[1] || backend;
    const txt = ler(saida);
    fim = decidirVolta({ codigo: r.status ?? -1, veredito: lerVeredito(txt) });
    console.log(`volta ${k}: ${fim.estado}`);
    for (const l of linhas(txt || '').filter((x) => /PV\d+-\d+/.test(x)).slice(0, 15)) console.log(`  ${l.slice(0, 160)}`);
  } while (fim.segue && k < max);
  grava({ voltas: k, max, estado: fim.estado, backend });
  return fim.saida || 0;
}

// ---------- conferir-pr ----------

function conferirPr({ workdir, 'sha-master': shaMaster }) {
  const res = [];
  const confere = (ok, nome, det) => res.push([ok, nome, det]);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  confere(!['master', 'main', 'HEAD'].includes(branch), 'branch', branch);
  const sujo = linhas(git(['status', '--porcelain'])).filter((l) => l.slice(3) !== SETTINGS);
  confere(!sujo.length, 'árvore limpa', sujo.slice(0, 10).join('; ') || `fora ${SETTINGS}`);
  const trava = git(['log', '--oneline', 'master..HEAD', '--', SETTINGS]);
  confere(!trava, `${SETTINGS} fora dos commits`, trava || 'nenhum commit');
  let contem = false;
  try { git(['merge-base', '--is-ancestor', shaMaster, 'HEAD']); contem = true; } catch { /* não é ancestral */ }
  confere(contem, 'master integrada', shaMaster);
  // A última checagem verde tem de ser mais nova que o último commit de código que não seja só o merge/commit dela.
  const logs = fs.readdirSync(workdir).filter((f) => /^build-B\d+\.log$/.test(f)).map((f) => fs.statSync(path.join(workdir, f)).mtimeMs);
  const mudou = alterados(shaMaster).map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } });
  confere(logs.length > 0 && Math.max(...logs) >= Math.max(0, ...mudou), 'compilação depois da última mudança', logs.length ? '' : 'nenhum build-B<n>.log');
  for (const [ok, n, d] of res) console.log(`${ok ? 'OK   ' : 'FALHA'} ${n}${d ? `: ${d}` : ''}`);
  return res.every(([ok]) => ok) ? 0 : 1;
}

// ---------- pedido de alteração no remoto ----------

// A descrição diz o que a entrega faz. Comentário do processo vai para o relatório ao dev.
export function comentarioNaDescricao(texto) {
  const re = /\b(?:R\d+-[AB]?\d+|RF\d-\d+|V[MF]?\d[\d.]*-\d+|R[MCE]\d[\d.]*-\d+|[EMCB]\d+-\d+|PV\d+-\d+)\b|🔴|🟡|🧹|🔵|🤖|Generated with|^\W*(?:Revis[ãa]o|Esteira|Pend[êe]ncias?|D[íi]vidas?|Sugest(?:ão|ões))\b/imu;
  return texto.split(/\r?\n/).filter((l) => re.test(l));
}

export function textoPedido({ n, branch, commits, porQue, trava, wi, pr, titulo, workdir, plugin }) {
  const cria = Boolean(titulo);
  const criar = `node "${plugin}/scripts/criar-pr.mjs" --corpo ${workdir}/pr-body.json --descricao ${workdir}/pr-descricao.md --saida ${workdir}/pr-criado.json`;
  return [
    `# Pedido de alteração no remoto — P${n}`, '',
    `- **Tipo:** ${cria ? 'push + criação do PR' : `push (atualiza o PR #${pr})`}`,
    `- **Branch:** ${branch} → origin/${branch} (alvo do PR: master)`,
    '- **Commits que sobem:**', ...commits.map((c) => `  - ${c}`),
    `- **Por quê:** ${porQue}`,
    `- **Efeito:** a esteira do PR roda; quem a política de revisores indicar é notificado; o PR fica vinculado à WI ${wi}`,
    '- **Como desfazer:** o dev abandona o PR e apaga a branch remota (o agente não faz); o código local não muda',
    `- **Trava de \`platform/**\`:** ${trava}; \`${SETTINGS}\` fora de todos os commits`,
    ...(cria ? [`- **PR:** título "${titulo}", descrição em \`pr-descricao.md\`, rascunho: não, auto-complete: não`] : []),
    '', '## Comandos exatos', `1. \`git push -u origin ${branch}\``, ...(cria ? [`2. \`${criar}\``] : []),
    '', 'Decisão do dev:', '',
  ].join('\n');
}

function pedido({ workdir, n, wi, titulo, pr, 'por-que': porQue }) {
  if (!titulo === !pr) { console.error('passe --titulo (cria o PR) ou --pr <id> (só push), um dos dois'); return 2; }
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (['master', 'main', 'HEAD'].includes(branch)) { console.error(`na ${branch}: nada a pedir`); return 1; }
  if (git(['log', '--oneline', 'master..HEAD', '--', SETTINGS])) { console.error(`${SETTINGS} está em commit da branch: pare e avise o dev`); return 1; }
  if (titulo) {
    const desc = ler(path.join(workdir, 'pr-descricao.md'));
    if (!desc || desc.length > 4000) { console.error(`pr-descricao.md ${desc ? `tem ${desc.length} caracteres (máx 4000)` : 'não existe'}`); return 1; }
    const comentarios = comentarioNaDescricao(desc);
    if (comentarios.length) { console.error(`pr-descricao.md tem comentário do processo (vai para o relatório ao dev, não para o PR):\n  ${comentarios.slice(0, 5).join('\n  ')}`); return 1; }
    fs.writeFileSync(path.join(workdir, 'pr-body.json'), JSON.stringify({
      sourceRefName: `refs/heads/${branch}`, targetRefName: 'refs/heads/master', title: titulo, workItemRefs: [{ id: String(wi) }], isDraft: false,
    }));
  }
  let base = 'master';
  try { git(['rev-parse', '--verify', '--quiet', `origin/${branch}`]); base = `origin/${branch}`; } catch { /* nunca subiu */ }
  let trava = 'desconhecida';
  try {
    const deny = JSON.parse(ler(SETTINGS))?.permissions?.deny || [];
    trava = ['Edit(platform/**)', 'Write(platform/**)'].every((r) => deny.includes(r)) ? 'ativa' : 'liberada';
  } catch { /* sem settings */ }
  const arq = path.join(workdir, `remoto-P${n}.md`);
  if (fs.existsSync(arq)) { console.error(`${arq} já existe: use o próximo número`); return 1; }
  fs.writeFileSync(arq, textoPedido({
    n, branch, wi, titulo, pr, porQue, trava, workdir: workdir.replace(/\\/g, '/').replace(/\/$/, ''), plugin: RAIZ.replace(/\\/g, '/'),
    commits: linhas(git(['log', '--oneline', `${base}..HEAD`])),
  }));
  console.log(`${arq} gravado (trava ${trava})`);
  return 0;
}

// ---------- linha de comando ----------

const ACOES = {
  'pre-review': [preReview, ['workdir', 'plano', 'baseline']],
  compilar: [compilar, ['workdir', 'base', 'n']],
  'conferir-pr': [conferirPr, ['workdir', 'sha-master']],
  pedido: [pedido, ['workdir', 'n', 'wi', 'por-que']],
};

function main(argv) {
  const [acao, ...resto] = argv;
  const o = {};
  for (let i = 0; i < resto.length; i += 2) o[resto[i].replace(/^--/, '')] = resto[i + 1];
  const [fn, precisa] = ACOES[acao] || [];
  const falta = precisa?.filter((k) => !o[k]);
  if (!fn || falta.length) { console.error(fn ? `${acao}: falta ${falta.map((k) => `--${k}`).join(', ')}` : `uso: graduacao.mjs ${Object.keys(ACOES).join('|')} …`); return 2; }
  return fn(o);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(e.stderr || e.message); process.exitCode = 1; }
}
