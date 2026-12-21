# Modo: correção (lente B; também no modo completo)

| Ler na pasta da WI | Recorte | Saída | IDs |
|---|---|---|---|
| `regras-wi.md`, `impl-*.md` (só os desvios e o ciclo TDD), `pre-review-*.md` (se houver); do plano, os critérios e as "Decisões" | todo o diff da WI desde a baseline | `review-R1-B.md` | `R1-BXX` |

## 1. O código funciona?

Os outros eixos perguntam se o código segue as regras e o plano. Este pergunta **se ele funciona** — e é onde moram os buracos que uma revisão do PR em sessão separada acha. Para **cada ramo novo ou alterado**, responda com o código aberto:

- **Que entrada leva a cada lado do ramo, e o que acontece no lado de erro?** Exceção engolida, `catch` vazio, `catch` que loga e segue, retorno padrão silencioso (`null`, lista vazia, `0`) onde o chamador esperava erro, `Result` de falha que ninguém lê.
- **Bordas:** nulo, vazio, coleção vazia, um elemento, limite (0, 1, máx, máx+1), duplicados, ordenação, paginação na última página, datas e fuso, cultura (vírgula decimal), texto com acento ou muito longo.
- **Assíncrono:** `await` faltando, `.Result`/`.Wait()`, `async void`, `CancellationToken` não propagado, tarefa disparada e esquecida, ordem de efeitos que muda com a concorrência.
- **Persistência:** unidade de trabalho/transação (salva parcial se o segundo passo falhar?), `SaveChanges` faltando ou duplicado, N+1, tracking, migration que perde dado, **filtro de tenant, carteira, visibilidade ou RLS em toda consulta nova**.
- **Autorização:** toda rota/handler novo tem a policy dos irmãos; o id que vem na rota ou no corpo pertence ao usuário/tenant (IDOR); o frontend esconder o botão não é autorização.
- **Contrato ponta a ponta:** DTO ↔ frontend (nome, nulabilidade, enum, formato de data), código e mensagem de erro que o frontend trata, campo novo que o mapeamento existente não copia.
- **Frontend:** subscription sem `takeUntilDestroyed`/unsubscribe, estados vazio/carregando/erro da spec, submit duplo, formulário que valida no cliente e não no servidor, `OnPush` sem gatilho de detecção, rota/guard, acessibilidade que a spec pede.
- **Idempotência e reentrância:** clique duplo, retry de mensagem/fila, reprocessamento.
- **Segurança:** injeção (SQL, HTML), dado sensível em log ou resposta, segredo em config versionada.

**Todo achado de Correção traz o cenário de falha:** a entrada ou o estado concretos → o resultado errado observável. Quando for barato de provar, prove (teste dirigido, seção 2). Sem cenário concreto não é achado: anote a dúvida em "Verificações executadas".

## 2. Verde não é prova

Critérios da `060-dotnet-code-style-tests.mdc`, §"Desenho de teste" (abra a seção quando o diff tocar testes ou backend e o `regras-wi.md` não a resumir). Responda, para a entrega:

- **A defesa dispara?** Se a entrega adiciona guard, fail-fast, limite, authz, validação ou header, provoque a condição e observe a consequência real. Teste que só passa pelo caminho feliz não prova a defesa.
- **Algum teste novo é vácuo?** Assert que não falharia se o código fosse removido, mock que devolve o próprio valor esperado, teste que só verifica que "não lançou". Teste fraco é 🧹; critério de aceite que fica sem prova por causa dele é 🟡.
- **O discriminante da fatia** (o teste que o plano elegeu) veio `[visto]` no relatório de implementação? Sem isso, o item não fecha.
- **O que foi chamado de "opcional", "fora de escopo" ou "resíduo" é mesmo isso?** O que o próprio fix precisou para funcionar não é opcional; se o padrão existe nos irmãos, o ônus é de quem implementou mostrar por que não se aplica.

Você **pode e deve** rodar teste dirigido (projeto único, `--filter`) quando houver dúvida real e for barato — isso é verificação, não gate. O gate é a esteira do PR. Declare no relatório o que rodou e o que deixou de rodar e por quê; silêncio não se distingue de esquecimento.
