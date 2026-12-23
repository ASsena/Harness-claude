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
| Subagentes | `harness:mockup-agent`, `harness:execute-task-agent`, `harness:graduation-agent`, `harness:pr-agent`, `harness:code-reviewer-agent`, `harness:fix-task-agent`, `harness:visual-check-agent` |
| Agentes externos (Grok/Antigravity) | `node scripts/rodar-agente.mjs --agente <execute-task\|fix-task\|pre-review\|mockup> …` — o pipeline e a graduação chamam sozinhos |

## Preparo × execução

O ciclo de uma WI roda em **duas sessões**:

1. **Preparo** (`plan-task-agent`): master em dia, branch, mockup + portão, plano, pré-análise, grafo de ondas + portão do plano, commit do plano. Entrega em `tmp/pipeline/wi-<id>/`: `estado.md` (`pronto para execução`), `preflight.md`, `ondas.md`, `wi-resumo.md` (a WI em texto) e `regras-wi.md` (as regras do repositório que valem para ela).
2. **Execução** (`pipeline-agent`): confere a entrega com `scripts/conferir-entrega.mjs` (estado, portões registrados, plano intacto, SHA-base coerente, `HEAD` igual ao do preparo), confere se a trava de `platform/**` está liberada, implementa por ondas e chama, em sequência, o `graduation-agent` (review até "pronta para PR") e o `pr-agent` (push, PR e esteira verde; seção **Graduação**). Não planeja, não faz mockup, não edita o plano — se achar 🔴/🟡 no plano, para e pede `revalidar wi-<id>` no preparo.

O preparo faz **dois commits**: insumos (spec criada ou alterada) e depois o plano. O SHA-base do manifesto é o `HEAD` entre os dois — o único commit entre ele e a execução é o do plano, só em `.cursor/plans/**`.

Toda pergunta que chega ao dev, em qualquer etapa, segue `referencias/perguntas.md`: contexto primeiro, linguagem de quem usa o sistema, o efeito de cada opção no produto e uma recomendação. IDs, arquivos e termos de código ficam como detalhe no fim.

## Modelos: Claude planeja e revisa, Grok 4.6 (pelo Kilo Code) implementa e corrige

`harness.config.json` diz quem roda cada agente, **em ordem de reserva**; `node scripts/modelos.mjs <agente> --cadeia` mostra a lista (ex.: `kilo xai/grok-4.6 > agy gemini-4-neon-high > claude`).

Versões: o frontmatter de cada agente fixa o ID completo (`claude-opus-5-6`, `claude-sonnet-5-6`), para não depender de para onde o Claude Code aponta os apelidos `opus` e `sonnet`. A troca por rodada do revisor usa o apelido `"sonnet"` (a ferramenta Agent só aceita apelido); para ele cair no Sonnet 5.6, `ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-6` no `env` do `~/.claude/settings.json`. Sem isso, essas rodadas usam o Sonnet que o apelido aponta na versão instalada.

| Agente | Quem roda | Por quê |
| --- | --- | --- |
| `plan-task`, `code-reviewer` na primeira leitura (rodada 1, passagem 1 da final, `r1` de recorte) | Claude **Opus** | julgamento; o review por outro modelo pega o que o autor (Grok) não pega |
| `code-reviewer` da segunda rodada em diante (rodadas 2 e 3, passagem 2, `r2`, revisão de escalação) | Claude **Sonnet** | só confere se os fixes resolveram, pelo delta; o orquestrador passa `model: "sonnet"` na chamada, por cima do frontmatter |
| `pipeline` | Claude **Sonnet** | só confere, dispara ondas e espera; a sessão inteira relê o contexto a cada chamada, então o modelo dela pesa muito. Para voltar ao Opus: `model: claude-opus-5-6` no frontmatter de `agents/pipeline-agent.md` |
| `graduation`, `pr`, `mockup`, `visual-check` | Claude **Sonnet** | a graduação conduz o review e os fixes; o `pr` faz push e PR com a permissão do dev (`SendMessage` + hook `trava-remoto`); mockup publica artefato; visual-check usa o Playwright MCP |
| `execute-task`, `fix-task` | **Grok 4.6 pelo Kilo Code** (`kilo`) → reserva `agy` → reserva Claude Sonnet | volume de código; o Grok é da empresa e não tem cota |
| `pre-review` (novo) | **Grok 4.6 pelo Kilo Code** → reserva `agy`; sem Claude (sem reserva, pula) | na graduação, antes da rodada 1 do Opus: revisa o diff e corrige só o óbvio, com limite de voltas (`pre_review.voltas_max`, hoje 2) |

