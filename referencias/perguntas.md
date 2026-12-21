# Perguntas ao dev

Quem responde é o dono do produto e revisor do PR. Ele **não está implementando**: não tem o código, o diff nem os relatórios abertos, e pode estar voltando de outra tarefa. A pergunta precisa fazer sentido para quem só leu a WI.

## Como montar

Uma pergunta por vez. Antes das opções, em texto corrido, de 3 a 6 frases:

1. **Onde estamos:** a WI (número e nome) e em que ponto do trabalho a dúvida apareceu.
2. **O que acontece:** o problema como se vê no sistema (tela, botão, regra, dado), com um exemplo concreto de uso. Se é só técnico, o que o dev perceberia: atraso, risco, retrabalho.
3. **Por que a decisão é dele:** o que a WI, a spec ou o plano não diz, ou diz em dois lugares de forma diferente.

Depois, a **pergunta em uma frase**, respondível sem abrir nada. E as opções:

- cada uma diz **o que muda para quem usa o sistema** e o custo (tempo, risco, o que fica de fora), não o que muda no código;
- a recomendada vem primeiro, marcada "(Recomendado)", com o porquê;
- "parar" ou "deixar como está" diz o que fica valendo.

## Linguagem

- Termo técnico, só se a decisão depende dele, com a explicação na mesma frase. Nome de classe, método, arquivo ou tabela não entra na pergunta: vai no fim, em "Detalhe técnico", para quem quiser conferir.
- IDs internos (`RF1-06`, `D-G`, `M1`, "fatia 3", "rodada 2") nunca aparecem sozinhos: diga o que são e ponha o ID entre parênteses no fim.
- Nada de "conforme o relatório": o dev não vai abrir o relatório para entender a pergunta.
- Dúvida que o código, a spec ou uma regra responde não vira pergunta: procure antes. Escolha técnica sem efeito visível, você decide e registra.

## Exemplo

Ruim:

> RF1-06: `ListContactHistoryAsync` expõe o label da outra opportunity. D-D só cobre o evento do contato. Corrigir ou aceitar?

Bom:

> Na WI 4079 (aba Anexos do contato), a revisão final achou um ponto que o plano não decidiu. Quando alguém move um anexo da oportunidade A para a B, o histórico das duas registra a troca, e cada uma mostra o nome da outra. Quem só tem acesso à oportunidade A passa a ler o número e o ramo da B, que pode ser de outro corretor. O plano só mandou esconder isso no histórico do contato.
>
> **O histórico deve mostrar o nome da outra oportunidade para quem não tem acesso a ela?**
>
> 1. **Esconder o nome (Recomendado).** Quem não tem acesso lê "movido para outra oportunidade". Protege a carteira dos corretores e atrasa a entrega em uma correção pequena.
> 2. **Deixar como está.** O histórico fica mais completo, e qualquer pessoa com acesso a uma das duas vê os dados básicos da outra.
>
> Detalhe técnico: histórico da oportunidade, achado RF1-06.

## Na ferramenta e no arquivo

- `AskUserQuestion`: o contexto vai no próprio campo da pergunta, porque o dev pode ver só o diálogo. `header` com o assunto ("Histórico"), nunca o ID. O efeito de cada opção vai na descrição dela.
- **Subagente grava a pergunta já neste formato** no arquivo de escalação, no `merge-M<n>.md` ou nas pendências do mockup. Quem leva ao dev confere e reescreve o que estiver em jargão, sem mudar o sentido nem a recomendação.

## Quando o dev não entende

Se o dev responde com dúvida sobre a pergunta ("não entendi", "o que é isso?", pede mais contexto) e você precisa perguntar de novo, a nota que fecha a fase começa com `reformulada:`, como em `-Nota "reformulada: historico troca vinculo: mascarar"`. É assim que o painel de métricas conta as perguntas que não ficaram claras na primeira vez.
