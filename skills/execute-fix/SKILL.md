---
name: "execute-fix"
description: "Corrige achados reportados pelo /execute-review: aplica fixes cirúrgicos nos 🔴/🟡 e a limpeza 🧹, sem expandir escopo. Referencia cada achado pelo ID. Devolve ao /execute-review para revalidação."
---

# /execute-fix — Corrige achados do review

Recebe o relatório do `/execute-review` e corrige **somente** os achados 🔴 (bloqueantes), 🟡 (importantes) e 🧹 (limpeza). É cirúrgico: não expande escopo, não melhora o que não foi reportado, não refatora "já que está aqui".

## Entrada

- Relatório do `/execute-review` com achados classificados e numerados — ou, dentro do pipeline, outro relatório com IDs (erros da checagem de compilação `B<n>`, falhas da esteira do PR `C<n>`, conflitos `M<n>`, decisões do dev `E<n>`).
- O plano original (para não desviar do escopo).

## 1. Regras de ouro

### Só o que o review pediu

O fix endereça **exclusivamente** os achados 🔴, 🟡 e 🧹 do relatório. Para cada linha de código que você tocar, deve existir um ID de achado (`R<N>-XX`, ou o prefixo do relatório que você está respondendo) que justifica a mudança.

Proibido:
- Corrigir algo que você "notou ao passar por perto".
- Refatorar código adjacente que nenhum achado cita.
- Adicionar testes além dos que o review pediu.
- Melhorar naming de coisas que o review não citou.
- Endereçar achados 🔵 (produto): são perguntas ao dev. Só entram depois de respondidas, com ID de escalação.

Se durante o fix você encontrar um problema real que o review não pegou, **não corrija**: registre-o na saída como "achado novo descoberto durante fix" para o review seguinte avaliar.

### Limpeza (🧹): reaproveitar e remover com prova

- **Duplicado:** abra o equivalente que o achado cita, confirme que faz a mesma coisa nos casos de borda e troque a cópia por ele. Se diferem, não force: registre a diferença e devolva.
- **Em desuso:** antes de apagar, procure chamadores no **repositório inteiro**, não só nos arquivos do diff: código, templates, testes, registro de DI, reflexão, rotas e textos com o nome. Achou um chamador: não apague, devolva com o `arquivo:linha`.
- **Teste fraco:** faça-o falhar quando o código está errado; não apague teste para limpar.
- Só o que está no diff da WI. Dívida antiga fica como está.
- Rode os testes dirigidos do código reaproveitado e de quem o chama, e ponha a busca feita no relatório.

### Não introduza regressões

Antes de considerar um achado corrigido:
- Releia o código ao redor da mudança.
- Verifique se a correção não quebra algo que estava funcionando.
- Se o achado pedia mudança em vários arquivos, faça todos — fix parcial é pior que não fazer.

### Respeite as decisões fechadas

O plano tem uma seção "Decisões (não reabrir)". Se um achado do review conflitar com uma decisão fechada, **não resolva sozinho**: registre o conflito na saída para o dev decidir. O review pode estar certo e a decisão precisar mudar, mas essa mudança não é sua.

## 2. Executar os fixes

Para cada achado, os 🔴/🟡 primeiro e os 🧹 depois, na ordem do relatório:

1. **Leia o achado** — entenda o que está errado e o que a "correção esperada" pede.
2. **Leia o arquivo** — não corrija de memória. Leia o estado atual do arquivo.
3. **Aplique a correção** — usando Edit para mudanças pontuais, Write só se precisar criar arquivo novo.
4. **Verifique** — releia o trecho corrigido e confirme que faz sentido no contexto.

## 3. Testes impactados

**Falha que veio de fora do review** (compilação, esteira): reproduza antes de corrigir — o mesmo comando de build/lint, ou `--filter` exatamente nos testes que falharam. O que não reproduz localmente não se corrige por palpite: vai para a seção "Não reproduzido" do relatório.

Se o fix alterou comportamento (não apenas naming/estilo):
- Rode os testes que cobrem o trecho alterado.
- Se um teste quebrou por causa do fix, corrija o teste **se e somente se** o fix está correto e o teste refletia o comportamento errado.
- Se o teste quebrou e o fix parece errado, reverta o fix e registre como "não consegui corrigir sem quebrar teste existente".

## 4. Produzir o relatório do fix

```markdown
# Fix — resposta a <arquivo do relatório respondido>

- **Relatório respondido:** <ex.: review-R1.md> (rodada <N> do review)
- **Achados endereçados:** <quantidade> de <total 🔴/🟡/🧹 atribuídos a você>

## Correções aplicadas

| ID do achado | Status | O que foi feito |
|---|---|---|
| R<N>-01 | ✅ Corrigido | <descrição curta da correção> |
| R<N>-02 | ✅ Corrigido | <descrição curta da correção> |
| R<N>-03 | ⚠️ Parcial | <o que foi feito e o que faltou, com motivo> |
| R<N>-04 | ❌ Não corrigido | <por que não foi possível — conflito com decisão, dependência externa, etc.> |

## Arquivos alterados
<lista de arquivos tocados pelo fix, com o ID do achado que motivou cada um>

## Limpeza
<para cada 🧹: o que foi reaproveitado (`arquivo:linha`) ou removido, e a busca de chamadores no repositório inteiro com o resultado; omitir quando não houver>

## Testes
- Testes rodados: <lista ou "nenhum — fix foi apenas de estilo/naming">
- Resultados: <passou/falhou>

## Achados novos descobertos durante fix
<achados que você encontrou mas NÃO corrigiu — ficam para o review seguinte avaliar>
- <descrição> em `<arquivo>:<linha>` — descoberto ao corrigir R<N>-XX.

## Conflitos com decisões fechadas
<achados cujo fix conflitaria com decisão do plano — escalar ao dev>
- R<N>-XX conflita com decisão "<qual>" — <explicação>.

## Não reproduzido
<falhas de compilação ou da esteira que não reproduziram localmente — o comando rodado, o resultado e a diferença de ambiente suspeita; omitir quando não houver>
```

## 5. Saída

Entregue o relatório do fix ao `/execute-review` para a rodada seguinte. O review confere só o que você mudou:
- Os achados foram realmente corrigidos.
- Não houve regressões.
- Achados novos (se houver) precisam de tratamento.

**Não commite.** Dentro do pipeline, o commit é do `harness:graduation-agent` (ou do `harness:pr-agent`, na correção da esteira).