'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runEnvDocsCheck } = require('./check-env-docs.cjs');

test('check-env-docs: valida repositório real com sucesso', () => {
  const res = runEnvDocsCheck(path.resolve(__dirname, '..'));
  assert.equal(res.filesChecked, 4);
});

test('check-env-docs: falha quando código usa variável ausente do .env.example e docs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedehub-env-gate-'));
  try {
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/api/src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/merchant-web/src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/storefront/src'), { recursive: true });

    fs.writeFileSync(path.join(dir, '.env.example'), 'PORT=3001\n');
    fs.writeFileSync(path.join(dir, 'apps/api/.env.example'), 'PORT=3001\n');
    fs.writeFileSync(path.join(dir, 'apps/merchant-web/.env.example'), 'NEXT_PUBLIC_API_URL=http://localhost:3001/api\n');
    fs.writeFileSync(path.join(dir, 'apps/storefront/.env.example'), 'NEXT_PUBLIC_API_URL=http://localhost:3001/api\n');
    fs.writeFileSync(path.join(dir, 'docs/AMBIENTE_E_VARIAVEIS.md'), '`PORT` `NEXT_PUBLIC_API_URL`\n');

    // Variável nova usada via process.env e ConfigService ausente do template
    fs.writeFileSync(
      path.join(dir, 'apps/api/src/sample.ts'),
      "export const a = process.env.NEW_UNDOCUMENTED_VAR;\nexport const b = (c: any) => c.get('ANOTHER_MISSING_VAR');\n",
    );

    assert.throws(
      () => runEnvDocsCheck(dir),
      /NEW_UNDOCUMENTED_VAR/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-env-docs: falha quando segredo é colocado em NEXT_PUBLIC_*', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pedehub-env-secret-'));
  try {
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/api/src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/merchant-web/src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/storefront/src'), { recursive: true });

    fs.writeFileSync(path.join(dir, '.env.example'), 'PORT=3001\n');
    fs.writeFileSync(path.join(dir, 'apps/api/.env.example'), 'PORT=3001\n');
    fs.writeFileSync(path.join(dir, 'apps/merchant-web/.env.example'), 'NEXT_PUBLIC_API_SECRET=oops\n');
    fs.writeFileSync(path.join(dir, 'apps/storefront/.env.example'), 'NEXT_PUBLIC_API_URL=http://localhost:3001/api\n');
    fs.writeFileSync(path.join(dir, 'docs/AMBIENTE_E_VARIAVEIS.md'), '`PORT` `NEXT_PUBLIC_API_URL` `NEXT_PUBLIC_API_SECRET`\n');

    assert.throws(() => runEnvDocsCheck(dir), /NEXT_PUBLIC_API_SECRET/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
