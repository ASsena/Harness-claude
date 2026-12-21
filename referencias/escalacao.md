# Escalação: como parar e voltar

Vale para o `graduation-agent` e o `pr-agent`. Você é subagente: não pergunta ao dev, devolve a pergunta pronta.

## Parar

1. Grave `escalacao-E<n>.md` (próximo `n` livre). Conflito de merge usa o `merge-M<n>.md`. **Escreva cada pergunta como manda `perguntas.md`, nesta pasta** (leia antes da primeira). Formato:

   ```markdown
   # E<n> — <assunto em linguagem comum> (tipo: <tipo>)

   ## E<n>-01 — <assunto>
   <contexto: onde estamos, o que acontece, por que a decisão é do dev>

   **Pergunta:** <uma frase>
   1. **<opção> (Recomendado).** <efeito e porquê>
   2. **<opção>.** <efeito>

   Detalhe técnico: <arquivo:linha, IDs de origem, o que já foi tentado>

   Decisão do dev:
   ```

2. `estado.md`: `aguardando: E<n>` e o passo em que parou. Servidores da verificação visual e merge em andamento continuam como estão.
3. Feche a fase em curso com `-Status escalado` e devolva **uma linha**: `Escalado: <tipo> — ver <arquivo>`.

| Tipo | Quando | Opções típicas |
|---|---|---|
| `review` | rodada 3 ou `RF2` com 🔴/🟡 persistente; decisão estrutural sem ADR | aceitar como dívida · corrigir com orientação · parar |
| `produto` | perguntas 🔵 da revisão (não bloqueiam: vão juntas, no fim da etapa 1) | mudar agora · deixar como está · virar WI |
| `visual` | ambiente não sobe, falta credencial, decisão visual ambígua | arrumar o ambiente e repetir · seguir com os itens como **não verificados** · parar |
| `build` | 2 compilações vermelhas seguidas | corrigir com orientação · parar |
| `correcao` | estourou `r2` da revisão de M ou de C | aceitar como dívida · corrigir com orientação · parar |
| `fix` | fix em conflito com decisão fechada do plano, impossível sem quebrar teste, ou trava violada | manter a decisão · mudar a decisão · parar |
| `conflito de merge` | conflito semântico ou de migration; master local divergiu | a resolução escolhida · desistir da integração |
| `esteira` | vermelha depois da `C2`, infraestrutura, vermelha também na master, não reproduz, espera estourada, sem acesso, achado procedente do Code Review IA | o dev resolve na esteira e manda retomar · autorizar correção extra (`C3`) · parar com o PR aberto |
| `remoto` | push ou PR negado; push rejeitado (a branch remota andou) | o dev executa ou ajusta e manda retomar · tentar de novo · parar sem push |

## Voltar

Com `Decisão do dev: …` gravada sob cada pergunta, leia o arquivo, abra a fase `escalacao-E<n>` e aplique:

- **Aceitar como dívida, descartar, deixar como está, virar WI:** sai do ciclo e entra no relatório final, com o ID.
- **Corrigir, mudar a decisão ou mudar agora:** foto `antes-fix-E<n>`, `harness:fix-task-agent` com `escalacao-E<n>.md` e os IDs (`fix-E<n>-g<k>.md`; ver `correcao.md`), compilação e **uma** revisão `review-E<n>.md` (com `model: "sonnet"` na chamada do Agent) sobre `delta-E<n>.diff` (não consome rodada). Ainda com 🔴/🟡 nos mesmos itens: nova escalação. Decisão do plano mudada entra no relatório como "decisão alterada na E<n>"; o plano não é editado.
- **Correção extra da esteira:** passo 4 do `pr-agent` com `C<n+1>`. **Retomar o acompanhamento:** passo 3 com o mesmo `C<n>`.
- **Itens não verificados:** relatório final, com o motivo.
- **Parar:** `git merge --abort` se houver merge em andamento, derrube os servidores de `visual-servidores.md`, não commite nem empurre nada novo e devolva o estado atual. PR já aberto fica aberto.

Depois, continue do passo em que parou.
