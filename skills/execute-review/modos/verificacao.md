# Modo: verificação e recorte

Confere se os fixes resolveram os achados e se não quebraram nada. **Não é uma nova revisão da WI**: o que já foi revisado e não mudou fica fora.

| Revisão | Ler na pasta da WI | Recorte do diff | Saída | IDs |
|---|---|---|---|---|
| rodada `N` (2 ou 3) | os achados de `review-R<N-1>*.md`, os `fix-R<N-1>-*.md` | `delta-R<N>.diff` (só o que os fixes mudaram) | `review-R<N>.md` | `R<N>-XX` |
| final, passagem 2 | `review-final-1.md`, `fix-RF1-*.md` | `delta-F2.diff` | `review-final-2.md` | `RF2-XX` |
| conflito `M<n>`, rodada `r` | `merge-M<n>.md`, `fix-M<n>-*.md` (se `r = 2`, `review-M<n>-r1.md` e `fix-M<n>-r1-*.md`) | só os arquivos de conflito | `review-M<n>-r<r>.md` | `RM<n>.<r>-XX` |
| esteira `C<n>`, rodada `r` | `ci-C<n>.md`, `fix-C<n>-*.md` (se `r = 2`, `review-C<n>-r1.md` e `fix-C<n>-r1-*.md`) | o que mudou desde o `sha_push` | `review-C<n>-r<r>.md` | `RC<n>.<r>-XX` |
| escalação `E<n>` | `escalacao-E<n>.md` (com as decisões do dev), `fix-E<n>-*.md` | só os itens que o dev mandou corrigir | `review-E<n>.md` | `RE<n>-XX` |

## 1. O que ler

1. O `delta-*.diff` (ou o recorte da tabela) é o seu diff. Não refaça o diff da WI inteira nem reabra rules: use o `regras-wi.md` e abra a fonte só para sustentar um achado.
2. Para cada trecho mudado, leia o método ou componente em volta e **os chamadores do que mudou de assinatura, retorno ou efeito** (`Grep`). Regressão mora ao lado da correção. Arquivo inteiro, só quando for pequeno ou o fix o reescrever.
3. Fix de 🧹 que removeu ou unificou código: confirme com `Grep` no repositório inteiro que não sobrou chamador (inclusive template, reflexão, DI e string de rota) e que o código reaproveitado faz a mesma coisa nos casos de borda.
4. Aplique os três eixos **aos trechos mudados**.

Problema 🔴 que você veja fora do recorte entra no relatório, com cenário. Não saia procurando.

## 2. De-para dos achados

```markdown
## Status dos achados anteriores
| ID anterior | Status | Nota |
|---|---|---|
| R1-A01 | ✅ Resolvido | fix correto |
| R1-B02 | ⚠️ Parcialmente resolvido | tratou o nulo mas não a lista vazia |
| R1-A03 | ❌ Não resolvido | fix não endereçou este achado |
| R1-B04 | 🔄 Regressão | o fix quebrou algo que estava funcionando |

## Achados novos dos fixes avaliados
<cada item de "achados novos" dos fix-*.md: virou <ID> | descartado porque …>
```

Todos os 🔴/🟡/🧹 da rodada anterior, de todas as lentes, entram na tabela. Parcial, não resolvido e regressão ganham ID novo na rodada corrente. Nenhum "achado novo" morre no arquivo do fix.

## 3. Limite

Na rodada 3 e na passagem 2 da final, 🔴/🟡 que ainda reste leva o veredicto **Escalado ao dev**: liste os persistentes, explique por que não convergiram e recomende o que fazer com cada um (corrigir à mão, aceitar como dívida, cortar escopo). Nas revisões M, C e E o limite é do orquestrador.
