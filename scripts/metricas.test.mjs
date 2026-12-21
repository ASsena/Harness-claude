import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { achadosDoRelatorio, custo, etapa, painelHtml, revisaoDaPasta, temposDaWi, tokensDaWi, uniao } from './metricas.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'metricas.mjs');

describe('metricas: custo e etapas', () => {
  it('custa pelo preço de tabela e ignora Grok e Gemini', () => {
    const opus = { modelo: 'claude-opus-5-6', input: 1e6, cache_escrita: 1e6, cache_leitura: 1e6, output: 1e6 };
    assert.equal(custo(opus), 4 + 5 + 0.2 + 20);
    assert.equal(custo({ ...opus, modelo: 'claude-sonnet-5-5' }), 2 + 2.5 + 0.1 + 10);
    assert.equal(custo({ ...opus, modelo: 'xai/grok-4.6' }), 0);
  });

  it('agrupa fases e agentes em etapas', () => {
    assert.equal(etapa('implementacao-onda-2', 'harness:execute-task-agent'), 'implementação');
    assert.equal(etapa('fix-R1', 'harness:fix-task-agent'), 'revisão e correção');
    assert.equal(etapa('esteira-C2', 'harness:pr-agent'), 'PR e esteira');
    assert.equal(etapa('sessão', 'harness:mockup-agent'), 'mockup');
    assert.equal(etapa('sessão', 'thread-principal'), 'thread principal');
  });

  it('soma tokens só da WI, inclusive fatias adicionais', () => {
    const linhas = [
      { wi: '42', fase: 'review-R1', agente: 'harness:code-reviewer-agent', modelo: 'claude-opus-5-6', input: '1000000', cache_escrita: '0', cache_leitura: '0', output: '0', contexto_total: '1000000', chamadas: '3' },
      { wi: '42-adicional-1', fase: 'implementacao-onda-1', agente: 'harness:execute-task-agent', modelo: 'xai/grok-4.6', input: '500', cache_escrita: '0', cache_leitura: '0', output: '0', contexto_total: '500', chamadas: '1' },
      { wi: '420', fase: 'review-R1', agente: 'x', modelo: 'claude-opus-5-6', input: '9', contexto_total: '9' },
    ];
    const t = tokensDaWi(linhas, '42');
    assert.equal(t.usd, 4);
    assert.equal(t.contextoClaude, 1000000);
    assert.equal(t.contextoExterno, 500);
    assert.equal(t.porEtapa['revisão e correção'].chamadas, 3);
  });
});

describe('metricas: tempo e perguntas', () => {
  it('une intervalos sem contar duas vezes os aninhados', () => {
    assert.equal(uniao([[0, 10000], [2000, 5000], [20000, 30000]]), 20);
  });

  it('separa espera, esteira e harness; conta perguntas, reformuladas e mockup', () => {
    const t = (h) => `2026-12-01T${String(h).padStart(2, '0')}:00:00Z`;
    const linhas = [
      { wi: '42', fase: 'pipeline', tipo: 'trabalho', inicio: t(0), fim: t(10), status: 'ok', nota: '' },
      { wi: '42', fase: 'review-R1', tipo: 'trabalho', inicio: t(1), fim: t(2), status: 'ok', nota: '' },
      { wi: '42', fase: 'pergunta', tipo: 'espera', inicio: t(3), fim: t(4), status: 'ok', nota: 'reformulada: icones' },
      { wi: '42', fase: 'escalacao-produto', tipo: 'espera', inicio: t(4), fim: t(5), status: 'ok', nota: '' },
      { wi: '42', fase: 'portao-mockup', tipo: 'espera', inicio: t(0), fim: t(0), status: 'ok', nota: 'ajuste: 3 itens' },
      { wi: '42', fase: 'portao-mockup', tipo: 'espera', inicio: t(1), fim: t(1), status: 'ok', nota: 'aprovado' },
      { wi: '42', fase: 'portao-mockup', tipo: 'espera', inicio: t(9), fim: t(9), status: 'ok', nota: 'aprovado (adicional)' },
      { wi: '42', fase: 'esteira', tipo: 'esteira', inicio: t(8), fim: t(10), status: 'ok', nota: '' },
    ];
    const r = temposDaWi(linhas, '42');
    assert.equal(r.totalSeg, 10 * 3600);
    assert.equal(r.esperaSeg, 2 * 3600);
    assert.equal(r.esteiraSeg, 2 * 3600);
    assert.equal(r.harnessSeg, 6 * 3600);
    assert.equal(r.perguntas, 2);
    assert.equal(r.reformuladas, 1);
    assert.equal(r.portoes, 3);
    assert.deepEqual(r.mockup, { rodadasPortao: 2, aprovado: true, aprovadoDePrimeira: false });
  });
});