O Antigravity (`agy`, Gemini 4 Neon) fica **só de reserva**: a cota de 5h acaba rápido. O backend `grok` (Grok Build CLI, `grok -p`) também existe, mas não está em nenhuma lista: só vale se a empresa liberar o Grok direto por ele. Os agentes externos rodam por `scripts/rodar-agente.mjs`; os outros sempre no Claude. `scripts/rodar-gemini.mjs` continua existindo como atalho para o backend `agy` sem reserva (mesmas opções e saídas de antes). `scripts/rodar-claude.mjs` (subagente do harness como `claude -p`) fica para uso avulso.

Troca rápida sem editar o arquivo: `HARNESS_BACKEND_<AGENTE>=kilo,agy,claude` (ou um só, ex.: `HARNESS_BACKEND_EXECUTE_TASK=claude`), `HARNESS_KILO_MODEL=<provider/model>`, `HARNESS_GROK_MODEL=<id>`, `HARNESS_GEMINI_MODEL=<id>`, `HARNESS_GROK_MODE=<modo>` (o `--permission-mode` do grok, padrão `bypassPermissions`), `HARNESS_AGY_MODE=<modo>` (o `--mode` do agy, padrão `accept-edits`), `HARNESS_PRE_REVIEW_VOLTAS=<n>`.

### Reserva automática

Sem `--backend`, o `rodar-agente.mjs` tenta o primeiro backend externo da lista e pula para o seguinte **só** quando o atual não pôde trabalhar **e** a árvore e o `HEAD` continuam como antes:

- CLI ausente ou incompatível (versão ou flag fora do `--help`);
- falha ao iniciar (o pedido não chegou ao modelo: login, modelo desconhecido);
- cota esgotada (texto de cota/429/`RESOURCE_EXHAUSTED` no erro ou no stderr — nenhum dos dois CLIs documenta o formato; o smoke mostra o que aparece).

Cota que acaba no meio, com a árvore já mexida, **não** pula (o trabalho seria misturado): sai como falha. Violação, negação e falha depois de começar também não pulam. Se a próxima da lista é `claude`, o runner sai `6` e imprime `reserva: claude`; quem chamou usa o subagente. Cada pulo aparece no stderr (`pulando <backend>: <motivo>`) e no painel.

### Antes de usar os agentes externos (`kilo`, `agy`)

1. **Travas do git** (uma vez por repositório; os worktrees dividem os hooks):
   `node "<plugin>/scripts/travas-git.mjs" instalar`. Instala `pre-commit`/`pre-merge-commit` (bloqueiam commit e merge com a master em checkout) e `pre-push` (bloqueia push para a master e **qualquer** push feito de dentro de um agente externo). Valem para qualquer ferramenta, inclusive você. Sem elas o `rodar-agente` se recusa a rodar (saída 2). Hook que já existia é preservado e chamado depois.

   São locais (`.git/hooks` não é versionado) e `--no-verify` pula hooks. Por isso, dentro da sessão externa, há mais camadas:
   - **regras de negação** por agente (git que muda histórico ou remoto, `az`, `gh`, `.claude/settings.json`, `run-gate.ps1`; `platform/` e `libs/` no mockup), traduzidas para cada CLI: `KILO_CONFIG_CONTENT` com `"permission": { "bash": { "git commit": "deny", … } }` no kilo, `--deny 'Bash(git commit)'`… no grok, `--settings` com `command(git commit)`… no agy;
   - **shim do git:** um `git`/`git.cmd` na frente do PATH da sessão que passa por `scripts/git-guarda.mjs` antes do git real. Ele recusa `--no-verify` (em qualquer posição), `commit -n` e trocar `core.hooksPath`;
   - **conferência depois:** `HEAD`, `.claude/settings.json` e hooks iguais aos de antes (saída 3).

   Quem chama o git pelo caminho absoluto escapa do shim; aí sobram as regras de negação e a conferência do HEAD. A proteção da master no remoto é a política de branch do Azure DevOps.
