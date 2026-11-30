# Segurança, Isolamento Multi-Tenant e Privacidade (LGPD) — PedeHub

> **Data:** 30/11/2026 | **Escopo:** MVP-16A | **Auditoria automatizada:** `scripts/db-security-audit.cjs` + `apps/api/src/mvp16a-route-authorization.test.ts`

---

## 1. Autenticação, Autorização e Isolamento Multi-Tenant

### 1.1 Arquitetura Preservada (Supabase Auth + RBAC + RLS)
- **Sessão SSR/PKCE:** `apps/merchant-web/src/middleware.ts` valida claims assinadas via `supabase.auth.getClaims()` (não confia apenas no cookie bruto) e aplica `Cache-Control: private, no-store`.
- **Cadeia de Guards da API (`apps/api/src/core/guards/*`):**
  - `AuthGuard` -> valida Bearer JWT no Supabase Auth (`validateUserToken`), protegendo rotas contra usuários removidos ou tokens expirados.
  - `TenantGuard` -> valida vínculo `active` em `tenant_memberships` e `tenants.status === 'active'`.
  - `StoreGuard` -> valida pertencimento da loja ao tenant e exige `store_memberships` para papéis não `owner`/`admin`.
  - `PermissionsGuard` / `EntitlementsGuard` -> verificam permissões granulares e módulos contratados.
  - `PlatformAuthGuard` / `PlatformPermissionsGuard` -> isolam `/api/platform/*` com exigência de **MFA AAL2** para operações críticas (`PLATFORM_MFA_REQUIRED=true` padrão).
- **Regressão Automatizada (`mvp16a-route-authorization.test.ts`):** varre todas as **345 rotas** HTTP compiladas da API e falha a CI se qualquer nova rota for adicionada sem guard ou fora da allowlist explícita de webhooks/gateways/convites.

### 1.2 Auditoria de Banco e PostgreSQL (`scripts/db-security-audit.cjs`)
Executada sobre as **51 migrations** em instância PostgreSQL `17.11` descartável (`supabase/postgres:17.11.0.011`), com gate de regressão (`scripts/db-security-baseline.json`):
- `rls_disabled_tables`: **0**
- `anon_table_privileges`: **0**
- `authenticated_without_rls`: **0**
- `security_definer_without_search_path`: **0**
- `views_without_security_invoker`: **0**
- `permissive_true_policies`: **0**
- `tables_without_primary_key`: **0**
- `security_definer_executable_by_anon`: **3** funções de trigger internas (`bind_active_plan_version_on_subscription`, `enforce_finance_opening_balances_immutability`, `enforce_finance_rollout_policy_guards`) — *não invocáveis via PostgREST RPC por retornarem `trigger`*; registradas no baseline revisado.
- `security_definer_executable_by_authenticated`: **7** funções revisadas (3 helpers RLS `private.is_*`, 3 triggers e `public.complete_onboarding`).
- `foreign_keys_without_covering_index`: **228** (severidade baixa; monitorar conforme volume em produção).
- `rls_enabled_without_policies`: **111** tabelas *deny-all* acessíveis apenas via `service_role` no backend.

*Nenhuma migration nova foi necessária no MVP-16A.*

---

## 2. Fundação Técnica LGPD e Privacidade

> **Distinção obrigatória:** Os controles abaixo compõem a **fundação técnica** de privacidade e segurança. A **conformidade jurídica integral com a LGPD** depende de revisão jurídica profissional, definição formal de Controlador/Operador em contrato (DPA), Política de Privacidade/Termos publicados e nomeação de Encarregado (DPO).

### 2.1 Inventário de Categorias de Dados
| Titular / Domínio | Categorias de Dados | Classificação | Finalidade Principal |
| --- | --- | --- | --- |
| **Clientes finais** | Nome, telefone/WhatsApp, e-mail, endereço de entrega, histórico de pedidos | Dado pessoal | Execução de pedido, entrega e acompanhamento (`/order/:token`) |
| **Lojistas / Funcionários** | Nome, e-mail, CPF/CNPJ (cadastro fiscal/pagamento), cargo, permissões | Dado pessoal / Cadastral | Acesso RBAC ao painel, convites, faturamento e suporte |
| **Entregadores** | Nome, telefone, vínculo operacional com entregas | Dado pessoal | Atribuição e rastreio operacional de entregas |
| **Administradores (`platform_users`)** | E-mail, fatores MFA, logs de sessão assistida e justificativas | Dado pessoal / Auditoria | Governança SaaS e suporte com consentimento (`MVP-15B`) |
| **Pagamentos / Financeiro** | IDs externos Mercado Pago/99Food, valores em centavos, tarifas, status | Dado financeiro / Fiscal | Conciliação, estorno, repasse e obrigação legal/contábil |
| **Logs / Telemetria** | `requestId`, `correlationId`, método, rota normalizada, status HTTP, duração | Técnico (sem PII) | Diagnóstico e disponibilidade (PII redigida por `redaction.ts`) |

### 2.2 Controles Técnicos Implementados e Políticas Operacionais
- **Minimização e Redação em Logs:** `apps/api/src/core/observability/redaction.ts` mascara tokens, senhas, cookies, e-mails, CPF/CNPJ, cartões e endereços antes de gravar logs; `CspReportController` remove paths/queries para nunca vazar tokens de rastreio.
- **Controle de Acesso e Sessão:** RLS em 148 tabelas, isolamento estrito por `tenant_id` e `store_id`, sessões assistidas com consentimento explícito e expiração (`MVP-15B.3`), headers `Cache-Control: no-store` em rotas autenticadas e rastreio.
- **Retenção, Descarte e Anonimização (Diretriz sem exclusão automática nesta fase):**
  - Registros financeiros, fiscais e de pedidos pagos **não devem ser excluídos fisicamente** devido a obrigações legais/fiscais e integridade do ledger/conciliação; solicitações de exclusão de titular devem ser atendidas por **anonimização de atributos pessoais identificáveis** (nome, telefone, e-mail, endereço) preservando IDs e valores contábeis.
  - *Nenhuma rotina automática de exclusão ou anonimização em massa foi ativada sobre dados reais nesta entrega.*
- **Atendimento aos Titulares e Incidentes:** canal dedicado para solicitações (confirmação, acesso, correção, anonimização/eliminação quando aplicável, portabilidade/exportação) com verificação de identidade e prazo legal (15 dias), além do runbook de incidente de segurança em [RUNBOOK_INCIDENTES.md](RUNBOOK_INCIDENTES.md).
