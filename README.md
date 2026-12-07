# Harness

Marketplace de plugins com os agentes e skills do meu pipeline de desenvolvimento.
O próprio repositório é o plugin `harness`, publicado no marketplace `assena`.

```
.claude-plugin/
  marketplace.json   ← catálogo (aponta para a raiz como plugin)
  plugin.json        ← manifesto do plugin "harness"
agents/              ← subagentes (harness:<nome>)
skills/<nome>/SKILL.md  ← skills (/harness:<nome>)
```

## Instalar

**Claude Code (CLI)**

```
/plugin marketplace add ASsena/Harness-claude
/plugin install harness@assena
```

Ou pelo shell: `claude plugin marketplace add ASsena/Harness-claude && claude plugin install harness@assena`.

**App Claude (claude.ai)**

Settings → Customize → Plugins → aba **Added** → **Add Marketplace** → adicionar a partir de repositório →
`https://github.com/ASsena/Harness-claude` → **Sync** → instalar `harness`.
Plugins ativados na conta claude.ai também chegam ao Claude Code quando você está logado com a mesma conta.

## Usar

Tudo fica com o prefixo do plugin:

| O quê | Como chamar |
| --- | --- |
| **1. Preparar** uma WI (mockup, plano, pré-análise, ondas, portões) | `claude --agent harness:plan-task-agent "<WI>"` |
| **2. Executar** a WI preparada (numa sessão nova) | `claude --agent harness:pipeline-agent "executar wi-<id>"` |
| Fatia nova numa WI já executada | preparo: `claude --agent harness:plan-task-agent "adicionar fatia wi-<id>: <demanda>"` → execução: `claude --agent harness:pipeline-agent "executar wi-<id> adicional-<n>"` |
| A branch andou depois do preparo | `claude --agent harness:plan-task-agent "revalidar wi-<id>"` |
| Só o plano, sem o preparo completo | `/harness:plan-task <WI>` |
| Mockup de tela de uma WI (sai como artefato) | roda dentro do preparo, no subagente `mockup-agent`; avulso: `/harness:mockup-task <WI>` |
| Conferir a tela contra o mockup | roda na graduação quando o plano tem `visual_reference`; avulso: `/harness:verify-visual <plano>` |
| Apoio (carregadas pelas outras) | `harness:plan-for-cursor` (régua do plano), `harness:grilling` (perguntas uma por vez), `harness:domain-modeling` (vocabulário e ADR) |
| Skills avulsas | `/harness:spec-task`, `/harness:audit-task`, `/harness:revise`, `/harness:execute-implement`… |
| Subagentes | `harness:mockup-agent`, `harness:execute-task-agent`, `harness:graduation-agent`, `harness:code-reviewer-agent`, `harness:fix-task-agent`, `harness:visual-check-agent` |

## Preparo × execução

O ciclo de uma WI roda em **duas sessões**:

1. **Preparo** (`plan-task-agent`): master em dia, branch, mockup + portão, plano, pré-análise, grafo de ondas + portão do plano, commit do plano. Entrega em `tmp/pipeline/wi-<id>/`: `estado.md` (`pronto para execução`), `preflight.md`, `ondas.md`.
2. **Execução** (`pipeline-agent`): confere a entrega com `scripts/conferir-entrega.mjs` (estado, portões registrados, plano intacto, SHA-base coerente, `HEAD` igual ao do preparo), confere se a trava de `platform/**` está liberada, implementa por ondas e chama o `graduation-agent`. Não planeja, não faz mockup, não edita o plano — se achar 🔴/🟡 no plano, para e pede `revalidar wi-<id>` no preparo.

O preparo faz **dois commits**: insumos (spec criada ou alterada) e depois o plano. O SHA-base do manifesto é o `HEAD` entre os dois — o único commit entre ele e a execução é o do plano, só em `.cursor/plans/**`.

## Modelos: Claude planeja e revisa, Antigravity implementa

`harness.config.json` diz qual backend roda cada agente; `node scripts/modelos.mjs <agente>` responde `claude` ou `agy <modelo>`.

| Agente | Padrão hoje | Por quê |
| --- | --- | --- |
| `plan-task`, `code-reviewer` | Claude Opus | julgamento; o review por outro modelo pega o que o autor (Gemini) não pega |
| `pipeline` | Claude Sonnet (era Opus) | só confere, dispara ondas e espera; a sessão inteira relê o contexto a cada chamada, então o modelo dela pesa muito. Para voltar ao Opus: `model: opus` no frontmatter de `agents/pipeline-agent.md` |
| `graduation`, `mockup`, `visual-check` | Claude Sonnet | orquestração com `SendMessage`, hook `trava-remoto`, artefato e Playwright MCP |
| `execute-task` | **Antigravity** `gemini-4-neon-high` (`scripts/rodar-gemini.mjs`) | volume de código, com travas de branch, `platform/**`, commit e push |
| `fix-task` | Claude Sonnet (tem runner `agy`, desligado) | entra no `agy` depois da medição (abaixo) |

