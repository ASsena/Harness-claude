# Correção: grupos, backend e conferência

Vale para todo fix: compilação, review, merge, revisão final, esteira e escalação. `<plugin>` é a pasta acima desta.

## 1. O que vai para o fix

🔴, 🟡 e 🧹 vão no mesmo lote. 🔵 nunca vai: é pergunta ao dev. Achado cuja correção esperada é "escalar ao dev" vira escalação `review` já; os outros seguem, se não dependerem dele. **Só 🧹** em R1, R2, R3 ou RF1: corrija e compile; não abre rodada nova (a revisão seguinte confere pelo delta). Em M, C e E, 🧹 só entra junto com 🔴/🟡; sozinha, vai para o relatório.

## 2. Grupos

Independentes = arquivos diferentes e nenhum precisa do resultado do outro. Mesmo arquivo, interface e quem a usa, registro de DI e consumo: dependentes. Dúvida: dependente. Um 🧹 que remove ou unifica código depende de todo achado que toque os chamadores: fica por último.

Um `harness:fix-task-agent` por grupo, em paralelo; espere o grupo terminar antes do próximo. Com 1 ou 2 achados, um agente só. Dois grupos no mesmo projeto de teste disputam `bin/obj`: um deles não testa, e você roda os testes dirigidos dos dois no fim.

Antes de cada lote, tire a foto (`foto-arvore.mjs foto`), para a revisão seguinte ler só o que mudou.

**Pedido de cada grupo:** caminho do relatório e da saída; os IDs do grupo; não tocar nos achados dos outros; testes só dirigidos (`--filter`), nunca o gate nem a suíte inteira; nunca editar `.claude/settings.json` nem pô-lo em stage; nunca mexer em `devops/static-analysis/` para passar na trava (o escape é a supressão inline com regra e motivo).

## 3. Backend

`node "<plugin>/scripts/modelos.mjs" fix-task --cadeia`. Começa em `claude`: Agent `harness:fix-task-agent`. Senão, um Bash por grupo, com `run_in_background`:

`node "<plugin>/scripts/rodar-agente.mjs" --agente fix-task --workdir <WorkDir> --prompt-arquivo <WorkDir>/pedido-fix-<id>.md`

Sem `--backend`: o runner percorre a lista de reserva.

| Saída | O que fazer |
|---|---|
| `0` | siga |
| `3` | trava violada: pare, escalação `fix` |
| `4` | permissão negada na sessão: o fix não é confiável, refaça o grupo no Claude e registre |
| `6` | nenhum backend externo pôde trabalhar: rode no Claude, sem escalar |
| `2`, `5`, outra | rode no Claude e registre no relatório |

## 4. Depois do lote

1. Dois agentes no mesmo arquivo por engano: reinvoque um só, em sequência. Não convergiu: escalação `fix`.
2. `fix-*.md` com "conflito com decisão fechada" ou "não consegui corrigir sem quebrar teste": escalação `fix` antes da próxima revisão.
3. Um agente falhou: espere os outros terminarem e reporte o estado completo.
