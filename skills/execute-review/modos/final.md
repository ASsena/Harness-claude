# Modo: final às cegas (passagem 1)

A última leitura antes de o código sair da máquina. O valor dela é **não herdar o roteiro**: quem lê os relatórios anteriores vê o que os outros já viram.

| Ler na pasta da WI | Nunca ler | Saída | IDs |
|---|---|---|---|
| `regras-wi.md`, `delta-final.diff`, `escalacao-E*.md` (decisões do dev); do plano, **só** os critérios de aceite e as "Decisões (não reabrir)" | `preflight`, `impl-*`, `pre-review-*`, `review-*`, `fix-*`, `merge-*`, `build-*` | `review-final-1.md` | `RF1-XX` |

A rodada 1 já leu o diff inteiro em duas lentes. Aqui são duas perguntas, nesta ordem:

## 1. Cada critério de aceite está no diff do PR?

O diff é `git diff <sha_master>...HEAD`. Comece pelo `--stat` e, **para cada critério**, vá aos arquivos que o realizam e siga o caminho de ponta a ponta (tela → chamada → handler → persistência → resposta → tela), lendo o código e o teste que o prova. Critério sem código, sem teste ou que falha num cenário concreto é achado.

No caminho de cada critério, procure o que derruba a entrega: autorização, tenant/RLS, estado de erro, contrato entre API e frontend, migration, e consulta ou lista que cresce sem limite com o volume (seção 3 de `modos/correcao.md`, só nos arquivos do caminho). Arquivo do diff que não serve a critério nenhum: olhe por que está ali (escopo extra é achado).

## 2. O que mudou depois da rodada 1 está certo?

O `delta-final.diff` traz só isso: os fixes e o que foi mexido depois do merge. Os arquivos com conflito resolvido vêm listados no prompt; leia-os contra a master (`git diff <sha_master>...HEAD -- <arquivos>`). Nesses trechos aplique os três eixos inteiros e confira os chamadores do que mudou. `delta-final.diff` vazio e sem conflito: diga isso e pule esta parte.

## 3. O que o Code Review IA da esteira acharia

Abra `docs/dev/regras/code-review-ai-context.md` e passe a lista dele **pelos arquivos que você já abriu**: modelo Lead × Contact × Opportunity, RLS e `tenant_id` fechando por falha, realms do Keycloak, camadas e fronteira de módulo, design system `broker-*`, migrations e `xmin`. Se existir `.claude/skills/review-pr/SKILL.md` ou `.claude/commands/review-pr.md` (no repositório ou em `~/.claude/`), use o critério dele que não esteja aqui; gate no CI, comentário no PR e voto não se aplicam antes do push.

Resíduo que o dev já decidiu não é achado.

## 4. Seções extras do relatório

```markdown
## Critérios de aceite × prova
<cada critério → o caminho no código e o teste que o prova, ou "sem prova" (é achado)>

## O que mudou depois da rodada 1
<arquivos conferidos, ou "nada mudou">

## Classificação estrutural
<o PR muda protocolo, fronteira de módulo, modelo de domínio, authn/authz, contrato de API ou config de segurança? sim/não; se sim, onde e se há decisão registrada. Sem decisão registrada: 🔴 [Spec], escalar ao dev>
```
