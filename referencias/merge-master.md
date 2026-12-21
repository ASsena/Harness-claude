# Integrar a master na branch da WI (`M<n>`)

**A master entra na branch da WI.** Nunca o contrário, nunca push para a master. `<plugin>` é a pasta acima desta.

1. **Atualize a master local sem trocar de branch:** `git fetch origin master:master`. Recusou por não ser fast-forward: escalação `conflito de merge`, com a pergunta em `merge-M<n>.md`.
2. **Merge:** `git merge --no-ff master -m "Merge master em <branch da WI>"`.
   - **Sem conflito:** grave `merge-M<n>.md` ("sem conflitos", SHA), `sha_master` e `sha_merge` no `estado.md` e vá ao item 6. Não há revisão.
   - **Recusado por causa de `.claude/settings.json`** (o dev o alterou para liberar a trava): não mexa nele. `git merge --abort` se começou, e escalação `conflito de merge` para o dev resolver o arquivo e mandar repetir.
3. **Com conflito**, liste (`git diff --name-only --diff-filter=U`) e classifique cada arquivo em `merge-M<n>.md`, com ID `M<n>-XX`, o que a WI queria, o que a master trouxe (`git log master -- <arquivo>`) e a resolução proposta:

   | Tipo | Exemplos | Quem resolve | Revisão própria |
   |---|---|---|---|
   | **Mecânico** | imports, registros de DI ou rotas lado a lado, formatação | `harness:fix-task-agent`, mantendo os dois lados | não: compilação e revisão final |
   | **Gerado** | `package-lock.json`, tipos da API, snapshots | pegue o da master e regenere com o comando do repo | não: compilação |
   | **Semântico** | os dois lados mudaram **comportamento** no mesmo trecho; toca decisão de outra WI ou ADR | **o dev**: escale | sim |
   | **Migrations** | migrations do EF ou `ModelSnapshot` dos dois lados | **sempre o dev**: escale | sim |

4. **Semântico ou migration:** não resolva nada ainda. Grave as perguntas no `merge-M<n>.md` no formato de `perguntas.md` e devolva `Escalado: conflito de merge — ver merge-M<n>.md`. O merge fica em andamento. Se o dev desistir da integração: `git merge --abort`, registre e siga sem integrar (diga no pedido de push que a esteira vai acusar o conflito).
5. **Resolução:** `harness:fix-task-agent` com o `merge-M<n>.md` e os IDs (`fix-M<n>-g<k>.md`, regras em `correcao.md`). Confirme que não sobrou marcador (`git diff --check`, busca por `<<<<<<<`), stage por nome, `git commit --no-edit`, grave `sha_master` e `sha_merge`.
   **Só com semântico ou migration:** `harness:code-reviewer-agent` em recorte, `review-M<n>-r1.md`, baseline `sha_impl`, só esses arquivos; se algum é de tela e há `visual_reference`, também o visual `M<n>-r1`. Achado 🔴/🟡: foto, fix (`fix-M<n>-r1-g<k>.md`), `review-M<n>-r2.md` (com `model: "sonnet"` na chamada do Agent). Ainda com 🔴/🟡: escalação `correcao`.
6. **Compilação** (`compilacao.md`) na árvore mergeada, com `--base <sha_master>`.

`M2` só se a esteira acusar conflito com a master. Mais que isso: escalação `conflito de merge`.
