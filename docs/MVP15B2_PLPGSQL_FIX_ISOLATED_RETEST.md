# MVP-15B.2 — Correção de ambiguidade PL/pgSQL e reteste isolado

## Motivo e situação

O backup pré-migration de 23/11/2026 do Supabase Cloud DEV `zuysaglsyixtxszmrlex` foi criado com sucesso, restaurado numa instância PostgreSQL 17.11 isolada e comparado com a origem (`mismatches: []`, `unvalidated_fks: 0`). A migration `20261123120000_mvp15b2_platform_assisted_sessions.sql` **ainda não foi aplicada ao DEV** (39 migrations aplicadas).

O teste da migration **na cópia restaurada** encontrou falha funcional em `exchange_platform_assisted_handoff_atomic`:

```
ERROR: column reference "tenant_id" is ambiguous
DETAIL: It could refer to either a PL/pgSQL variable or a table column.
```

As funções `exchange_platform_assisted_handoff_atomic` e `validate_platform_assisted_session_atomic` usam `RETURNS TABLE`, cujos nomes de colunas de saída (`tenant_id`, `store_id`, etc.) são variáveis no escopo PL/pgSQL. Na versão original, ambas consultavam `public.stores` com `WHERE tenant_id = ...` sem qualificar a coluna, gerando ambiguidade ao executar a consulta.

## Alteração nesta PR

Modificar **o arquivo original da migration pendente**, sem criar segunda migration e sem mudar a semântica das autorizações:

- Qualificar `public.stores` como `st`, `st.tenant_id`, `st.id`, `st.status` nas duas funções `RETURNS TABLE`.
- Qualificar `public.platform_users` como `pu` e `public.tenants` como `t` nesses caminhos, evitando referências de colunas sem alias.
- Acrescentar teste de contrato estático `apps/api/src/mvp15b2-assisted-session-sql-regression.test.ts` no conjunto offline. **Não considerar teste estático ou CI verde como substituto da execução real da RPC.**

Não há alteração em grants, RLS, identidade, auditoria, privilégios, tabelas financeiras ou nas outras migrations.

## Reteste obrigatório pelo Codex no computador local

1. Fazer `git fetch origin`, verificar branch de correção e estado do working tree; **não aplicar reset ou clean**.
2. Executar `pnpm.cmd -r run build`, `pnpm.cmd test` e `node scripts/check-env-docs.cjs`; confirmar presença do teste de regressão.
3. Confirmar localmente o backup existente de 23/11/2026 no diretório privado `%USERPROFILE%\\Supabase-Backups\\` e seus hashes/manifesto. **Não criar ou sobrescrever backup sem necessidade**. Este backup representa o estado do DEV com 39 migrations, antes da migration 15B.2.
4. Criar **novo** container PostgreSQL 17.11 descartável, sem rede e sem portas, restaurar `roles.sql` e `database.dump` privados, e verificar contagens, constraints, triggers, RLS, policies, migrations e FKs com `scripts/verify-dev-backup-isolated.cjs`.
5. Aplicar a versão corrigida da migration **exclusivamente à cópia restaurada**. Confirmar o DDL e as 5 funções RPC; não conectar a execução de escrita ao Supabase Cloud DEV.
6. Executar os testes reais SQL/PostgREST com fixtures sintéticas **na cópia isolada**:
   - `start_platform_assisted_session_atomic` para tenant/loja pertencentes ao operador válido;
   - `exchange_platform_assisted_handoff_atomic` com `store_id IS NOT NULL` e também `store_id IS NULL`;
   - `validate_platform_assisted_session_atomic` para os dois casos, confirmando tenant, loja, operador, escopo `read_only` e expiração;
   - replay do handoff, token incorreto, expiração, revogação pelo owner e `exit` pelo token;
   - troca concorrente do mesmo handoff (exatamente uma ativação permitida);
   - mudança de `platform_users.status` e `session_revoked_after` bloqueando uso posterior;
   - `tenant_id` e `store_id` de empresas distintas bloqueados;
   - falha de inserção na auditoria causando **rollback da mudança de sessão** (atômico);
   - ausência de `EXECUTE` das 5 RPCs e de privilégios sobre a tabela para `anon`/`authenticated`.
7. Capturar `SQLSTATE`, função, cenário, status e códigos de saída sem tokens/segredos/dados de clientes. Executar conferência final somente-leitura no DEV: 39 migrations, tabela/RPC ainda ausentes.
8. Se houver falha, interromper promoção e corrigir via nova revisão desta PR. Não marcar como APTO por CI verde ou DDL sem erro.

## Condições para promoção

- CI do commit final aprovada e PR integrada;
- Todos os testes reais na restauração isolada aprovados;
- Backup privado recuperável e validado, preservado fora do Git;
- Confirmação do alvo exato `zuysaglsyixtxszmrlex` e **autorização específica para a aplicação remota**;
- Sem inclusão automática de `platform_owner` em `tenant_memberships`, sem credenciais reais em logs, sem deploy antecipado no Dokploy.

**Nesta PR: NÃO aplicar migration no Supabase DEV, NÃO realizar merge/deploy automático.**
