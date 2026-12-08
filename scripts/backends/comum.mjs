// Peças comuns aos backends externos (agy, grok): versão, flags, negação silenciosa, cota, binário.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function compararVersao(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Flags longas que o runner usa; cada uma precisa aparecer no `--help` do CLI.
export function flagsUsadas(args) {
  return [...new Set(args.filter((a) => a.startsWith('--')).map((a) => a.split('=')[0]))];
}

export function flagsAusentes(args, helpText) {
  const help = String(helpText || '');
  return flagsUsadas(args).filter((f) => !new RegExp(`(^|[\\s,])${f.replace(/[-]/g, '\\-')}([\\s=,<\\[]|$)`, 'm').test(help));
}

// Um "binário" que é script Node (.mjs/.js, ou sem extensão com shebang de node — a entrada do pacote
// npm do Kilo) roda pelo node. Os CLIs falsos dos testes funcionam igual no Windows.
export function ehScriptNode(bin) {
  const b = String(bin);
  if (/\.(mjs|cjs|js)$/i.test(b)) return true;
  if (path.extname(b)) return false;
  try {
    const fd = fs.openSync(b, 'r');
    const buf = Buffer.alloc(64);
    fs.readSync(fd, buf, 0, 64, 0);
    fs.closeSync(fd);
    return /^#!.*\bnode\b/.test(buf.toString('utf8').split('\n')[0]);
  } catch {
    return false;
  }
}

export function comoExecutar(bin, args) {
  return ehScriptNode(bin) ? [process.execPath, [bin, ...args]] : [bin, args];
}

export function rodarSimples(bin, args, timeout = 30000) {
  const [cmd, a] = comoExecutar(bin, args);
  const r = spawnSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout });
  return { status: r.status, texto: `${r.stdout || ''}\n${r.stderr || ''}`, erro: r.error };
}

export function lerVersao(texto) {
  return (String(texto).match(/(\d+\.\d+\.\d+)/) || [])[1];
}

// Aprovação negada em silêncio: o headless nega o que precisaria de aprovação e muitas vezes sai 0.
const PADRAO_NEGACAO = /(soft[- ]?denied|permission (was )?denied|not approved|requires? (user )?approval|approval (is )?required|denied by (policy|settings|rule|deny rule)|blocked by (policy|settings|rule|deny rule)|tool (call|request) (was )?(denied|rejected)|auto mode blocked)/i;

export function detectarNegacoes(stderr) {
  return String(stderr || '').split(/\r?\n/).filter((l) => PADRAO_NEGACAO.test(l));
}

// O briefing pede ao agente uma linha `NEGADO: ...` para cada ferramenta negada. É a segunda camada
// quando o CLI só avisa o próprio modelo (sem nada no stderr).
export function negacoesDeclaradas(texto) {
  return String(texto || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^NEGADO:/i.test(l));
}

// Cota/limite de uso esgotado. Nenhum dos dois CLIs documenta o formato; o padrão cobre os textos
// usuais das APIs do Google e da xAI e o smoke mostra o que aparece de fato.
const PADRAO_COTA = /(quota|resource[_ ]?exhausted|rate[- ]?limit|usage limit|limit (reached|exceeded)|too many requests|\b429\b|exhausted|cota|limite de uso)/i;

export function indicaCota(...textos) {
  return textos.some((t) => PADRAO_COTA.test(String(t || '')));
}

export function parseUltimoJson(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Aviso vazado no stdout: procura a última linha JSON válida.
    for (const line of trimmed.split(/\r?\n/).reverse()) {
      const s = line.trim();
      if (!s.startsWith('{')) continue;
      try { return JSON.parse(s); } catch { /* tenta a próxima */ }
    }
    return null;
  }
}

// Acha o executável: variável de ambiente, PATH (preferindo .exe no Windows) e caminhos padrão.
// Um .cmd/.ps1 não serve: o Node não executa .cmd sem shell, e o shell quebraria as aspas do prompt.
export function resolverBinario({ nome, envVar, env = process.env, candidatos = [] }) {
  if (env[envVar]) {
    if (fs.existsSync(env[envVar])) return env[envVar];
    throw new Error(`${envVar} aponta para caminho inexistente: ${env[envVar]}`);
  }
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(probe, [nome], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const achados = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const exe = process.platform === 'win32' ? achados.find((x) => /\.exe$/i.test(x)) : achados[0];
  if (exe && fs.existsSync(exe)) return exe;
  for (const c of candidatos) if (fs.existsSync(c)) return c;
  const soScript = achados.find((x) => /\.(cmd|bat|ps1)$/i.test(x));
  throw new Error(
    `Executável \`${nome}\` não encontrado no PATH nem em ${candidatos.join(', ') || 'caminhos padrão'}` +
    (soScript ? ` (achei só ${soScript}, que o runner não executa: aponte ${envVar} para o .exe).` : `. Instale o CLI ou defina ${envVar}.`)
  );
}

// Conferência comum de versão e flags: saída 5 do runner quando falha.
export function verificarCli({ bin, nome, args, versaoMinima, argsVersao = [['--version']], argsHelp = ['--help'] }) {
  const erros = [];
  let versao;
  for (const a of argsVersao) {
    versao = lerVersao(rodarSimples(bin, a).texto);
    if (versao) break;
  }
  if (!versao) erros.push(`Não consegui ler a versão do ${nome} (${argsVersao.map((a) => `\`${nome} ${a.join(' ')}\``).join(' / ')}).`);
  else if (versaoMinima && compararVersao(versao, versaoMinima) < 0) erros.push(`${nome} ${versao} é antigo: o harness precisa de ${versaoMinima} ou mais. Atualize o CLI.`);
  const ausentes = flagsAusentes(args, rodarSimples(bin, argsHelp).texto);
  if (ausentes.length) {
    erros.push(
      `O \`${nome} ${argsHelp.join(' ')}\` não lista: ${ausentes.join(', ')}. Sem elas o runner não garante as travas ` +
      'nem o modo de aprovação. Rode o `--smoke` e ajuste o backend.'
    );
  }
  return { ok: erros.length === 0, versao, erros, ausentes };
}
