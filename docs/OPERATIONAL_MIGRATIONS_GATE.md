# Gate Permanente de Migrations e Procedimento Operacional

> **06/12/2026 — regra vigente após INFRA-DEV-01 e MVP-17.1.2:** Self-Hosted é o DEV oficial; Cloud está preservado para recuperação. Para promoção de pizzas, utilizar explicitamente `--target=self-hosted-dev`, após backup lógico com restauração testada e autorização específica. `--target=dev` continua tecnicamente apontando ao Cloud e não deve ser usado como substituto do alvo oficial. Os registros anteriores abaixo são históricos. Merge, migration, deploy, configuração remota e ativação financeira exigem autorizações independentes. A migration de pizzas e a migration paralela de impressão continuam locais nesta entrega; ver [relatório](MVP17_2_PIZZAS_FRACIONADAS.md).

> **05/12/2026 — INFRA-DEV-01:** novo alvo independente `--target=self-hosted-dev`, consultado por SSH com chave e hosts conhecidos obrigatórios, hostname/container DEV fixados e transação somente leitura. Validado **57/57** no ensaio. `--target=dev` continua apontando ao Cloud oficial; não foi redirecionado. Nenhuma migration foi reaplicada sobre o schema restaurado. [Relatório de restauração e gates pendentes](INFRA_DEV_01_SELF_HOSTED.md).

### Auditoria explícita do Self-Hosted DEV

```powershell
node scripts/migration-gate.cjs --target=self-hosted-dev --ssh-key=<caminho-local> --ssh-known-hosts=<caminho-local> --json
```

A porta PostgreSQL não precisa ser publicada. O gate verifica o host e o label Compose antes de consultar `supabase_migrations.schema_migrations`. O SSH usa `StrictHostKeyChecking=yes` e `BatchMode=yes`; a impressão digital deve ter sido validada por canal confiável. O alvo tem escopo exclusivo do novo DEV e não serve para produção. O uso da chave temporária do ensaio termina em 07/12/2026 00:00 UTC.

> **Revisão corretiva da #57:** 29.372 bytes LF, SHA-256 `c0a5bd0dbb486c79072f1c28fd89f77628545217df5849ca18f073938006291e`. Instalação limpa 0→57, upgrade 56→57, preços, auditoria e E2E aprovados localmente. Continua sem aplicação remota; backup/restauração, pré-check e autorização permanecem necessários.

