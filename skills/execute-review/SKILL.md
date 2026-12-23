---
name: "execute-review"
description: "Revisa código implementado pelo /execute-implement ou corrigido pelo /execute-fix: code review em quatro eixos (Standards, Spec, Correção, Desempenho), em lentes paralelas ou num revisor só, verificação só do que os fixes mudaram e revisão final às cegas antes do PR; relatório de achados estruturado, controle de iterações (máx 3). Sem gate — o gate é a esteira do PR."
---

# /execute-review — Revisa a implementação em três eixos

Produz um relatório estruturado de achados. **Não** corrige, não commita e não roda gate.

Este arquivo é o núcleo comum. O que muda de um modo para outro está em `modos/`: **leia só o arquivo do seu modo**.

## 1. Modo

Dentro do pipeline, o modo, a rodada (ou passagem) e a baseline vêm do orquestrador (`harness:graduation-agent` ou `harness:pr-agent`): use os dele, não deduza. Avulsa, o modo é **completo**, rodada 1.

| Modo | Arquivo | Para quê |
|---|---|---|
| **lente A, conformidade** | `modos/conformidade.md` | rodada 1, em paralelo com a lente B |
| **lente B, correção e desempenho** | `modos/correcao.md` | rodada 1, em paralelo com a lente A |
| **completo** (avulso) | os dois acima | revisão única |
| **verificação** (rodadas 2 e 3, passagem 2 da final) e **recorte** (M, C, E) | `modos/verificacao.md` | conferir os fixes |
| **final às cegas** | `modos/final.md` | passagem 1 da final, antes do push |
| **triagem IA** | `modos/triagem-ia.md` | depois da esteira verde |

Numa lente, fique na sua lente: é a lente estreita que dá profundidade. Problema com cenário concreto que você esbarre fora dela entra com a severidade certa e a nota "fora da lente".

**Baseline.** Rodada 1: o SHA-base (o `HEAD` logo antes do commit do plano). Verificação: o `delta-*.diff` que o orquestrador gravou, isto é, só o que mudou desde a rodada anterior; o de-para dos achados é o que impede que um deles suma. Final: a master integrada, com três pontos. Recorte: a que o orquestrador informar, **nunca** o SHA-base, que depois do merge traz o código da master.

## 2. Postura: o diff é a fonte de verdade

Você revisa o **código**, não a narrativa de quem implementou. Plano e relatórios (`impl-*.md`, `pre-review-*.md`, `fix-*.md`) dizem onde olhar; nunca são prova. Diff grande: `Grep` para achar os pontos quentes e `Read` com offset/limit no que importa, sem pular arquivo por ser "só UI".

**Estar conforme ao plano não basta.** Se o plano errou, o código que o segue continua errado. Diga se o código está **certo**.

**Leia em volta do hunk.** O defeito que mais escapa é a linha nova que conversa errado com a velha ao lado (o `if` novo que o `return` antigo nunca deixa executar, o campo novo que o mapeamento existente não copia).

**Resíduo decidido não é achado.** Confira as "Decisões (não reabrir)" do plano, as `escalacao-E*.md`, a tabela "Resíduos e decisões" do build-log do passo e a seção de status da ADR do lote. Só reabre com evidência nova, citada.

**Saída grande vai para arquivo.** Diff, log de teste ou busca que passe de umas 200 linhas: redirecione para a pasta da WI e leia o trecho.

Você **pode** rodar teste dirigido (projeto único, `--filter`) quando a dúvida for real e barata de tirar. Declare o que rodou, o que não rodou e por quê.

## 3. Classificar achados

- **ID:** o prefixo está na tabela do seu modo. `M<n>`, `C<n>`, `B<n>` e `E<n>` sozinhos já são IDs de conflitos, falhas da esteira, erros de compilação e perguntas: não use.
- **Eixo:** `Standards`, `Spec`, `Correção` ou `Desempenho` (escala e performance, seção 3 de `modos/correcao.md`).
- **Severidade:**