2. **Smoke test**, na sua máquina: `node "<plugin>/scripts/rodar-agente.mjs" --smoke --backend kilo` (e `--backend agy`; sem `--backend`, os que estão nas listas). Num repositório temporário confere versão, que todas as flags usadas aparecem no `--help`, que o modelo configurado aparece em `<cli> models` (sem modelo no kilo, lista os ids com "grok"), saída JSON pelo pipe, uso de tokens no JSON (e, no grok, qual leitura do `usage` bate com o `total_tokens`), que o agente **consegue** editar arquivo e rodar comando, e que **não consegue** commitar, nem com `--no-verify`. Qualquer falha: saída 5 — tire o backend das listas até passar.

### Kilo Code CLI: o que o runner usa

Conferido na documentação oficial (kilo.ai: CLI, CLI Command Reference, Agent Permissions; referência de config no repositório `Kilo-Org/kilocode`), **não** numa instalação — o smoke confirma. Requer o Kilo CLI 1.0+ (`npm install -g @kilocode/cli`):

`kilo run --auto --format json --dir <worktree> [--model <provider/model>] [--session <id>] "<leia o briefing>"`

- `--auto` aprova o que não estiver negado (sem ele, o run não interativo rejeita as permissões e sai 1). As negações vão em `KILO_CONFIG_CONTENT`, que tem precedência sobre a config global e a do projeto; o runner só põe regras `deny`, então a ordem entre regras (a última que casa vence) não as enfraquece. Uma negação sua em `~/.config/kilo/kilo.jsonc` também vale na sessão.
- **Modelo:** `"modelos": { "kilo": "" }` = o modelo padrão da sua config do Kilo. A documentação não traz o id do Grok 4.6; o smoke lista os ids com "grok" de `kilo models` — ponha o certo em `harness.config.json` (ou `HARNESS_KILO_MODEL`) para os tokens caírem na família `grok`.
- **Saída:** eventos NDJSON (formato do OpenCode, do qual o Kilo é fork): `text`, `tool_use`, `step_finish` (tokens `input`, `output`, `reasoning`, `cache.read`, `cache.write`), `error`, todos com `sessionID`. O runner soma os passos (raciocínio entra como saída). Saídas do CLI: `0` ok, `1` erro, `124` tempo esgotado.
- **Negação:** a ferramenta negada por regra volta como `tool_use` com erro — o runner acha isso na saída (saída 4), além das linhas `NEGADO:` que o briefing pede. Cada ferramenta usada também vai para o painel do Orca, ao vivo.
- **Windows:** o `npm i -g` deixa só `kilo.cmd` no PATH, que o Node não executa sem shell; o runner acha a entrada Node do pacote (`%APPDATA%\npm\node_modules\@kilocode\cli`, pelo `bin` do `package.json`) e roda com o `node`. Binário em outro lugar: `HARNESS_KILO_BIN=<...>`.

O backend `grok` (Grok Build CLI) segue disponível com `--backend grok` ou numa lista: `grok --no-auto-update --cwd … --permission-mode bypassPermissions --deny <regra>… --output-format json -p …` (docs.x.ai).

### Códigos de saída do `rodar-agente` (e do `rodar-gemini`)

`0` ok · `2` pré-condição (master, `platform/**` ativa, travas do git ausentes) · `3` violação de trava depois da execução (commit, `.claude/settings.json`, hooks) · `4` permissão negada na sessão (aviso no stderr, ferramenta negada na saída do kilo ou linha `NEGADO:`; tudo vai para `<WorkDir>/negacoes-<pedido>.txt`) · `5` CLI ausente ou incompatível (versão ou flag) sem reserva · `6` nenhum backend externo pôde trabalhar e a reserva seguinte é o Claude (stdout `reserva: claude`) · outro = falha do backend.

Retomar uma sessão: `--backend <kilo|grok|agy> --resume <id>` (vira `--session` no kilo e `--conversation` no agy). Os ids ficam em `<WorkDir>/kilo-sessoes.txt`, `grok-sessoes.txt` e `agy-conversas.txt`.

### Conferência de cada fatia externa

O `pipeline-agent` não confia só no `impl-<fatia>.md` que o Grok (ou o Gemini) escreveu: roda `scripts/conferir-fatia.mjs` (impl presente, sem negação, HEAD intacto, comando de teste citado, arquivo alterado sem dono) e **roda de novo, ele mesmo, os testes dirigidos** que o impl cita.

### Medir