Os quatro com runner `agy` são `execute-task`, `fix-task`, `mockup` e `graduation`; os outros sempre rodam no Claude. A graduação no `agy` existe mas não é recomendada: perde o `SendMessage` e o hook `trava-remoto`, e precisa chamar o reviewer por `claude -p`. Nesse modo o `scripts/rodar-claude.mjs` dá a cada agente as ferramentas que ele precisa por `--allowedTools` (numa sessão `-p` o resto é negado; extras em `HARNESS_CLAUDE_ALLOWED`) e o `--timeout` encerra a árvore inteira do processo.

Troca rápida sem editar o arquivo: `HARNESS_BACKEND_<AGENTE>=claude|agy` (ex.: `HARNESS_BACKEND_EXECUTE_TASK=claude`), `HARNESS_GEMINI_MODEL=<id>`, `HARNESS_AGY_MODE=<modo>` (o `--mode` do `agy`, padrão `accept-edits`).

### Antes de usar o `agy`

1. **Travas do git** (uma vez por repositório; os worktrees dividem os hooks):
   `node "<plugin>/scripts/travas-git.mjs" instalar`. Instala `pre-commit`/`pre-merge-commit` (bloqueiam commit e merge com a master em checkout) e `pre-push` (bloqueia push para a master e **qualquer** push feito de dentro do `agy`). Valem para qualquer ferramenta, inclusive você. Sem elas o `rodar-gemini` se recusa a rodar (saída 2). Hook que já existia é preservado e chamado depois.

   São locais (`.git/hooks` não é versionado) e `--no-verify` pula hooks. Por isso, dentro da sessão do `agy`, há mais duas camadas:
   - **shim do git:** o `rodar-gemini` põe um `git`/`git.cmd` na frente do PATH da sessão que passa por `scripts/git-guarda.mjs` antes do git real. Ele recusa `--no-verify` (em qualquer posição), `commit -n` e trocar `core.hooksPath`;
   - **conferência dos hooks:** se um hook for apagado ou alterado durante a sessão, é violação (saída 3).

   Quem chama o git pelo caminho absoluto escapa do shim; aí sobram as regras de negação e a conferência do HEAD. A proteção da master no remoto é a política de branch do Azure DevOps.
2. **Smoke test**: `node "<plugin>/scripts/rodar-gemini.mjs" --smoke`. Num repositório temporário, confere versão mínima (`1.1.8`), que todas as flags usadas aparecem no `agy --help`, saída JSON pelo pipe, uso de tokens no envelope, que o Gemini **consegue** editar arquivo e rodar comando, e que **não consegue** commitar, nem com `--no-verify`. Qualquer falha: saída 5 e os agentes ficam no Claude.

### Códigos de saída do `rodar-gemini`

`0` ok · `2` pré-condição (master, `platform/**` ativa, travas do git ausentes) · `3` violação de trava depois da execução (commit, `.claude/settings.json`) · `4` permissão negada em silêncio (o modo headless do `agy` nega o que precisaria de aprovação, sai `0` e só avisa no stderr; o stderr vai para `<WorkDir>/negacoes-<pedido>.txt`) · `5` `agy` incompatível (versão ou flag) · outro = falha do `agy`.

Retomar uma sessão: `--resume <id>` (vira `--conversation <id>`, a flag documentada do `agy`). Os ids ficam em `<WorkDir>/agy-conversas.txt`.

### Conferência de cada fatia do `agy`

O `pipeline-agent` não confia só no `impl-<fatia>.md` que o Gemini escreveu: roda `scripts/conferir-fatia.mjs` (impl presente, sem negação silenciosa, HEAD intacto, comando de teste citado, arquivo alterado sem dono) e **roda de novo, ele mesmo, os testes dirigidos** que o impl cita.

### Medir antes de mover mais coisa para o Gemini

```
node scripts/tokens.mjs comparar                 # todas as WIs
node scripts/tokens.mjs comparar --wi 3778 --wi 3801
```

Mostra, por WI, o contexto enviado ao Opus, ao Sonnet e ao Gemini, se a implementação foi `gemini` ou `claude`, e quantas vezes o reviewer e o fix rodaram. Compare 2–3 WIs com `execute-task` no `agy` contra WIs parecidas anteriores. Economia real = `opus` e `claude total` caem **sem** `reviews` subir — código que gera mais rodadas de review no Opus come a economia. Só então ligue `fix-task: agy`.

Testes: `node --test scripts/*.test.mjs hooks/*.test.mjs`.

## Fluxo no Orca

Uma WI = um worktree = uma branch, e as duas sessões rodam nesse mesmo worktree:

0. Uma vez por repositório: `node "<plugin>/scripts/travas-git.mjs" instalar` e `node "<plugin>/scripts/rodar-gemini.mjs" --smoke`.
1. No Orca, crie o worktree da WI (branch da WI, nunca `master`).
2. Terminal 1, preparo: `claude --agent harness:plan-task-agent "<WI>"`.
3. Terminal novo no **mesmo worktree**, execução: `claude --agent harness:pipeline-agent "executar wi-<id>"`. As fatias vão para o `agy` por baixo, em paralelo, são conferidas por script e retestadas; review, fix e graduação ficam no Claude.
4. Outras WIs: outro worktree, outra dupla de terminais. Os worktrees não se enxergam, então rodam em paralelo.
5. A cada 2–3 WIs: `node scripts/tokens.mjs comparar`.

Por worktree, não por repositório:
- `tmp/pipeline/wi-<id>/` e `tmp/mockup/` ficam fora do Git, então preparo e execução precisam estar no mesmo worktree.
- `.claude/settings.json` (a trava de `platform/**`) é uma cópia por worktree: o dev libera e restaura em cada um.
- Tempos e tokens vão para `%USERPROFILE%\.claude\brixbroker\`, compartilhados, com o `run_id` de cada WI.
- Os scripts usam o diretório atual como raiz; rode-os da raiz do worktree.

## Trava de `platform/**` — só o dev libera

O `.claude/settings.json` do repositório nega `Edit`/`Write`/`NotebookEdit` em `platform/**`. **Liberar e restaurar a trava é sempre manual, do dev.** Nenhum agente nem skill edita esse arquivo, roda `git update-index --skip-worktree` nele ou o restaura.

- Trava ativa = nada grava em `platform/**` por nenhum meio — `Write`/`Edit`, shell ou script.
- O preparo nunca grava em `platform/**` (o mockup é um artefato, não um import no repo), então não precisa da trava liberada. A execução confere antes da primeira onda e não começa com a trava ativa.
- A mudança do dev em `.claude/settings.json` não conta como árvore suja e nunca entra em stage: todo commit confere `git diff --cached --name-only` antes.
- No fim do preparo e da execução, o relatório diz se a trava ficou liberada, para o dev restaurar antes de qualquer push.

Cada sessão é um run próprio no cronômetro e nos tokens; a execução começa com contexto limpo, sem precisar de `/clear`.

## Trava: master e repositório remoto

O plugin traz um hook (`hooks/trava-remoto.mjs`, roda antes de cada comando de shell e de cada ferramenta MCP do Azure DevOps/GitHub):

| Situação | O que acontece |
| --- | --- |
| `git commit`/`merge`/`cherry-pick`/`revert`/`rebase`/`pull` com a `master` (ou `main`) em checkout | **bloqueado** |
| `git push` que atinge a `master` (`HEAD:master`, `--all`, push sem refspec estando na master…), ou ferramenta MCP de push/merge/complete cujo input aponta a `master` como alvo | **bloqueado** |
| `git push` de outra branch, `az repos/boards/pipelines … create/update/delete…`, `az rest` não-GET, `gh pr create/merge/comment…`, `gh api` não-GET, HTTP não-GET para `dev.azure.com`, ferramenta MCP do Azure DevOps/GitHub que não seja get/list | **pede confirmação** — o agente explica o motivo antes, e o diálogo de permissão é a pergunta |
| `git fetch`, `pull --ff-only` na master, `az … list/show`, `az rest` GET, MCP get/list | passa |

A confirmação aparece mesmo com o comando liberado em `allowedTools`. Em sessão sem ninguém para responder (`claude -p`), a alteração é negada.
Concluir um PR pelo MCP normalmente só leva o id do PR, sem o branch alvo no input: nesse caso o hook **pede confirmação** (não bloqueia) — leia o alvo do PR no diálogo antes de aceitar.

Testes do hook: `node --test hooks/trava-remoto.test.mjs` (cria repositórios git temporários; não toca no seu).
Requer `node` no PATH (o mesmo do Playwright MCP).

## Tempo de cada fase

Toda sessão de preparo (`plan-task-agent`) e de execução (`pipeline-agent`) grava a duração de cada fase em
`%USERPROFILE%\.claude\brixbroker\pipeline-tempos.csv` (separador `;`, abre no Excel):
`run_id;wi;fase;tipo;inicio;fim;duracao_seg;duracao;status;nota`.
O tempo é carimbado por `scripts/log-fase.ps1` (relógio do sistema, não do modelo).
`tipo = espera` marca o tempo esperando o dev: portões, escalações e qualquer outra pergunta (`pergunta`). O preparo e a execução são runs separados (`nota` = `preparo` / `execução` na fase `pipeline`).
Resumo de um run: `powershell -File scripts/log-fase.ps1 -Acao resumo -WorkDir tmp/pipeline/wi-<id>`.

## Tokens

Durante um run do pipeline, hooks somam os tokens de cada subagente (`SubagentStop`) e da thread principal (`SessionEnd`, inclusive no `/clear`), e o `rodar-gemini` registra cada sessão do `agy` (`tokens.mjs registrar`; `thinking_tokens` entram como saída), em
`%USERPROFILE%\.claude\brixbroker\pipeline-tokens.csv`:
`run_id;wi;quando;fase;agente;agent_id;modelo;chamadas;input;cache_escrita;cache_leitura;output;contexto_total`.
Resumo: `node scripts/tokens.mjs resumo --workdir tmp/pipeline/wi-<id>`. Fora do pipeline, os hooks não registram nada.

Economia embutida:
- **Sessões separadas:** a execução roda numa sessão nova e lê só `estado.md`, `preflight.md`, `ondas.md` e o plano — nada do contexto do planejamento.
- **Mockup fora da thread principal:** capturas, PNGs e a montagem do mockup rodam no `mockup-agent` (Sonnet). O `plan-task-agent` (Opus) lê só o `tmp/pipeline/wi-<id>/mockup.md` e conduz o portão. Medido antes desta mudança, na WI 3778: o mockup respondia pela maior parte das chamadas da thread principal (63 leituras de arquivos do mockup e 58 chamadas ao `capturar-tela.mjs`).
- **Thread principal enxuta:** `plan-task-agent` e `pipeline-agent` têm uma seção "Contexto da thread principal": trabalho mecânico vai para subagente, saída grande vai para arquivo e se lê a fatia, e os portões gravam `estado.md` para permitir `/clear` + `continuar wi-<id>`.
- **Imagem recortada:** `capturar-tela.mjs screenshot --recorte x,y,w,h` salva só a região que a WI mudou, para conferir sem abrir a tela inteira.
- **Captura nunca lida inteira:** o hook `guarda-leitura` bloqueia `Read` em capturas de tela; o agente usa `pecas` / `extrair` / `substituir` / `css-de` do `capturar-tela.mjs`.

### Teto de contexto (configuração da máquina, não do plugin)

O custo de uma sessão é `chamadas × contexto acumulado`. Sem teto, a janela de 1M deixa a thread principal crescer até centenas de milhares de tokens sem compactar: nas sessões medidas antes desta mudança, o contexto mediano ficou entre 280k e 365k, e três quartos das chamadas passaram de 200k, a faixa de preço mais cara. No `~/.claude/settings.json`:

```json
"env": {
  "CLAUDE_CODE_DISABLE_1M_CONTEXT": "1",
  "CLAUDE_CODE_AUTO_COMPACT_WINDOW": "200000"
}
```

Sem a segunda chave, o Claude Code avisa que o limite não é imposto e a sessão pode passar dele.

## Captura da tela real (mockups)

O `mockup-task` parte da tela **renderizada** do app, não do código: `scripts/capturar-tela.mjs` salva DOM + todo o CSS aplicado (inclusive o encapsulado do Angular e o do Material) + fontes num HTML que abre sozinho, idêntico ao app, e o mockup é a captura editada só na região da WI. `comparar` mede quanto o resto da tela mudou (alvo: ≤ 0,5%).

- Usa o Edge ou o Chrome instalados; dependências (`playwright-core`, `pngjs`, `pixelmatch`) vão para o diretório de dados do plugin na primeira execução.
- Login: automático com o usuário de dev do realm (`capturar-tela.mjs auth --realm-json ... --usuario ...`); a sessão (inclusive `sessionStorage`) fica salva fora do repo e é renovada a cada captura. Janela para login manual só como último recurso.
- **Um mockup só: o artefato.** A captura editada é montada em `tmp/mockup/wi-<id>-<slug>/<data>/` (fora do Git) e publicada direto como artefato do Claude — sem redesenho e sem cópia em `platform/frontend/_imports/`. Ajustes republicam o mesmo artefato. O plano aponta o artefato em `visual_reference` e a pasta local em `visual_local`; a spec carrega todos os valores verificáveis.
- Publicar exige a ferramenta de artefato (app Claude ou desktop). Sem ela, o agente pergunta se você revisa o arquivo local e publica depois.

## Navegador (Playwright MCP)

O plugin declara um servidor MCP do Playwright (`.mcp.json`, headless, perfil em memória) para a verificação visual. Só funciona no Claude Code (CLI/desktop), onde há Node; precisa de `npx` no PATH. Na primeira execução o Playwright pode pedir para baixar o Chromium (`npx playwright install chromium`).

## Atualizar

Edite aqui, faça push, e rode `/plugin marketplace update assena` no CLI (no app, **Sync**).
Sem `version` no `plugin.json`, cada commit novo vira a versão instalada.

## Validar

```
claude plugin validate .
```
