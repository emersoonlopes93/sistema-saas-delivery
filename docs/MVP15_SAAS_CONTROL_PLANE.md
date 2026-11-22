# MVP-15 — Super Admin SaaS, Planos Híbridos, Billing, RBAC e Suporte

> **Branch:** `feat/mvp15-saas-control-plane` (base `main@00d57bb494943fe0b07b5934b0b221891677d063`)
> **Estado atual:** Implementado localmente, validado em builds, testes unitários/RBAC/isolamento, PostgreSQL 17.11 descartável (38 migrations) e E2E Playwright desktop/mobile. **Não mergeado na `main`, migration #38 não promovida para o DEV/produção, e cobrança externa / split Pix permanecem desativados por padrão.**

---

## 1. Arquitetura e Separação Control Plane × Business Plane

O MVP-15 consolida o **Control Plane comercial e administrativo do PedeHub**, estritamente separado do **Business Plane** dos estabelecimentos:

- **Control Plane (`apps/platform-admin`, `/api/platform/*`, tabelas `platform_*`, `plan_versions`, `saas_*`, `support_*`):** administra tenants, lojas, planos versionados, assinaturas, faturamento elegível (como insumo), faturas SaaS, receita própria da plataforma (`subscription_fee`, `addon_fee`, `pix_commission`), equipe interna da plataforma, suporte e auditoria.
- **Business Plane (`apps/merchant-web`, `apps/storefront`, `orders`, `cash_*`, `finance_*`):** operação comercial e financeira dos restaurantes. O faturamento dos pedidos do restaurante é exclusivamente um **insumo** para apuração de faixa/uso no billing SaaS e **nunca** compõe a receita da plataforma.

---

## 2. RBAC Administrativo Próprio e MFA

Autenticação em `PlatformAuthGuard` e autorização em `PlatformPermissionsGuard`:

- **Identidade explícita (`platform_users`):** acesso ao Control Plane exige registro ativo em `public.platform_users`. O papel legado de tenant `super_admin` (`roles` / `tenant_memberships`) **jamais** concede acesso ao Control Plane, e usuários da plataforma sem `tenant_memberships` **jamais** passam no `TenantGuard`.
- **Negação por padrão:** toda rota de `PlatformAdminController` exige `@RequirePlatformPermissions(...)` com prefixo `platform:`.
- **Revogação imediata:** alterações de papel/status registram `session_revoked_after`; tokens com `iat < session_revoked_after` são rejeitados com `401`.
- **MFA obrigatório (`aal2`):** operações privilegiadas (`PLANS_MANAGE`, `SUBSCRIPTIONS_MANAGE`, `BILLING_MANAGE`, `COMMISSIONS_MANAGE`, `PLATFORM_USERS_MANAGE`, `SUPPORT_ACCESS_APPROVE`, `FEATURE_FLAGS_MANAGE`, `TENANTS_MANAGE`, `PAYMENT_PROVIDERS_MANAGE`) exigem sessão `aal2` verificada no Supabase Auth (`PLATFORM_MFA_REQUIRED=true` por padrão).

### Matriz de Permissões (`platform:*`)

| Papel | Escopo Principal | Financeiro / Comissões | Planos / Assinaturas | Usuários da Plataforma | Aprovação Acesso Temporário |
| --- | --- | --- | --- | --- | --- |
| `platform_owner` | Controle integral | Sim (`view` + `manage`) | Sim (`view` + `manage`) | Sim (`platform:users:manage`) | Sim (`platform:support_access:approve`) |
| `saas_admin` | Gestão comercial e operacional | `BILLING_VIEW` apenas | Sim (`view` + `manage`) | Não | Não |
| `finance` | Billing, faturas e tarifas Pix | Sim (`BILLING_MANAGE`, `COMMISSIONS_MANAGE`, `REVENUE_VIEW`) | Somente leitura | Não | Não |
| `support` | Atendimento e chamados | **Não** (dados financeiros ocultos) | Não | Não | Apenas solicita (`SUPPORT_ACCESS_REQUEST`) |
| `operations` | Monitoramento operacional e flags | Não | Não | Não | Não |
| `auditor` | Auditoria somente leitura | Somente leitura (`*:view`) | Somente leitura | Não | Não |

---

## 3. Planos Híbridos, Versionamento e Entitlements

- Modelos suportados em `planVersionSchema` e `public.plan_versions`:
  1. `free` — gratuito (`baseFeeCents = 0`, sem faixas).
  2. `fixed` — mensalidade fixa em faixa única `[0, sem teto)`.
  3. `revenue_tier_hybrid` — preço por faixas contíguas `[fromCents, upToCents)` sobre o faturamento elegível.
  4. `hybrid_composed` — mensalidade base + faixa de faturamento + regras de excedente por uso (`orders`, `stores`, `users`, `pix_charges`) + add-ons.
- **Não retroatividade:** publicar uma nova versão de plano cria uma linha imutável em `plan_versions` e preserva o `plan_version_id` já contratado nas assinaturas vigentes.
- **Onboarding preservado:** o trigger `bind_active_plan_version_on_subscription` vincula automaticamente novas assinaturas criadas por `complete_onboarding` à versão ativa do plano escolhido.
- **Entitlements & Limites:** `EntitlementsService` e `EntitlementsGuard` consideram o ciclo completo (`active`, `trialing`, `grace`, `past_due`, `suspended`, `canceled`), add-ons ativos (`subscription_addons`) e limites quantitativos (`stores`, `users`) aplicados em `StoresService.create` e `TeamService.createInvitation`.

