# Modo: triagem do Code Review IA

| Ler na pasta da WI | Recorte | Saída |
|---|---|---|
| a seção "Code Review IA" do `esteira-C<n>.md` | o código citado em cada discussão, contra `<baseline>...HEAD` | `ia-C<n>.md`, responde `IA-<hash>` |

Depois da esteira verde, o orquestrador traz as discussões ativas do Code Review IA (`IA-<hash>`, com arquivo, linha, severidade e título). Para cada uma, abra o código citado no estado atual da branch e responda:

- **Procede** — o problema existe no código do PR, com cenário concreto. Dê a severidade da **nossa** escala (seção 3 da skill), que não precisa ser a do bot, e a correção esperada.
- **Não procede** — diga por quê, com `arquivo:linha` e o trecho que mostra (o guard que já existe, a decisão do plano, a rule que permite). É o texto que o revisor humano vai usar para responder `Falso positivo: …` — você não responde na discussão.
- Discussão já respondida por humano: não reavalie; só registre a decisão dele.

Saída: `ia-C<n>.md`, uma linha por `IA-<hash>` com veredito, severidade e evidência. Não é rodada de review: não há de-para nem veredicto de rodada.