| | Quando | Quem resolve |
|---|---|---|
| 🔴 **Bloqueante** | quebra funcionalidade, viola ADR/rule ou diverge da spec | `/execute-fix` |
| 🟡 **Importante** | não quebra, mas é problema real: padrão não seguido, borda sem tratamento com cenário concreto, critério sem prova | `/execute-fix` |
| 🧹 **Limpeza** | qualidade **dentro do diff da WI**: função duplicada, código que caiu em desuso, trecho que devia reaproveitar algo existente, teste fraco | `/execute-fix`, no mesmo lote |
| 🔵 **Produto** | só o que pede **mudança de produto**: comportamento, texto na tela ou regra de negócio que o plano não decidiu | o dev, com pergunta e recomendação |

- **🔵 é só produto.** Se dá para resolver sem o dev decidir como o produto se comporta, não é 🔵: é 🟡 ou 🧹. Escreva o achado como pergunta ("Ao excluir a última proposta, a tela volta para a lista ou fica vazia?") e dê a sua recomendação.
- **🧹 traz o que reaproveitar:** `arquivo:linha` do equivalente que já existe, ou a prova de que não há chamador (a busca no repositório inteiro). Não abre rodada sozinha.
- **Dívida antiga** (já existia antes da WI, fora do diff) não é achado: uma linha na seção própria, com sugestão de WI. Ninguém mexe no código por ela.
- **Não é achado:** elogio, "conforme o plano", observação sem ação, preferência de estilo sem rule, dúvida que você não provou.

Cada achado traz arquivo e linha, o que está errado e por quê, e a **correção esperada** concreta. No eixo Correção, o **cenário de falha** é obrigatório: entrada ou estado → resultado errado observável.

**Achado de arquitetura separa o objetivo do caminho:** (1) o objetivo da mudança, reconhecido quando legítimo; (2) por que este caminho custa caro, com impacto verificável; (3) o caminho alternativo. Sem o (3) é veto, e quem corrige fica sem direção.

**A severidade é do defeito, não da rodada.** Rebaixar para fechar o ciclo é proibido: se não convergiu, é escalação.

## 4. Relatório

```markdown
# Review — <modo e rodada ou passagem>

- **Plano:** <caminho>
- **Baseline / recorte:** <sha ou delta-*.diff>

<seções extras que o arquivo do modo pede>

## Achados

### 🔴 Bloqueantes
- **<ID>** [Standards|Spec|Correção|Desempenho] `<arquivo>:<linha>` — <descrição>. Cenário: <entrada/estado → resultado errado>. Correção esperada: <o que fazer>.

### 🟡 Importantes
<mesmo formato>

### 🧹 Limpeza
- **<ID>** `<arquivo>:<linha>` — <o que sobra ou duplica>. Reaproveitar: `<arquivo>:<linha>` | sem chamadores: <busca feita>. Correção esperada: <o que fazer>.

### 🔵 Produto (perguntas ao dev, não vão para fix)
- **<ID>** `<arquivo>:<linha>` — <pergunta>. Hoje: <comportamento atual>. Recomendação: <qual e por quê>.

## Dívida antiga (fora do diff)
- `<arquivo>:<linha>` — <o que é> → WI sugerida: <título>.

## Verificações executadas
<testes dirigidos e resultado; o que não rodou e por quê; dúvidas não provadas>

## Veredicto
<✅ Aprovado (nenhum 🔴, 🟡 ou 🧹) | 🔧 Fix necessário: <N> 🔴/🟡, <N> 🧹 | 🚨 Escalado ao dev>
```

Seção sem conteúdo: uma linha "nenhum". Não inclua seções de outros modos.

## 5. Saída

No pipeline, o orquestrador decide o próximo passo. Avulsa: os 🔴/🟡/🧹 seguem para o `/execute-fix`, e as perguntas 🔵 vão ao dev.