---

## 4. Fórmula de Faturamento Elegível e Competência

Implementada em `computeDetailedEligibleRevenue` e `getCompetenceBoundsUtc` (`@saas/contracts`):

- **Competência mensal (`YYYY-MM`):** delimitada no fuso comercial configurável (padrão `America/Sao_Paulo`), convertendo o início e fim do mês para `[startUtc, endExclusiveUtc)` exatos.
- **Deduplicação:** pedidos com mesmo `orderId` são deduplicados antes da totalização (`deduplicatedCount`), evitando dupla contagem.
- **Regras configuráveis e versionadas (`eligible_revenue_rule`):**
  - Origens incluídas (`storefront`, `pos`, `99food`, `ifood`, `marketplace`).
  - Estados considerados (`delivered`, etc.).
  - Política de cancelamentos e reembolsos (`subtract_refunds`, `exclude_canceled`, `gross_only`).
  - Componentes (`includeDeliveryFee`, `subtractDiscounts`, `includeServiceFee`, `deductPaymentFees`, `calculationMode: 'gross' | 'net_eligible'`).
  - **Nota sobre marketplaces:** valores de pedidos de marketplace não presumem repasse bancário confirmado.
- **Persistência imutável e idempotente:** `generate_saas_invoice_atomic` utiliza `pg_advisory_xact_lock` por `(tenant_id, competence)`, garantindo replay idempotente em chamadas concorrentes e revisões versionadas (`revision = N + 1`, marcando a anterior como `superseded`) em recálculos, sem sobrescrever faturas históricas ou pagas.

---

## 5. Ciclo de Assinatura, Cobranças e Taxas Pix

- Ciclo gerenciado em `PlatformSubscriptionsService` com trilha em `subscription_events` e `platform_audit_logs`: `trialing`, `active`, `grace`, `past_due`, `suspended`, `canceled`, upgrades imediatos, downgrades agendados para fim de ciclo (`resolvePlanChange`) e add-ons.
- **Taxas Pix configuráveis:** reaproveita `platform_commission_rules` e `platform_commission_rule_versions` (regra inicial `pix_default_fixed` v1 = R$ 0,20 / 20 centavos), suportando escopos `global`, `plan` e `tenant` (incluindo isenções) e tipos `fixed`, `percentage`, `hybrid` e `tiered`, além do registro multi-gateway com `mercado_pago` como provedor prioritário.
- **Flags financeiras desligadas por padrão:** `external_billing_enabled = false`, `auto_charge_enabled = false`, `pix_split_enabled = false`. Nenhuma cobrança externa, débito automático ou split real é executado nesta etapa.

---

## 6. Ajuda e Suporte e Acesso Temporário Seguro

- **Painel do Tenant (`apps/merchant-web/src/app/support`):** acessível inclusive quando a assinatura estiver restrita (`past_due`, `grace`, `suspended`), permitindo abrir chamados, enviar mensagens, anexar arquivos privados (`PNG/JPG/WEBP/PDF/TXT` até 5 MB validados por magic bytes no bucket privado `support-attachments` com URL assinada de 300s) e reabrir chamados. `tenantId` e `storeId` vêm exclusivamente do contexto autenticado.
- **Super Admin (`apps/platform-admin/src/app/support`):** fila com prioridade e SLA, atribuição, respostas públicas separadas de `internal_note`, e fluxo de **Acesso Temporário (`support_access_grants`)** somente-leitura (`read_only`), com justificativa mínima, expiração de até 240 minutos, bloqueio de autoaprovação no banco (`CHECK` + `approve_support_access_grant_atomic`) e auditoria de cada uso.

---

## 7. Homologação, Rollback e Pendências

### Procedimento de Homologação Controlada
1. Revisar e aprovar o PR contra `main` após rebase e verificação de ausência de colisão de timestamps em `supabase/migrations/`.
2. Realizar backup lógico do Supabase DEV e validar restauração em PostgreSQL descartável antes de aplicar a migration #38 (`20261122180000_mvp15_saas_control_plane.sql`).
3. Cadastrar manualmente via SQL/script protegido o primeiro usuário `platform_owner` em `public.platform_users` e configurar TOTP MFA (`aal2`) no login do `apps/platform-admin`.
4. Homologar em DEV: onboarding de tenant, criação de planos híbridos, apuração de competência, abertura/atendimento de chamado e fluxo dual de `support_access_grants`.

### Estratégia de Rollback
- **Aplicação:** reverter o deployment do `apps/platform-admin` e da `apps/api` / `apps/merchant-web` para o commit anterior na `main`. As novas rotas `/api/platform/*`, `/api/support/*` e `/api/billing/*` deixam de ser expostas sem impactar pedidos, PDV, caixa ou financeiro dos restaurantes.
- **Banco de dados:** a migration #38 é aditiva; `complete_onboarding` e fluxos do Business Plane continuam operando. Caso necessário reverter o schema em DEV antes do uso comercial, restaurar o snapshot pré-migration (nunca executar `DROP` destrutivo em produção com dados).

### Flags e Integrações Externas Pendentes
- `external_billing_enabled` (`false`): cobrança recorrente automática via gateway/Pix SaaS.
- `auto_charge_enabled` (`false`): débito automático de faturas SaaS.
- `pix_split_enabled` (`false`): split nativo/`application_fee` no Mercado Pago (dependente da homologação descrita em `docs/MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md`).
- Envio real de e-mail para convites do Control Plane (dependente de configuração SMTP).