```
node scripts/tokens.mjs comparar                 # todas as WIs
node scripts/tokens.mjs comparar --wi 3778 --wi 3801
```

Mostra, por WI, o contexto enviado ao Opus, ao Sonnet, ao Grok e ao Gemini (famílias separadas), quem implementou (`grok`, `gemini`, `claude` ou `misto`), quantas vezes o reviewer, o pré-review e o fix rodaram (e quantos fixes foram externos). Economia real = `opus` e `claude total` caem **sem** `reviews` subir — código que gera mais rodadas de review no Opus come a economia. O pré-review existe para baixar `reviews`.

Testes: `node --test scripts/*.test.mjs hooks/*.test.mjs` (os do runner usam um CLI falso em `scripts/testes/cli-falso.mjs`; nada sai da máquina).

### Métricas por WI

```
node scripts/metricas.mjs resumo --wi 4079     # grava ~/.claude/brixbroker/metricas/wi-4079.json e tmp/pipeline/wi-4079/metricas.md
node scripts/metricas.mjs painel               # recalcula as WIs de tmp/pipeline/ e grava ~/.claude/brixbroker/metricas/painel.html
node scripts/metricas.mjs escape --wi 4079 --descricao "anexo some ao trocar de aba" --achado-em "bug 4301" --cor 🔴
```

O `pipeline-agent` roda `resumo` e `painel` no fim de cada WI. Rode da raiz do repositório de trabalho (ou passe `--cwd`). Por WI:

- **Custo por etapa e por agente e modelo**, a partir do `pipeline-tokens.csv`, a preço de tabela da API (cache escrito como 5 minutos). É peso para comparar WIs, não a conta. Grok e Gemini entram só como contexto.
- **Revisão até o verde:** rodadas de review, passagens da final, fixes de review e escalações; à parte, correções de compilação, da master e da esteira (contadas pelos arquivos do `WorkDir`).
- **Achados por cor e origem** (pré-review, review rodada 1, rodadas seguintes, visual, final, escalação, recorte), e por eixo. Conta só achados novos de cada relatório.
- **Defeitos que escaparam:** os registrados com `escape` depois do merge, e as correções que só a esteira pegou.
- **Perguntas a você:** dúvidas e escalações, e quantas foram `reformulada:` (ver `referencias/perguntas.md`); portões e pedidos de permissão contam à parte.
- **Mockup:** rodadas no portão até a primeira aprovação.
- **Tempo:** total (união das fases, sem contar duas vezes as aninhadas), do harness, esperando você e de esteira.

O JSON por WI fica fora do `tmp/`, então o painel mantém as WIs cuja pasta já foi apagada.

## Fluxo no Orca

Uma WI = um worktree = uma branch, e as duas sessões rodam nesse mesmo worktree:

0. Uma vez por repositório: `node "<plugin>/scripts/travas-git.mjs" instalar` e `node "<plugin>/scripts/rodar-agente.mjs" --smoke`.
1. No Orca, crie o worktree da WI (branch da WI, nunca `master`).
2. Terminal 1, preparo: `claude --agent harness:plan-task-agent "<WI>"`.
3. Terminal novo no **mesmo worktree**, execução: `claude --agent harness:pipeline-agent "executar wi-<id>"`. O pipeline abre o painel de atividade num terminal do Orca. As fatias vão para o Grok 4.6 (Kilo Code) por baixo, em paralelo (reserva `agy`, depois Claude), são conferidas por script e retestadas; na graduação, pré-review e fixes no Grok, review no Opus, push e PR no Sonnet.
4. Outras WIs: outro worktree, outra dupla de terminais. Os worktrees não se enxergam, então rodam em paralelo.
5. A cada 2–3 WIs: abra o painel de métricas (`node scripts/metricas.mjs painel`, ver "Métricas por WI").

### Subagentes visíveis no Orca