> **04/12/2026 — MVP-17.1, correções de homologação:** baseline confirmada em `main@4a05e985` (PR #60). Conforme homologação informada pelo responsável, o **MVP-17 está publicado integralmente no DEV (56/56)**, com homologação humana parcial **14/28**. O **MVP-17.1 está implementado localmente**, com migration **#57 ainda não aplicada remotamente**; push/Draft PR e homologação final são registrados em [MVP17D1_HOMOLOGACAO_CATALOGO_UX.md](MVP17D1_HOMOLOGACAO_CATALOGO_UX.md). Inclui contrato enriquecido da listagem, editor de combos em quatro etapas, componentes independentes, preço único explícito, duplicação segura, disponibilidade inicial para tenant com uma unidade e vitrines sem cortes/preços coerentes. Este registro prevalece sobre os estados históricos anteriores. Merge, banco remoto, deploy e ativação continuam gates independentes.


## 1. Visão Geral e Princípios

O Sistema SaaS Delivery adota um **Gate Permanente de Migrations** obrigatório para impedir que novas funcionalidades sejam declaradas como disponíveis em ambientes compartilhados (como DEV ou Produção) sem a devida estrutura de banco de dados.

Princípios fundamentais:
- **Somente-Leitura (Read-Only):** O gate nunca aplica alterações automaticamente; ele audita o banco de dados alvo de forma não invasiva.
- **Identificação Explícita do Alvo:** É obrigatório definir o alvo da verificação (`--target=dev` ou `--target=local`), evitando suposições ou direcionamentos acidentais.
- **Bloqueio de Prontidão:** Se houver qualquer migration pendente ou inconsistência no histórico (`schema_migrations`), o gate retorna código de saída `1`, bloqueando a declaração de prontidão do ambiente.
- **Segurança e Mascaramento:** Credenciais, senhas e URLs completas de conexão nunca são expostas em logs, relatórios ou terminal.
- **Sem Service Role no Frontend:** Nenhuma chave com privilégios administrativos (`service_role`) é exposta às aplicações frontend (`merchant-web`, `storefront`).

---

## 2. Como Executar o Gate

### Auditoria do Supabase Cloud DEV
```bash
node scripts/migration-gate.cjs --target=dev
# ou com saída programática JSON:
node scripts/migration-gate.cjs --target=dev --json
```

### Auditoria de Ambiente Local
```bash
node scripts/migration-gate.cjs --target=local
```

### Atalhos no Monorepo (pnpm)
```bash
# Verificação no Supabase Cloud DEV (exige target explícito):
pnpm db:check-migrations -- --target=dev

# Verificação em PostgreSQL Local (Docker):
pnpm db:check-migrations -- --target=local
```

---

## 3. Estado Atual Documentado no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`)

Conforme o último fechamento homologado documentado ([STATUS_DO_PROJETO.md](../STATUS_DO_PROJETO.md) e [MVP16D1_RELATORIO_FINAL.md](MVP16D1_RELATORIO_FINAL.md) de 03/12/2026; **nenhuma nova consulta remota foi executada durante o desenvolvimento local do MVP-17**):
- **Total de migrations na `main@ba3365fd`:** 55 (sincronizadas no DEV em `55/55`, até `20261202140000_mvp16d1_branding_asset_cas.sql`, backup `MVP16D1-55-20261202-223410`).
- **Branch `feat/mvp17-catalog-conversion` (somente local / pré-gate):** adiciona a Migration `#56` (`20261203120000_mvp17_catalog_combos_showcases.sql`), validada apenas em PostgreSQL 17.11 descartável via Docker — **não promovida nem autorizada no Supabase Cloud DEV**.

### Observação sobre `proposals/` em `supabase/migrations/`
- O diretório `supabase/migrations/proposals/` contém rascunhos não versionados; o `scripts/migration-gate.cjs` filtra apenas arquivos `*.sql` na raiz de `supabase/migrations/` que atendem `/^([0-9]+)_(.*)\.sql$/` (`55` na `main`, `56` na branch do MVP-17).

---

## 4. Procedimento Seguro de Promoção de Migrations

A promoção de migrations para o ambiente DEV ou Produção deve seguir rigorosamente os passos abaixo:

### Passo 1 — Validação Prévia Local
- Todas as migrations devem ser testadas em PostgreSQL descartável (Docker PostGIS local).
- Confirmar que as migrações são idempotentes (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, guards com `DO $$`).
- Validar grants, RLS policies e funções com `SECURITY DEFINER` e `SET search_path = ''`.

### Passo 2 — Backup Pré-Migração
- Gerar snapshot e dump do banco alvo com `scripts/backup-dev-snapshot.cjs`:
  ```bash
  node scripts/backup-dev-snapshot.cjs "C:\Users\<user>\Supabase-Backups\<nome-do-snapshot>"
  ```
- O snapshot registra a contagem de tabelas, constraints, triggers e migrations antes de qualquer modificação.

### Passo 3 — Autorização Explícita
- Nenhuma migration pode ser aplicada remotamente sem autorização expressa do proprietário do projeto, especificando:
  - O projeto Supabase exato (ex: `zuysaglsyixtxszmrlex`).
  - A lista exata dos arquivos SQL a serem promovidos e sua ordem sequencial.

### Passo 4 — Aplicação Sequencial Transacional
- Aplicar exatamente as migrations aprovadas na ordem estrita de timestamps (ex.: `#56`: `20261203120000_mvp17_catalog_combos_showcases.sql`, somente após autorização explícita do responsável humano).
- Garantir o registro correspondente na tabela `supabase_migrations.schema_migrations`.

### Passo 5 — Verificação Imediata Pós-Aplicação
- Executar novamente o gate:
  ```bash
  node scripts/migration-gate.cjs --target=dev
  ```
- O gate deve retornar `[OK] STATUS: HISTÓRICO DE MIGRATIONS SINCRONIZADO (<N>/<N>).` (exit code 0).


## MVP-17.2 publicada e migration anterior do Print Agent pendente (07/12/2026)

A versão `20261206215855` foi aplicada exclusivamente no Self-Hosted DEV, agora com 58 versões. A versão `20261206180000` de impressão continua pendente, com timestamp anterior ao último aplicado. Não renumerar o arquivo nem utilizar `migration repair --status applied` para simular execução. A compatibilidade das duas ordens já foi testada em PostgreSQL 17.11 descartável. [Publicação e mecanismo administrativo utilizado](MVP17_2_PUBLICACAO_DEV.md).

Para aplicação futura, obter autorização específica de impressão, disponibilizar o arquivo aprovado na checkout autorizada, confirmar alvo Self-Hosted e histórico, e utilizar a CLI oficial com conexão direta validada. A credencial deve vir do armazenamento protegido e não aparecer em logs, transcrições ou documentação. Executar primeiro `supabase db push --db-url <conexão-self-hosted-protegida> --include-all --dry-run`; continuar somente se o plano listar exclusivamente `20261206180000_mvp14_print_agent_api_base_url.sql`. Se houver outra versão, interromper e reconciliar o plano. Após autorização e plano exato, executar o mesmo comando sem `--dry-run`, preservar a transação/histórico oficiais e verificar schema e histórico (esperadas 59 versões se a baseline permanecer 58). Não apontar ao Cloud. `--include-all` inclui versões pendentes anteriores ao último timestamp remoto, conforme [CLI oficial](https://supabase.com/docs/reference/cli/supabase-db-push). Não executar esse procedimento no escopo atual.
