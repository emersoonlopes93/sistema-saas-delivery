# Estratégia de Backup e Recuperação de Desastres — PedeHub

> **Data:** 30/11/2026 | **Escopo:** MVP-16A | **Scripts:** `scripts/backup-dev-snapshot.cjs`, `scripts/restore-dev-backup-isolated.cjs`, `scripts/verify-dev-backup-isolated.cjs`, `scripts/backup-manifest.cjs`, `scripts/restore-drill-isolated.cjs`

---

## 1. Escopo Completo de Backup

Um backup PostgreSQL (`pg_dump`) **não** inclui os arquivos físicos do Supabase Storage nem variáveis de ambiente. A estratégia cobre 3 camadas:

1. **Banco de Dados (`pg_dump -Fc` + `pg_dumpall --roles-only --no-role-passwords`):**
   - Schemas `public`, `private`, `auth` (`auth.users`, identidades, sessões), `supabase_migrations.schema_migrations`, funções, triggers, policies RLS, grants, constraints, índices e evidências financeiras.
2. **Supabase Storage (Buckets `catalog-images`, documentos e arquivos privados):**
   - Requer sincronização periódica separada via S3-compatible / Storage API para destino externo criptografado (não incluído no dump SQL).
3. **Infraestrutura e Segredos (separados do Git):**
   - Configurações de serviços no Dokploy (imagens, portas, volumes), projetos Vercel, registros DNS/TLS e inventário de segredos em cofre externo (1Password/Bitwarden/Vault) — **nunca versionados no repositório**.

---

## 2. Política Operacional (Retenção, Integridade e Criptografia)

- **Frequência:** diário automatizado (fora do horário de pico, ex.: 03:00 BRT) + snapshot obrigatório antes de qualquer migration remota (`scripts/migration-gate.cjs`). Em produção, habilitar **PITR** no Supabase Cloud Pro.
- **Retenção padrão (`scripts/backup-manifest.cjs retention`):** **7 diários**, **4 semanais**, **6 mensais** (sempre preservando o mais recente; modo dry-run por padrão, exige `--apply` explícito).
- **Integridade (`scripts/backup-manifest.cjs create|verify`):** gera `MANIFEST.sha256.json` com tamanho em bytes e hash SHA-256 de cada arquivo e falha em truncamento, adulteração, arquivo ausente ou inesperado.
- **Criptografia e Destino Externo:** backups reais destinados a armazenamento externo (ex.: S3/R2 privado com SSE-AES256/KMS e acesso restrito por IAM, sem acesso público). *Nenhum agendamento remoto ou envio externo foi ativado nesta missão sem autorização.*

---

## 3. RPO / RTO — Metas vs Resultados Medidos

| Métrica | Meta Proposta (Produção) | Medido em Drill Isolado (30/11/2026) |
| --- | --- | --- |
| **RPO** (Perda tolerável) | `<= 24h` (dump diário) / `<= 15min` (com PITR Cloud Pro) | N/A (drill sintético) |
| **RTO** (Tempo de recuperação) | `<= 60 min` (banco + reconfiguração de API) | **`20,42 s` total** (`1,44 s` dump + `2,20 s` restore em schema limpo com 51 migrations e dados sintéticos) |

---

## 4. Evidência do Restore Drill Isolado (`scripts/restore-drill-isolated.cjs`)

Executado em **30/11/2026** exclusivamente entre dois containers Docker `supabase/postgres:17.11.0.011` descartáveis e sem rede (`--network none`), sem tocar no Supabase Cloud DEV:

- **Migrations aplicadas:** `51`
- **Tamanho do dump (`-Fc`):** `1.797.186` bytes (`1,44 s`)
- **Manifesto SHA-256 verificado:** `true`
- **Restauração (`pg_restore --no-owner --exit-on-error`):** `2,20 s`
- **Fingerprint comparado (origem vs restaurado — `0` divergências):**
  - `tables: 153`, `rls_enabled: 148`, `policies: 46` (`md5` idêntico), `functions: 403` (`md5` idêntico), `triggers: 83`, `constraints: 1373`, `foreign_keys: 377`, `indexes: 496`, `table_grants_md5` e `routine_grants_md5` idênticos, `tenants_rows: 2`, `auth_users: 1`.
- **Checks comportamentais pós-restore:** `anon_blocked_on_tenants: true`, `rls_on_tenants: true`, `fk_enforced: true`, `fk_rejects_orphans: true`.
- **Resultado:** `PASS`.

### Limites do Drill Isolado (O que foi e o que NÃO foi comprovado)
- **Comprovado:** integridade de `pg_dump -Fc` + `MANIFEST.sha256.json` + `pg_restore` das **51 migrations**, RLS, policies, funções, triggers, constraints, grants e registros sintéticos de `public.tenants`, `public.stores` e `auth.users` em PostgreSQL 17.11 descartável.
- **NÃO exercitado pelo drill sintético:** volume real de dados do Cloud DEV, tokens/identidades ativas do Supabase Auth (GoTrue), sincronização/restauração física de objetos do **Supabase Storage**, agendamento automático externo e **PITR** (disponível apenas após contratação do Supabase Cloud Pro).