Os subagentes do Claude rodam dentro da sessão e as sessões do `kilo`/`agy` são processos em segundo plano: nenhum dos dois vira terminal no Orca. Para acompanhar, cada worktree tem um **log de atividade** (fora do repositório, em `%USERPROFILE%\.claude\brixbroker\atividade\`), e o `pipeline-agent` abre um painel que o segue num terminal do Orca:

```
node "<plugin>/scripts/atividade.mjs" abrir-painel     # orca terminal create --worktree path:<worktree> --command "... painel"
node "<plugin>/scripts/atividade.mjs" painel           # o mesmo painel em qualquer terminal
```

Aparecem: cada subagente do Claude chamado e terminado (hook `PreToolUse` em `Task|Agent` e `SubagentStop`, só com run do pipeline ativo); cada sessão do `kilo`/`agy` — início, cada ferramenta que o kilo usa (comando, arquivo editado), a cada 30 s os arquivos que a sessão está mudando, fim com o tempo, pulo de reserva e motivo. O painel abre uma vez por worktree (a cada 12 h, no máximo); sem o Orca no PATH ou com `HARNESS_ORCA=0`, nada acontece. Rodar as sessões externas como *workers* do Orca (`orca orchestration worker-start`) as tiraria do runner — sem shim do git, regras de negação, conferência depois, reserva e tokens —, por isso o painel.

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
- No fim do preparo e da execução, o relatório diz se a trava ficou liberada, para o dev restaurar quando quiser. Ela não vai no push: antes de cada pedido de push o `pr-agent` confere que `.claude/settings.json` não está em nenhum commit da branch, e o pedido diz como a trava está.

Cada sessão é um run próprio no cronômetro e nos tokens; a execução começa com contexto limpo, sem precisar de `/clear`.

## Graduação: PR e esteira

São dois agentes, cada um com o próprio contexto: o **`graduation-agent`** faz os passos 1 a 4 e termina com `graduacao.md` ("Pronta para PR"); o **`pr-agent`** começa limpo, lê esse arquivo e faz os passos 5 a 8. Antes, um agente só carregava o histórico do review durante toda a espera da esteira.

**Severidades do review:** 🔴 e 🟡 são defeitos; 🧹 **Limpeza** é qualidade de código (função duplicada, código sem uso, reaproveitamento) e vai para o fix junto com 🔴/🟡, sem abrir rodada nova quando só há limpeza; 🔵 **Produto** é só o que depende de uma decisão de produto do dono, e chega como pergunta.

Nenhum dos dois **roda o gate local** (`run-gate.ps1`): o gate é a esteira do PR, que roda tudo, sempre, sobre o merge com a master atual. O fluxo:

1. **Checagem de compilação** — build + lint + **travas de análise estática** (`check.mjs backend`, `lint:sonar`), **sem testes**, com os comandos tirados do YAML dos gates `Required` (mesma configuração). Roda antes da 1ª rodada de review, depois do merge da master e antes de todo push. Não é gate: só evita gastar uma volta da esteira com erro que um build acha em minutos. As travas eram o furo do gate antigo: o `run-gate.ps1` nunca as rodou (rule 110, caso WI 3767).
2. **Review rodada 1 em duas lentes paralelas** — A (conformidade: Standards + Spec + estrutural) e B (correção e desempenho: bugs, caminhos de erro, bordas, autorização, testes como prova, e se o código aguenta o volume crescer: N+1, consulta sem índice ou sem paginação, lote, memória, listas no frontend) — mais a verificação visual. Rodadas 2–3 leem só o que o fix mudou (`scripts/foto-arvore.mjs` fotografa a árvore antes do fix e gera o delta), e a verificação visual repete só os estados que falharam e as telas tocadas.
3. **Merge da master** na branch da WI (como antes).
4. **Revisão final às cegas** — um revisor novo, que lê só o diff do PR (`master...HEAD`), a spec e as decisões do dev, sem pré-análise, relatórios ou rodadas anteriores. É o `/review-pr` em sessão separada, antes de o código sair da máquina: os critérios dele que se aplicam antes do push (classificação estrutural, rubrica da casa, área de impacto e processo da ADR-0039, resíduo decidido, objetivo × caminho) estão na skill `execute-review`. Usa também a orientação do Code Review IA da esteira (`docs/dev/regras/code-review-ai-context.md`).
5. **Pedido de permissão** — o agente grava `remoto-P<n>.md` (o quê, por quê, efeito, como desfazer, commits, trava, título e descrição do PR, comandos exatos) e para. O `pipeline-agent` pergunta ao dev (**Autorizar** · **Ajustar o PR** · **Não fazer agora**). Depois do "Autorizar", o hook ainda abre o diálogo em cada comando.
6. **Push + PR para a master** — só os comandos autorizados: `git push -u origin <branch>` (nunca `--force`) e `scripts/criar-pr.mjs` (REST em Node, como manda o `CLAUDE.md` do repositório: título, descrição completa e WI num `fetch` só, conferidos lendo de volta; sem auto-complete, sem revisores). A descrição é o que o PR entrega, em poucos itens: nada de comentário sobre o processo (rodadas, achados, pendências), que vai para o dev no relatório. Ela nunca é editada depois; o "Complemento IA", que é da esteira do repositório, acrescenta a seção dele. O PR fica aberto: concluir é do dev.
7. **Esteira** — `scripts/esteira-pr.mjs status` acompanha as políticas de build (obrigatórias e opcionais) e de status do PR para o SHA empurrado. Falhou: triagem (código da WI · trava estática · conflito com a master · vermelho também na master · infraestrutura), correção com reprodução local, revisão da correção, checagem de compilação, novo pedido de permissão, push. Nunca relança run. Máx 2 correções; depois, escalação.
8. **Code Review IA** — com a esteira verde, um revisor faz a triagem das discussões ativas `IA-<hash>` (procede / não procede, com evidência). Procedente 🔴/🟡 vira pergunta ao dev (corrigir agora ou deixar para a revisão humana); o agente nunca responde nas discussões.

### `scripts/esteira-pr.mjs` e `scripts/criar-pr.mjs`

Os dois usam `fetch` com o token de `az account get-access-token` (`scripts/ado.mjs`), o padrão do `CLAUDE.md` do repositório. O `esteira-pr.mjs` só faz GET. O `criar-pr.mjs` é a única escrita, e o hook pergunta antes de cada execução, mostrando fonte, alvo e título.

```
node scripts/esteira-pr.mjs pr     --branch feature/wi-<id>-<slug>
node scripts/esteira-pr.mjs status --pr <id> --sha <sha> --aguardar 9 --saida tmp/pipeline/wi-<id>/esteira-C1.md
```

`status` devolve `0` verde · `1` falha · `2` pendente · `3` erro, e grava um resumo com os três SHAs do PR, as políticas, as etapas que falharam, o trecho do log com o erro, os testes vermelhos, a última build da master da mesma pipeline (para separar "a WI quebrou" de "a master já estava vermelha") e as discussões ativas do Code Review IA. Logs completos em `esteira-logs/`.

```
node scripts/criar-pr.mjs --corpo tmp/pipeline/wi-<id>/pr-body.json --descricao tmp/pipeline/wi-<id>/pr-descricao.md --saida tmp/pipeline/wi-<id>/pr-criado.json
```

`--corpo` leva só os metadados (fonte, alvo, título, WI, rascunho); a descrição vem do Markdown. Recusa qualquer outro campo, alvo que não seja a master e descrição acima de 4000 caracteres. PR ativo já existente: não cria nada.

Organização, projeto e repositório saem do `git remote get-url origin`. Requer `az login` com acesso ao Azure DevOps.

Testes: `node --test scripts/esteira-pr.test.mjs` (servidor HTTP local no lugar do Azure DevOps; nada sai da máquina).

## Trava: master e repositório remoto

O plugin traz um hook (`hooks/trava-remoto.mjs`, roda antes de cada comando de shell e de cada ferramenta MCP do Azure DevOps/GitHub):

| Situação | O que acontece |
| --- | --- |
| `git commit`/`merge`/`cherry-pick`/`revert`/`rebase`/`pull` com a `master` (ou `main`) em checkout | **bloqueado** |
| `git push` que atinge a `master` (`HEAD:master`, `--all`, push sem refspec estando na master…), ou ferramenta MCP de push/merge/complete cujo input aponta a `master` como alvo | **bloqueado** |
| `git push` de outra branch, `az repos/boards/pipelines … create/update/delete…`, `az rest` não-GET, `gh pr create/merge/comment…`, `gh api` não-GET, HTTP não-GET para `dev.azure.com`, ferramenta MCP do Azure DevOps/GitHub que não seja get/list | **pede confirmação** — o agente explica o motivo antes, e o diálogo de permissão é a pergunta. O diálogo diz em voz alta quando o comando **força** o push, **conclui** o PR ou **liga o auto-complete** (lê o corpo do `az rest`, inclusive `--body @arquivo`) |
| `git fetch`, `pull --ff-only` na master, `az … list/show`, `az rest` GET, MCP get/list | passa |

A confirmação aparece mesmo com o comando liberado em `allowedTools`. Em sessão sem ninguém para responder (`claude -p`), a alteração é negada.
Concluir um PR pelo MCP normalmente só leva o id do PR, sem o branch alvo no input: nesse caso o hook **pede confirmação** (não bloqueia) — leia o alvo do PR no diálogo antes de aceitar.

Testes do hook: `node --test hooks/trava-remoto.test.mjs` (cria repositórios git temporários; não toca no seu).
`scripts/esteira-pr.mjs` não pede nada porque só faz GET — por construção, não por opção. O `scripts/criar-pr.mjs` faz o `fetch` por dentro, então o hook reconhece o comando e pede confirmação.
Requer `node` no PATH (o mesmo do Playwright MCP).

## Tempo de cada fase

Toda sessão de preparo (`plan-task-agent`) e de execução (`pipeline-agent`) grava a duração de cada fase em
`%USERPROFILE%\.claude\brixbroker\pipeline-tempos.csv` (separador `;`, abre no Excel):
`run_id;wi;fase;tipo;inicio;fim;duracao_seg;duracao;status;nota`.
O tempo é carimbado por `scripts/log-fase.ps1` (relógio do sistema, não do modelo).
`tipo = espera` marca o tempo esperando o dev: portões, escalações, pedidos de permissão (`permissao-remoto`) e qualquer outra pergunta (`pergunta`). `tipo = esteira` marca o tempo esperando a esteira do PR (`esteira-C<n>`). O resumo separa os dois do tempo trabalhando. O preparo e a execução são runs separados (`nota` = `preparo` / `execução` na fase `pipeline`).
Resumo de um run: `powershell -File scripts/log-fase.ps1 -Acao resumo -WorkDir tmp/pipeline/wi-<id>`.

## Tokens

Durante um run do pipeline, hooks somam os tokens de cada subagente (`SubagentStop`) e da thread principal (`SessionEnd`, inclusive no `/clear`), e o `rodar-agente` registra cada sessão do `kilo`, do `grok` e do `agy` (`tokens.mjs registrar`; raciocínio/`thinking_tokens` entram como saída; modelo com "grok" no id cai na família `grok`), em
`%USERPROFILE%\.claude\brixbroker\pipeline-tokens.csv`:
`run_id;wi;quando;fase;agente;agent_id;modelo;chamadas;input;cache_escrita;cache_leitura;output;contexto_total`.
Resumo: `node scripts/tokens.mjs resumo --workdir tmp/pipeline/wi-<id>`. Fora do pipeline, os hooks não registram nada.

Economia embutida:
- **Sessões separadas:** a execução roda numa sessão nova e lê só `estado.md`, `preflight.md`, `ondas.md` e o plano — nada do contexto do planejamento.
- **Mockup fora da thread principal:** capturas, PNGs e a montagem do mockup rodam no `mockup-agent` (Sonnet). O `plan-task-agent` (Opus) lê só o `tmp/pipeline/wi-<id>/mockup.md` e conduz o portão. Medido antes desta mudança, na WI 3778: o mockup respondia pela maior parte das chamadas da thread principal (63 leituras de arquivos do mockup e 58 chamadas ao `capturar-tela.mjs`).
- **Thread principal enxuta:** `plan-task-agent` e `pipeline-agent` têm uma seção "Contexto da thread principal": trabalho mecânico vai para subagente, saída grande vai para arquivo e se lê a fatia, e os portões gravam `estado.md` para permitir `/clear` + `continuar wi-<id>`.
- **Planejamento por resumo:** `scripts/resumir-wi.mjs` transforma o JSON da WI em `wi-resumo.md`; saída longa vai para arquivo e só o trecho entra na conversa; as regras lidas viram `regras-wi.md`.
- **Review pelo delta:** depois da rodada 1, revisor e verificação visual leem só o que mudou; a skill de review carrega só o modo em uso (`skills/execute-review/modos/`).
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
- **Estados completos e seletor único.** Antes de montar, o agente escreve `estados.json`: cada tela alterada com padrão, vazio, carregando, erro, sem permissão, sucesso e os específicos da WI (ou o motivo de não se aplicar), e cada critério de aceite. `scripts/estados-mockup.mjs aplicar` põe em todas as telas o mesmo seletor, no canto inferior direito; `conferir` falha se faltar estado, se um item não abrir ou se houver tela fora da lista; `matriz` gera a tabela com link que aparece no portão. O agente não escreve seletor.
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
