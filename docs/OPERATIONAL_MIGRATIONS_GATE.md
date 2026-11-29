# Gate Permanente de Migrations e Procedimento Operacional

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

## 3. Estado Atual das Migrations no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`)

Auditoria confirmada em 28/11/2026 após aplicação exclusiva e autorizada da #49:
- **Total de migrations no repositório:** 49
- **Total de migrations aplicadas no DEV:** 49 (histórico de migrations sincronizado)
- **Total de migrations pendentes no DEV:** 0
- **Drift / Migrations não rastreadas:** 0
- **Status do Gate:** histórico sincronizado **49/49**, exit code `0`. [Backup restaurado, teste na cópia e pós-validação](H6_MIGRATION49_DEV_20261128.md). Deploy e ativação financeira não executados.

### Histórico das últimas migrations promovidas ao DEV:
1. `20261112010000_team_invitations_and_management.sql` (P3A — Gestão de Equipe, Convites e Proteção de Último Proprietário)
2. `20261112020000_driver_assignments_and_delivery_ops.sql` (P3B — Gestão de Entregadores e Atribuições Operacionais)
3. `20261112120000_geographic_checkout_foundation.sql` (03C.5A — Fundação do Checkout Geográfico e Cotações PostGIS)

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
- Aplicar as migrations na ordem estrita de timestamps:
  1. `20261112010000_team_invitations_and_management.sql`
  2. `20261112020000_driver_assignments_and_delivery_ops.sql`
  3. `20261112120000_geographic_checkout_foundation.sql`
- Inserir os registros correspondentes na tabela `supabase_migrations.schema_migrations`.

### Passo 5 — Verificação Imediata Pós-Aplicação
- Executar novamente o gate:
  ```bash
  node scripts/migration-gate.cjs --target=dev
  ```
- O gate deve retornar `[OK] STATUS: HISTÓRICO DE MIGRATIONS SINCRONIZADO (22/22).` (exit code 0).

