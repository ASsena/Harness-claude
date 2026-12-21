# Pasta de trabalho: `tmp/pipeline/wi-<id>/`

O estado do ciclo vive aqui. Passe **caminhos** aos agentes, nunca relatório colado no prompt. Cada tipo de relatório tem seu prefixo de ID; não reutilize prefixo.

| Arquivo | Quem grava | IDs |
|---|---|---|
| `preflight.md`, `ondas.md`, `regras-wi.md` | preparo | — |
| `impl-*.md` | execute-task-agent | — |
| `pedido-pre-review-<k>.md`, `pre-review-<k>.md`, `pre-review.json` | `graduacao.mjs pre-review` e o pré-revisor | `PV<k>-XX` |
| `compilacao.json` | graduação: comandos descobertos na esteira | — |
| `build-B<n>.log`, `build-B<n>.md` | `graduacao.mjs compilar`; o `.md` só se vermelha | `B<n>-XX` |
| `fotos.json` | `foto-arvore.mjs`: `r1`, `antes-fix-R<N>`, `antes-fix-RF1`, `antes-fix-E<n>` | — |
| `delta-R<N>.diff`, `delta-final.diff`, `delta-F2.diff`, `delta-E<n>.diff` | `foto-arvore.mjs diff`: só o que mudou | — |
| `review-R1-A.md`, `review-R1-B.md` | revisor, rodada 1 | `R1-AXX`, `R1-BXX` |
| `review-R<N>.md` (2 e 3) | revisor, verificação | `R<N>-XX` |
| `visual-R<N>.md`, `visual/`, `visual-servidores.md` | visual-check-agent | `V<N>-XX` |
| `merge-M<n>.md` | orquestrador: conflitos e resoluções | `M<n>-XX` |
| `review-M<n>-r<r>.md`, `visual-M<n>-r<r>.md` | revisão das resoluções | `RM<n>.<r>-XX`, `VM<n>.<r>-XX` |
| `review-final-<k>.md`, `visual-F<k>.md` | revisão final (1 às cegas, 2 verificação) | `RF<k>-XX`, `VF<k>-XX` |
| `fix-<origem>-g<k>.md` (`B<n>`, `R<N>`, `M<n>`, `M<n>-r<r>`, `RF<k>`, `C<n>`, `C<n>-r<r>`, `E<n>`) | fix-task-agent | responde os IDs da origem |
| `escalacao-E<n>.md`, `review-E<n>.md` | orquestrador (o pipeline-agent grava as decisões); revisor | `E<n>-XX`, `RE<n>-XX` |
| `pr-descricao.md`, `pr-body.json`, `pr-criado.json`, `remoto-P<n>.md` | pr-agent e scripts | — |
| `esteira-C<n>.md`, `esteira-logs/` | `esteira-pr.mjs` | — |
| `ci-C<n>.md`, `review-C<n>-r<r>.md` | pr-agent: triagem das falhas; revisor | `C<n>-XX`, `RC<n>.<r>-XX` |
| `ia-C<n>.md` | revisor: triagem do Code Review IA | responde `IA-<hash>` |
| `estado.md` | todos os orquestradores | — |

## `estado.md`

Atualize ao fim de cada passo; é por ele que se retoma sem refazer rodada. Linhas `chave: valor`, depois do cabeçalho do preparo:

```
graduacao_passo: <passo concluído> → <próximo passo>
rodada_review: <N>
visual: <aprovada na R<N> | não se aplica>
sha_impl: <commit da implementação>
sha_master: <master integrada>
sha_merge: <commit do merge>
pr: <id> | nenhum
sha_push: <último SHA empurrado>
esteira: C<n> verde | vermelha | rodando
aguardando: E<n> | P<n> | —
```

## Baseline de cada revisão

| Revisão | O que o revisor lê |
|---|---|
| rodada 1 | diff inteiro contra o SHA-base do `preflight.md` |
| rodadas 2 e 3, `RF2`, `E<n>` | o `delta-*.diff` da revisão |
| `RF1` | critérios de aceite em `<sha_master>...HEAD`, mais `delta-final.diff` |
| `M<n>` | `sha_impl`, só os arquivos com conflito semântico ou de migration |
| `C<n>` | o `sha_push` de `ci-C<n>.md` |

`foto-arvore.mjs` saiu com `1` (foto podada ou ausente): passe o diff inteiro da baseline e diga isso no prompt.
