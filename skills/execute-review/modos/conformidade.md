# Modo: conformidade (lente A; também no modo completo)

Eixos Standards e Spec, mais a classificação estrutural.

| Ler na pasta da WI | Recorte | Saída | IDs |
|---|---|---|---|
| `regras-wi.md`, `preflight.md`, `impl-*.md`, `pre-review-*.md` (se houver) | todo o diff da WI desde a baseline | `review-R1-A.md` | `R1-AXX` |

Rubrica do repositório: rode `.cursor/commands/execute-code-review.md` sobre o diff e aplique `docs/contexts/code-audit-mode.md` (cobre o previsto? escopo extra? ADRs respeitados? rules da área seguidas? testes adequados? sincronização reversa spec ← código?). Abra os dois uma vez, no começo.

## 1. Classificação estrutural (antes dos eixos)

**Classifique a mudança pelo que o diff faz, não pelo rótulo do plano ou da fatia.** Pergunte sempre: *este diff muda protocolo, fronteira de módulo, modelo de domínio, superfície de autenticação/autorização, contrato de API ou configuração de segurança?*

- Se sim e o plano/ADR **não** registra essa decisão explicitamente → 🔴 Bloqueante [Spec]: mudança estrutural sem decisão registrada (regra de ADR do `CLAUDE.md` §2). Isso vale mesmo que a mudança esteja dentro de uma fatia do plano chamada "refatoração", "ajuste" ou "UI". O fix não resolve isso sozinho: a correção esperada é **escalar ao dev** com as opções reais — reverter o trecho estrutural · formalizar via ADR (critério de "quando oferecer ADR" da `domain-modeling`) · aceitar com ressalva · adiar.
- Olhe com atenção os arquivos que passam despercebidos num diff de UI: realms/config de identidade, `deploy/**`, `infra/**`, interceptors, guards, migrations, `appsettings*`, políticas de CORS/headers.

Registre o resultado no relatório (seção "Classificação estrutural"), mesmo quando a resposta for "não".

## 2. Standards

As regras que valem para a WI estão no `regras-wi.md` (resumo com link para a fonte, feito no preparo). Leia o resumo em vez de reabrir as rules. Abra a **fonte**, só na seção citada, quando:

- for reportar uma violação (o achado cita a rule e a seção, conferidas na fonte);
- o diff tocar uma área que o resumo não cobre (o mapa é a `005-documentation-context-hierarchy.mdc`). Diga no relatório qual faltou.

Sem `regras-wi.md` (WI preparada antes dele, ou revisão avulsa), abra as rules despachadas pela `005` a partir das áreas do diff: regra respondida de memória produz achado plausível e errado. Registre no relatório quais fontes abriu; o `/revise` usa essa lista.

Verifique:
- Convenções de código, estilo, naming.
- Padrões de arquitetura respeitados.
- Imports, DI, registrations corretos.
- Sem TODO sem WI.
- **Limpeza (🧹):** função, componente ou consulta nova que duplica algo que já existe (procure o equivalente no repositório inteiro antes de aceitar a nova); código que o diff deixou sem uso; código morto ou comentado.

**Antes de chamar algo de violação de convenção, conte os irmãos.** Nome, sufixo ou padrão só é desvio se os pares **não** fizerem igual — abra os pares e meça. O inverso também vale: se os irmãos têm guard, validação ou registration e o código novo não tem, o default é espelhar.

## 3. Spec

Compare o que foi implementado contra:
- O plano (`.cursor/plans/*.plan.md`).
- A spec (`backlog/tasks/*.md`), se existir.
- Os critérios de aceite da WI.
- Os ADRs: os do `regras-wi.md`; **liste `docs/adr/`** e abra o que uma área tocada envolver e o resumo não trouxer. Registre quais abriu.

Verifique:
- Todas as fatias do plano foram implementadas; **cada critério de aceite tem código e teste que o provam** — critério sem prova é achado.
- Nenhum comportamento foi adicionado fora do escopo.
- **Área de impacto:** os arquivos do diff × a "Área de impacto" declarada na spec (`backlog/tasks/<id>-<slug>.md`, ADR-0039 §4). Arquivo fora do declarado é achado — mesmo legítimo (dependência descoberta na implementação), precisa estar justificado, porque é onde a WI colide com a task de outro dev sem ninguém perceber. Menor que o declarado é normal (a área é teto): só confirme que os critérios foram cobertos.
- Decisões fechadas no plano foram respeitadas.
- Contratos (API, frontend) estão conforme.
- O plano não contradiz nenhum ADR vigente. Se contradiz, o achado é do plano, não do código: 🔴 [Spec] com correção esperada "escalar ao dev" — o `/execute-fix` não resolve isso.

## 4. Seções extras do relatório

```markdown
## Critérios de aceite × prova
<cada critério → o código e o teste que o provam, ou "sem prova" (é achado)>

## Classificação estrutural
<o diff muda protocolo, fronteira de módulo, modelo de domínio, authn/authz, contrato de API ou config de segurança? sim/não; se sim, onde e se há decisão registrada>

## Conformidade de processo
<separada da qualidade do código: branch com o ID da WI (ADR-0039), WI vinculada, arquivos fora da área de impacto declarada, decisão estrutural sem ADR. Código exemplar pode não estar conforme por decidir no código algo que cabia a uma ADR; diga isso explicitamente>

## Rules e ADRs abertos
<fontes abertas além do regras-wi.md, e o que faltava nele>
```
