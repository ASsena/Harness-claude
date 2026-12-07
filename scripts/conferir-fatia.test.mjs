import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';

import { arquivosSemDono, comandosDeTeste, conferirFatia } from './conferir-fatia.mjs';

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-fatia-'));
  const git = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'wi-1']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  fs.writeFileSync(path.join(dir, 'a.cs'), 'x');
  git(['add', '.']);
  git(['commit', '-qm', 'base']);
  return { dir, git, head: git(['rev-parse', 'HEAD']) };
}

const IMPL_BOM = '# Fatia A\n## Arquivos alterados\n- src/Servico.cs\n## Ciclo TDD\n- `dotnet test Api.Tests.csproj --filter "FullyQualifiedName~ServicoTests"` [visto]\n';

describe('conferir-fatia', () => {
  it('extrai comandos de teste', () => {
    assert.deepEqual(comandosDeTeste(IMPL_BOM), ['dotnet test Api.Tests.csproj --filter "FullyQualifiedName~ServicoTests"']);
  });

  it('acha arquivo alterado sem dono', () => {
    assert.deepEqual(arquivosSemDono(['src/Servico.cs', 'src/Outro.cs'], [IMPL_BOM]), ['src/Outro.cs']);
  });

  it('aprova fatia limpa e reprova negação, commit e impl sem teste', () => {
    const r = repo();
    try {
      const wd = path.join(r.dir, 'tmp', 'pipeline', 'wi-1');
      fs.mkdirSync(wd, { recursive: true });
      fs.mkdirSync(path.join(r.dir, 'src'));
      fs.writeFileSync(path.join(r.dir, 'src', 'Servico.cs'), 'y');
      fs.writeFileSync(path.join(wd, 'impl-A.md'), IMPL_BOM);
      const ok = conferirFatia({ cwd: r.dir, workdir: 'tmp/pipeline/wi-1', fatia: 'A', head: r.head });
      assert.equal(ok.ok, true, ok.problemas.join('; '));
      assert.deepEqual(ok.avisos, []);

      fs.writeFileSync(path.join(wd, 'negacoes-A.txt'), 'soft-denied');
      fs.writeFileSync(path.join(wd, 'impl-B.md'), '# Fatia B\nimplementei tudo, confia, sem testes por aqui nesta fatia.\n'.repeat(2));
      r.git(['add', 'src']);
      r.git(['commit', '-qm', 'indevido']);
      const ruimA = conferirFatia({ cwd: r.dir, workdir: 'tmp/pipeline/wi-1', fatia: 'A', head: r.head });
      assert.equal(ruimA.ok, false);
      assert.equal(ruimA.problemas.length, 2);
      const ruimB = conferirFatia({ cwd: r.dir, workdir: 'tmp/pipeline/wi-1', fatia: 'B' });
      assert.match(ruimB.problemas.join(), /comando de teste/);
    } finally { fs.rmSync(r.dir, { recursive: true, force: true }); }
  });
});
