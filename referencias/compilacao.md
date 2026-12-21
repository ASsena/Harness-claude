# Checagem de compilação (`B<n>`)

Não é o gate. Só evita gastar uma volta da esteira com erro que um build acha em dois minutos. **Nunca** `run-gate.ps1`, teste ou suíte inteira aqui. `<plugin>` é a pasta acima desta.

## 1. Descobrir os comandos (uma vez por WI)

Existe `<WorkDir>/compilacao.json`? Pule. Senão, leia os passos dos gates `Required` da `master` (a rule `110`, "Quem prova o quê", lista quais são): `devops/pr-gate.yml`, `devops/templates/pr-gate-stage.yml` e `devops/templates/pr-gate-frontend-stage.yml`. Copie só build, lint e **as travas de análise estática**, na mesma configuração. Conferido em 2026-11-26 (**o YAML prevalece**):

```json
{
  "origem": ["devops/templates/pr-gate-stage.yml", "devops/templates/pr-gate-frontend-stage.yml"],
  "comandos": [
    { "cmd": "dotnet build platform/backend/Insurtech.Platform.slnx --configuration Release -p:StaticAnalysisReport=true --nologo", "quando": ["platform/backend/"] },
    { "cmd": "node devops/static-analysis/check.mjs backend", "quando": ["platform/backend/"] },
    { "cmd": "npm run lint", "cwd": "platform/frontend", "quando": ["platform/frontend/", "devops/static-analysis/", "!platform/frontend/_imports/"] },
    { "cmd": "npm run lint:sonar", "cwd": "platform/frontend", "quando": ["platform/frontend/", "devops/static-analysis/", "!platform/frontend/_imports/"] },
    { "cmd": "npm run ng -- build broker-web --configuration production", "cwd": "platform/frontend", "quando": ["platform/frontend/", "!platform/frontend/_imports/"] }
  ]
}
```

- Um `ng build` por app afetada: `broker-web`, `admin-web`, `sales-site`. Lib compartilhada (`core`, `shared`, `layout`, `design-system`) afeta as três.
- `npm ci` antes, à mão, só se `node_modules` faltar ou o `package-lock.json` mudou.
- **As travas não são opcionais:** a esteira reprova por elas (WI 3767). Trava backend pronta = `Resumo:` com `novas=0`, sem `CRESCEU`, `CONFIG PROIBIDA` nem `SUPRESSÃO INVÁLIDA`. Trava vermelha se resolve no código, nunca em `devops/static-analysis/`.

## 2. Rodar

Abra a fase `compilacao-B<n>` e rode em Bash com `run_in_background` (passa de 2 minutos):

`node "<plugin>/scripts/graduacao.mjs" compilar --workdir <WorkDir> --base <SHA-base antes do merge, sha_master depois> --n <n>`

O script escolhe os comandos pelo diff, guarda o log em `build-B<n>.log` e imprime só as linhas de erro. Não leia o log inteiro.

- **`0` verde:** feche a fase e siga.
- **`1` vermelho:** grave `build-B<n>.md` com um ID `B<n>-XX` por erro (arquivo:linha, mensagem, comando que reproduz), corrija (`correcao.md`, saída `fix-B<n>-g<k>.md`) e rode `B<n+1>` no mesmo ponto. Segunda vermelha seguida: escalação `build`.
