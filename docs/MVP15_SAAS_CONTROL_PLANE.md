# MVP-15 — Super Admin SaaS, Planos Híbridos, Billing, RBAC e Suporte

> **Branch:** `feat/mvp15-saas-control-plane` (PR #33, base `main@00d57bb494943fe0b07b5934b0b221891677d063`)
> **Estado atual:** Implementado localmente, validado em builds, testes unitários/RBAC/MFA/billing em volume (>2.500 pedidos)/isolamento, PostgreSQL 17.11 descartável e E2E Playwright desktop/mobile. **Não mergeado na `main`, migration `20261122180000_mvp15_saas_control_plane.sql` (#38 isolada nesta branch; #39 após convivência com MVP-10.5 `20261122120000`, totalizando 39 migrations sem renomear arquivos já publicados) não promovida para o DEV/produção, e cobrança externa / split Pix permanecem desativados por padrão.**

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
- **Revogação imediata:** alterações de papel, status ou política `mfa_enforced` do funcionário em `PlatformStaffService.updateStaff` registram `session_revoked_after` (mesmo quando `revokeSessions: false` for passado na alteração de papel/status/MFA); tokens sem `iat` confiável ou com `iat < session_revoked_after` são rejeitados com `401`.
- **MFA obrigatório (`aal2`):** operações privilegiadas (`PLANS_MANAGE`, `SUBSCRIPTIONS_MANAGE`, `BILLING_MANAGE`, `COMMISSIONS_MANAGE`, `PLATFORM_USERS_MANAGE`, `SUPPORT_ACCESS_APPROVE`, `FEATURE_FLAGS_MANAGE`, `TENANTS_MANAGE`, `PAYMENT_PROVIDERS_MANAGE`) exigem sessão `aal2` verificada **sempre**, independentemente de `PLATFORM_MFA_REQUIRED=false` (ou de `mfa_enforced=false` no perfil individual). A variável `PLATFORM_MFA_REQUIRED=false` restringe-se estritamente a ambiente local (`NODE_ENV` em `development`/`test` e `APP_ENV` fora de `production`/`staging`) e afeta exclusivamente ações **não privilegiadas** marcadas por preferência individual (`mfa_enforced = true`), mantendo `GET /platform/me` acessível em AAL1 para cadastro/verificação do TOTP. Falhas ou inconsistências ao consultar `getAuthenticatorAssuranceLevel()` resultam em `aal = 'unknown'` e bloqueio (`403 MFA_REQUIRED`).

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

- **Competência mensal (`YYYY-MM`) e evento contratual (`competenceEvent`):** delimitada no fuso comercial configurável (padrão `America/Sao_Paulo`), convertendo o início e fim do mês para `[startUtc, endExclusiveUtc)` exatos. A versão da regra (`eligible_revenue_rule.competenceEvent`) define explicitamente o evento considerado:
  - `'order_created'` (padrão): atribui pedidos à competência pelo `orders.created_at` no fuso configurado.
  - `'payment_confirmed'`: atribui pedidos pagos à competência **exclusivamente** pelo timestamp autoritativo de confirmação financeira (`payment_events.action = 'confirm'` ou `payment_charges.confirmed_at`), sem jamais tratar `orders.created_at` como confirmação financeira autoritativa. Pedidos pagos/estornados legados sem timestamp de confirmação seguem a política versionada `unconfirmedPaymentTimestampPolicy`: por padrão (`'exclude_for_reconciliation'`), são **excluídos** da competência e registrados explicitamente em `exclusions_summary.missing_payment_confirmation_timestamp` e `statement_memo.completeness.reconciliation` para conciliação manual; somente se uma versão da regra configurar explicitamente `'include_by_order_created_at_legacy'` passam a ser contabilizados com trilha auditável de uso de fallback legado.
- **Leitura exaustiva e controle de completude:** `PlatformBillingService` e `SupportService` utilizam paginação determinística completa (`ORDER BY created_at, id` + `.range(...)`) com `count: 'exact'` obrigatório em todas as páginas — respostas sem `count`, contagens inconsistentes entre páginas ou truncamentos abaixo do tamanho de página abortam imediatamente a apuração (`500`).
- **Reembolsos reais sem dupla contagem:** `refundedCents` é obtido exclusivamente dos registros financeiros persistidos (`payment_charges.refunded_cents`, `payment_events` com `action = 'refund'`, e fallback somente quando `payment_records.status = 'refunded'` / `orders.payment_status = 'refunded'`), com `Math.max(chargeRefund, eventRefund)` por pedido para impedir dupla contagem quando `refund_online_pix_charge` espelha o evento, suportando reembolsos parciais e posteriores à venda sem inventar estornos para pedidos cancelados que nunca foram pagos.
- **Deduplicação e revisões:** pedidos com mesmo `orderId` são deduplicados antes da totalização (`deduplicatedCount`), e recálculos após estornos posteriores em faturas não pagas geram nova revisão `R+1` preservando histórico. Faturas já pagas permanecem imutáveis e eventuais créditos são lançados como `adjustmentCents` auditados na competência subsequente.
- **Baixa manual (`mark_paid`) segura:** exige `manualEvidenceRef` explícito no payload e grava `paymentConfirmationSource` como `manual_platform_review` com `bankSettlementVerified: false` em `calculation_memo` e `notes` — jamais simulando liquidação bancária automática.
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

- **Painel do Tenant (`apps/merchant-web/src/app/support`):** acessível inclusive quando a assinatura estiver restrita (`past_due`, `grace`, `suspended`), permitindo abrir chamados, enviar mensagens, anexar arquivos privados (`PNG/JPG/WEBP/PDF/TXT` até 5 MB validados por magic bytes no bucket privado `support-attachments` com URL assinada de 300s) e reabrir chamados. `tenantId` e `storeId` vêm exclusivamente do contexto autenticado, com validação explícita de `store_memberships` quando `x-store-id` é enviado por usuários sem escopo global (`owner`/`admin`) e isolamento absoluto de notas internas e seus anexos.
- **Super Admin (`apps/platform-admin/src/app/support`):** fila com prioridade e SLA, atribuição, respostas públicas separadas de `internal_note`, e fluxo de **Acesso Temporário (`support_access_grants`)** somente-leitura (`read_only`), com justificativa mínima, expiração de até 240 minutos, escopo restrito por loja (`store_id` filtrando tanto `stores` quanto `orders`), bloqueio de autoaprovação no banco (`CHECK` + `approve_support_access_grant_atomic`) e auditoria de cada uso.

---

## 7. Homologação, Convivência com MVP-10.5 e Rollback

### Numeração das Migrations (Convivência MVP-10.5 × MVP-15)
- `20261122120000_mvp10_5_99food_financial_api.sql` — MVP-10.5 (PR #32, **#38** após integração na `main`).
- `20261122180000_mvp15_saas_control_plane.sql` — MVP-15 (PR #33, **#39** após integração conjunta com MVP-10.5; total **39 migrations**). Não há colisão de timestamps nem necessidade de renomear arquivos já publicados.

### Procedimento de Homologação Controlada
1. Revisar e aprovar o PR #33 após integração coordenada com a `main` e o PR #32 (verificando ausência de colisão de timestamps em `supabase/migrations/`).
2. Realizar backup lógico do Supabase DEV e validar restauração em PostgreSQL descartável antes de aplicar a migration `20261122180000_mvp15_saas_control_plane.sql` (#39 na sequência combinada).
3. Cadastrar manualmente via SQL/script protegido o primeiro usuário `platform_owner` em `public.platform_users` e configurar TOTP MFA (`aal2`) no login do `apps/platform-admin`.
4. Homologar em DEV: onboarding de tenant, criação de planos híbridos, apuração de competência, abertura/atendimento de chamado e fluxo dual de `support_access_grants`.

### Estratégia de Rollback
- **Aplicação:** reverter o deployment do `apps/platform-admin` e da `apps/api` / `apps/merchant-web` para o commit anterior na `main`. As novas rotas `/api/platform/*`, `/api/support/*` e `/api/billing/*` deixam de ser expostas sem impactar pedidos, PDV, caixa ou financeiro dos restaurantes.
- **Banco de dados:** a migration `20261122180000_mvp15_saas_control_plane.sql` é aditiva; `complete_onboarding` e fluxos do Business Plane continuam operando. Caso necessário reverter o schema em DEV antes do uso comercial, restaurar o snapshot pré-migration (nunca executar `DROP` destrutivo em produção com dados).

### Flags e Integrações Externas Pendentes
- `external_billing_enabled` (`false`): cobrança recorrente automática via gateway/Pix SaaS.
- `auto_charge_enabled` (`false`): débito automático de faturas SaaS.
- `pix_split_enabled` (`false`): split nativo/`application_fee` no Mercado Pago (dependente da homologação descrita em `docs/MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md`).
- Envio real de e-mail para convites do Control Plane (dependente de configuração SMTP).