describe('metricas: achados e rodadas', () => {
  it('lê achados novos por cor e eixo, sem o status dos anteriores', () => {
    const texto = [
      '## Status dos achados anteriores',
      '### 🔴 Bloqueantes',
      '- **R1-01** [Spec] já corrigido',
      '## Achados desta rodada',
      '### 🔴 Bloqueantes',
      '- **R2-01** [Correção] quebra no vazio',
      '### 🟡 Importantes',
      '- **R2-02** [Standards/Spec] nome fora do padrão',
      '### 🔵 Produto (perguntas ao dev, não vão para fix)',
      '- (nenhum)',
      '## Veredicto',
      '- **R2-99** [Spec] fora de seção',
    ].join('\n');
    const a = achadosDoRelatorio(texto, 'review-R2.md');
    assert.deepEqual(a.map((x) => [x.id, x.cor, x.eixo, x.origem]), [
      ['R2-01', 'vermelho', 'Correção', 'review rodada 2+'],
      ['R2-02', 'amarelo', 'Standards', 'review rodada 2+'],
    ]);
  });

  it('lê a cor do fim da linha no pré-review e o eixo Visual no relatório visual', () => {
    const pre = achadosDoRelatorio('## Deixados para o review\n- PV1-01 `a.ts:3` — falta guarda — 🟡\n## Testes rodados\n- PV1-09 x — 🔴', 'pre-review-1.md');
    assert.deepEqual(pre.map((x) => [x.id, x.cor, x.origem]), [['PV1-01', 'amarelo', 'pré-review']]);
    const vis = achadosDoRelatorio('## Achados\n### 🔴 Bloqueantes\n- **V1-01** [Visual] chip some', 'visual-R1.md');
    assert.deepEqual(vis.map((x) => [x.id, x.eixo, x.origem]), [['V1-01', 'Visual', 'visual']]);
  });

  it('conta rodadas pelos arquivos do WorkDir, inclusive fatias adicionais', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metricas-'));
    try {
      const w = (n, s = '') => fs.writeFileSync(path.join(dir, n), s);
      w('review-R1-A.md', '## Achados desta rodada\n### 🟡 Importantes\n- **R1-A01** [Spec] x');
      w('review-R2.md'); w('review-final-1.md'); w('fix-R1-g1.md'); w('fix-R1-g1-test.log');
      w('fix-B1-g1.md'); w('fix-C2-g1.md'); w('esteira-C1.md'); w('escalacao-E1.md');
      fs.mkdirSync(path.join(dir, 'adicional-1-x'));
      fs.writeFileSync(path.join(dir, 'adicional-1-x', 'fix-R1-g1.md'), '');
      const r = revisaoDaPasta(dir);
      assert.deepEqual(
        [r.rodadas.review, r.rodadas.revisaoFinal, r.rodadas.fixes, r.rodadas.correcoesCompilacao, r.rodadas.correcoesEsteira, r.rodadas.escalacoes],
        [2, 1, 2, 1, 1, 1],
      );
      assert.deepEqual(r.achados.porCor, { amarelo: 1 });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('metricas: CLI', () => {
  it('grava resumo, escape e painel a partir dos CSVs', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'metricas-home-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'metricas-cwd-'));
    try {
      const b = path.join(home, '.claude', 'brixbroker');
      fs.mkdirSync(b, { recursive: true });
      fs.writeFileSync(path.join(b, 'pipeline-tokens.csv'), '\uFEFFrun_id;wi;quando;fase;agente;agent_id;modelo;chamadas;input;cache_escrita;cache_leitura;output;contexto_total\r\nr;42;q;review-R1;harness:code-reviewer-agent;a;claude-opus-5-6;2;1000000;0;0;0;1000000\r\n');
      fs.writeFileSync(path.join(b, 'pipeline-tempos.csv'), '\uFEFFrun_id;wi;fase;tipo;inicio;fim;duracao_seg;duracao;status;nota\r\nr;42;pipeline;trabalho;2026-12-01T00:00:00Z;2026-12-01T01:00:00Z;3600;1h;ok;\r\n');
      const wd = path.join(cwd, 'tmp', 'pipeline', 'wi-42');
      fs.mkdirSync(wd, { recursive: true });
      fs.writeFileSync(path.join(wd, 'wi-resumo.md'), '# WI 42\n\n**Título:** Aba de anexos\n');
      const env = { ...process.env, HOME: home, USERPROFILE: home };
      const run = (...a) => spawnSync(process.execPath, [SCRIPT, ...a, '--cwd', cwd], { encoding: 'utf8', env });
      assert.equal(run('escape', '--wi', '42', '--descricao', 'anexo; some', '--cor', '🔴').status, 0);
      const r = run('resumo', '--wi', '42');
      assert.equal(r.status, 0, r.stderr);
      const json = JSON.parse(fs.readFileSync(path.join(b, 'metricas', 'wi-42.json'), 'utf8'));
      assert.equal(json.titulo, 'Aba de anexos');
      assert.equal(json.tokens.usd, 4);
      assert.equal(json.escapes.total, 1);
      assert.equal(json.escapes.itens[0].descricao, 'anexo, some');
      assert.equal(json.tempo.totalSeg, 3600);
      assert.match(fs.readFileSync(path.join(wd, 'metricas.md'), 'utf8'), /Custo Claude:\*\* \$4\.00/);
      const out = path.join(cwd, 'painel.html');
      assert.equal(run('painel', '--out', out).status, 0);
      const html = fs.readFileSync(out, 'utf8');
      assert.match(html, /Aba de anexos/);
      assert.match(html, /\$4\.00/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('o painel escapa HTML do título', () => {
    const m = { wi: '1', titulo: '<b>x</b>', tokens: { usd: 0, porEtapa: {}, porAgente: {} }, revisao: { review: 0, revisaoFinal: 0, fixes: 0, escalacoes: 0, correcoesEsteira: 0 }, achados: { porCor: {} }, escapes: { total: 0, pegosNaEsteira: 0 }, perguntas: { total: 0, reformuladas: 0 }, mockup: null, tempo: {} };
    assert.doesNotMatch(painelHtml([m]), /<b>x<\/b>/);
  });
});
