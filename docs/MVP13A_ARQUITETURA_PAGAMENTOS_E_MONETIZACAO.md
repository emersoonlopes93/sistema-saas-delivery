# MVP-13A — Fundação financeira, Split Pix e preparação do SaaS Admin

Branch local: `feat/mvp13a-payments-monetization-foundation` (base `main@0b94be2c2f8b4e4ff7efaae0d6ec29a0a24a7e30`).
Escopo: **arquitetura, contratos puros e testes**. Nenhum endpoint, tela, migration, gateway, cobrança ou split real foi criado/ativado.

## 1. Inventário auditado (o que já existe e deve ser reutilizado)

| Área | Estado real na `main` | Implicação para o MVP-13A |
| --- | --- | --- |
| `payment_records` (`20261106034405`) | `UNIQUE(tenant_id, order_id)`; `method IN (cash, card, pix)`; `status IN (pending, paid, canceled, refunded)`; `amount_cents`. **Sem** campos de provedor/cobrança/tarifa/comissão. | Um pagamento por pedido. Cobrança de gateway exige tabela própria referenciando `payment_records`; não sobrecarregar esta tabela. |
| `payment_events` (`20261112230000`) | Trilha operacional de caixa: `action IN (confirm, cancel, refund)`, `idempotency_key uuid`, `cash_session_id`, `performed_by_user_id`. | É auditoria de operador de loja. Eventos de gateway (webhooks) são outro domínio: não misturar. |
| RPCs `confirm_order_payment` / `refund_order_payment` | Fluxo manual transacional e idempotente (MVP-05), consumido por `PaymentsService`. | Preservado. Pix manual continua sem comissão. |
| Marketplace (MVP-10) | `external_payment_type`, `collection_responsibility`, `external_payment_status`; conciliação em `marketplace_settlement_*`. | Marketplace fica **fora** da comissão Pix sem contrato (`marketplaceContractEnabled`). Reusar o padrão de precedência/idempotência por componente. |
| Financeiro (MVP-08) | `finance_*` (contas a pagar/receber, conciliações, auditoria) por tenant/loja. | Faturamento do restaurante. **Não** recebe receitas do PedeHub. |
| `plans` | `price NUMERIC(10,2)` (reais, decimal), `billing_cycle monthly/yearly`, sem versionamento. | Conflita com a regra "centavos inteiros" e com faixas/versões. Evolução proposta em §5. |
| `subscriptions` | `status IN (trialing, active, past_due, canceled)`, período de 30 dias, sem competência/memória de cálculo. | Sem `grace`/`suspended`; sem histórico de mudanças de plano. |
| `modules` / `plan_entitlements` | Habilitação binária por módulo (14 chaves em `moduleKeyEnum`); **sem limites quantitativos**. | Limites configuráveis exigem nova estrutura (`plan_limits`). |
| `EntitlementsService` | Considera **apenas** `status = 'active'` (`maybeSingle`); sem assinatura ativa devolve `starter` + `core_saas`. | **Achado:** `trialing`/`past_due` caem no fallback `starter`. Precisa decisão antes de trial/carência (MVP-13D). |
| RBAC de tenant (`@saas/permissions`) | `super_admin` possui **todas** as permissões de tenant via `ROLE_PERMISSIONS`; `TenantGuard` resolve o papel por `tenant_memberships`; RLS (`00002`) cita `super_admin` em políticas por tenant; `team` impede atribuí-lo. | `super_admin` é papel **legado de tenant**, não Control Plane. Ver ADR-13A-006. |
| Contratos | `payments.ts` (`PaymentMethod` cash/card/pix), `entitlements.ts`, `memberships.ts`. | Novos contratos em arquivos próprios, sem renomear exports existentes. |
| Migrations | 34 locais = 34 aplicadas no DEV (iFood #34 fora). | **Nenhuma migration criada/alterada** nesta etapa. |

## 2. Arquivos criados/alterados localmente

- `packages/contracts/src/pix-split.ts` (+ `pix-split.test.ts`): ativação, capacidades, estratégia de split, elegibilidade, cálculo, agregação idempotente de eventos, livro de comissão.
- `packages/contracts/src/payment-provider.ts`: interfaces `PixPaymentProvider`/`CardPaymentProvider` (somente tipos) e `createDisabledPixProvider()` (fail-closed, sem I/O).
- `packages/contracts/src/monetization.ts` (+ `monetization.test.ts`): planos versionados, faixas, faturamento elegível consolidado, competência, fatura com memória de cálculo, ciclo de vida, mudança de plano.
- `packages/contracts/src/saas-admin.ts` (+ `saas-admin.test.ts`): RBAC administrativo, suporte seguro, tickets.
- `apps/api/src/saas-admin-separation.test.ts`: prova de separação entre RBAC de tenant e Control Plane.
- `packages/contracts/src/index.ts`: reexports. Docs: este arquivo, `docs/ROADMAP.md`, `STATUS_DO_PROJETO.md`.

## 3. ADRs

### ADR-13A-001 — Domínio financeiro desacoplado e provedor prioritário (`mercado_pago`)
- **Decisão:** o núcleo (cálculo, eventos, comissão) é puro e vive em `@saas/contracts`. O provedor prioritário inicial do PedeHub é **`mercado_pago`** (`PREFERRED_PAYMENT_PROVIDER_CODE`), registrado em catálogo desacoplado (`INITIAL_PAYMENT_PROVIDER_REGISTRY`) com suporte arquitetural a múltiplos provedores e substituição futura sem alterar contratos nem SDK/HTTP no domínio.
- **Vínculo imutável da cobrança:** toda cobrança grava seu `providerCode` de origem (`resolveChargeProviderCode`). Mesmo que o provedor preferencial da plataforma ou a configuração do tenant seja substituído posteriormente, cobranças, conciliações e estornos existentes continuam vinculados ao provedor original. Nenhum adapter real é ativado nesta etapa (`adapterEnabled: false`).
- **Estratégia futura Mercado Pago (somente MVP-13B+, não ativada):**
  - **OAuth do vendedor:** autorização explícita por conta Mercado Pago do restaurante, com confirmação da conta conectada, capacidades disponíveis, restrições comerciais e fluxo de expiração/revogação/renovação de tokens. Credenciais armazenadas exclusivamente no backend/cofre (nunca no frontend nem em logs).
  - **Payments API & `application_fee`:** cobrança Pix via Payments API com idempotência por `X-Idempotency-Key` e avaliação do campo `application_fee` para split 1:1. A capacidade `nativeSplit` do Mercado Pago permanece explicitamente declarada como `'unknown'` até homologação comprovada em Pix (`verified` só após testes específicos); enquanto não verificada, o sistema usa `ledger_receivable` ou bloqueia se `requireNativeSplit: true`.
  - **Webhooks & conciliação:** recebimento apenas via webhooks autenticados com assinatura verificada e trilha complementar de relatórios de liquidação (`settlementReport`).
  - **Referências oficiais:**
    - https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace
    - https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites
    - https://www.mercadopago.com.br/developers/pt/docs/checkout-api-payments/integration-configuration/integrate-pix

### ADR-13A-002 — Centavos inteiros e fail-closed
- Toda função valida inteiros seguros; valores inválidos lançam `RangeError`. Ativação por **provedor × tenant × Pix × split** (`paymentActivationSchema`), tudo `false` por padrão; sem assinatura de webhook ou com `requireNativeSplit` em capacidade não verificada, o provedor permanece `disabled`.

### ADR-13A-003 — Split nunca presumido e bloqueio de recebível implícito
- `nativeSplit ∈ {unknown, unsupported, verified}`. Só `verified` usa `native_split`.
- O modelo `ledger_receivable` **não** é selecionado implicitamente quando `nativeSplit` está `'unknown'` ou `'unsupported'`: exige política comercial explicitamente aprovada (`allowLedgerReceivable = true` e `requireNativeSplit = false`). Sem essa aprovação explícita, o fluxo falha fechado (`disabled` / `ledger_receivable_not_approved`). Quando aprovado no futuro, a comissão é registrada em livro próprio da plataforma contra o tenant, sem cobrança automática implementada nesta etapa (forma de cobrança do recebível permanece pendente de decisão comercial), nunca assumida como recebida.

### ADR-13A-004 — Comissão configurável sem fallback implícito (`devida × processada × liquidada`)
- **Política configurável:** nenhum valor comercial fica preso ou como fallback implícito no domínio. Operações elegíveis em `computePixSplit` **exigem** um `AppliedCommissionSnapshot` vigente e válido (rejeitam com `RangeError` se ausente, futuro ou de outro tenant). O valor `20` centavos existe apenas como dado comercial inicial da configuração global (`INITIAL_GLOBAL_PIX_COMMISSION_RULE`).
- **Precedência, snapshot, versionamento e não retroatividade:** `validateCommissionRuleHistory` rejeita versões duplicadas/conflitantes; regras com mesma vigência desempatam deterministicamente pela maior `version`. Overrides por tenant prevalecem sobre a regra global vigente (inclusive com `enabled = false`); `createChargeCommissionSnapshot` exige `tenantId`, bloqueia regras de outro tenant ou com `effectiveFrom > capturedAt` e congela o snapshot na criação da cobrança. Alterações exigem `platform:commissions:manage` (`platform_owner` ou `finance`).
- **Elegibilidade e estados:** incide somente em Pix **de gateway**, **confirmado**, origem elegível. Não incide em Pix manual, dinheiro, cartão externo ou marketplace sem contrato. `accrued` só após `paid`; `processed` = instruído; `settled` exige **evidência de liquidação**. Idempotência por `pix_commission:v1:{tenantId}:{paymentRecordId}`.
- **Valor insuficiente:** (`bruto − tarifa(restaurante) − comissão < 0`) dispensa a comissão (`amount_insufficient`), nunca parcial nem líquido negativo.
- **Política de reembolso PROPOSTA (pendente de homologação com o provedor):** estorno **total** reverte a comissão; estorno **parcial** mantém a taxa fixa (alternativa `proportional` disponível). Estorno após liquidação gera `creditDueToTenantCents`. Tarifa do gateway assumida **não reembolsável** (confirmar por provedor).

### ADR-13A-005 — Eventos do gateway: isolamento e quarentena comutativa de conflitos
- **Isolamento por cobrança/provedor/tenant:** `aggregateChargeEvents` exige `context.chargeId` (e valida `providerCode` e `tenantId` quando informados). Eventos pertencentes a outra cobrança, provedor ou tenant são rejeitados fail-closed (`rejectedEvents`, anomalia `'foreign_charge_event_rejected'`). No futuro repositório de eventos, o vínculo (`tenant_id`, `provider_code`, `charge_id`) será resolvido pelo registro/assinatura validada sem confiar no payload bruto como autorização.
- **Deduplicação comutativa e conflito:** reentregas idênticas colapsam no menor `occurredAt`. Caso dois eventos compartilhem `providerEventId` ou chave lógica (`refundId`) com conteúdo financeiro divergente, a chave entra em quarentena (`conflictsDetected`, anomalia `'conflicting_duplicate_event'`) independente da ordem de chegada, impedindo confirmação indevida, estorno duplicado ou comissão incorreta. Valor pago divergente do bruto também nunca confirma a cobrança.

### ADR-13A-006 — Control Plane separado e `super_admin` legado
- RBAC próprio (`platform:*`) e papéis `platform_owner`, `saas_admin`, `finance`, `support`, `operations`, `auditor`. Permissões de plataforma **nunca** coincidem com as de tenant (testado).
- **`super_admin` hoje:** papel de tenant com todas as permissões de tenant, resolvido por `tenant_memberships`; **não** deve ser usado para o Control Plane. Recomendações: (1) não criar novas dependências nele; (2) identidades de plataforma em tabelas/guard próprios (`platform_users`), sem membership de tenant; (3) auditar e, quando possível, remover `super_admin` dos filtros de RLS; (4) manter o bloqueio de atribuição via `team`.
- Acesso a dados de restaurante **apenas** por `SupportAccessGrant`: somente leitura, motivo obrigatório, aprovado por **outra** pessoa, com expiração (limite proposto 240 min) e auditoria.

### ADR-13A-007 — Monetização como dados versionados
- `PlanVersion` (modelo `free | revenue_tier_hybrid | fixed`, faixas semiabertas contíguas, add-ons, limites `null = ilimitado`). **Nenhum preço real foi definido.** Fatura gera `memo` (versão da fórmula, plano, faixa, insumos). Receita da plataforma (`subscription_fee`, `addon_fee`, `pix_commission`) é **separada** do faturamento do restaurante, que só entra como insumo.

## 4. Fluxos

### 4.1 Pix com split (alvo; gateway real só no MVP-13B+)
```mermaid
sequenceDiagram
  participant C as Cliente
  participant S as Storefront/API
  participant G as Provedor (PixPaymentProvider)
  participant L as Livro de comissão
  C->>S: Finalizar pedido (Pix)
  S->>S: resolveSplitStrategy + evaluateCommissionEligibility
  S->>G: createPixCharge (idempotencyKey)
  G-->>C: QR / copia-e-cola
  G-->>S: Webhook assinado (paid/expired/refunded)
  S->>S: parseWebhook -> aggregateChargeEvents (idempotente, comutativo)
  S->>L: accrual único (pix_commission:v1:tenant:payment)
  G-->>S: Relatório de liquidação
  S->>L: settledCents (evidência) => settled
```

### 4.2 Estados da comissão
```mermaid
stateDiagram-v2
  [*] --> not_eligible
  [*] --> pending_payment
  pending_payment --> accrued: pagamento confirmado
  accrued --> processed: instruída ao gateway/ledger
  processed --> settled: evidência de liquidação
  accrued --> reversed: estorno total
  settled --> reversal_credit_due: estorno após liquidação
```

### 4.3 Cobrança SaaS
```mermaid
flowchart LR
  O[Pedidos elegíveis por loja] --> R[computeEligibleRevenue<br/>consolidado por tenant]
  R --> F[selectRevenueTier + add-ons<br/>PlanVersion]
  F --> I[calculateMonthlyInvoice<br/>memo versionado]
  I --> P[(Receita da plataforma)]
  X[Comissões Pix liquidadas] --> P
  R -. insumo apenas .-> I
```

## 5. Evolução de banco PROPOSTA (não é migration; nada criado)

- `payment_provider_accounts` (tenant/provedor preferencial ou override, `enabled=false`, capacidades, credenciais OAuth **fora** do banco em cofre).
- `payment_charges` (1:N com `payment_records`; `provider_code` imutável de origem; `provider_charge_id` único por provedor; `commission_snapshot jsonb` congelado na criação; `status`; `expires_at`; `gross_cents`, `gateway_fee_cents`).
- `payment_provider_events` (webhooks brutos assinados vinculados a `(tenant_id, provider_code, charge_id)`; `UNIQUE(provider_code, provider_event_id)`; detecção de payload divergente e quarentena).
- `platform_commission_rules` / `platform_commission_rule_versions` (histórico append-only de políticas globais/por tenant com `fee_type`, `fee_cents`, `currency`, `enabled`, `effective_from`, `created_by_platform_user_id`, `reason`).
- `platform_commission_entries` (`UNIQUE(tenant_id, payment_record_id)`; `rule_id`, `rule_version`; `accrued/processed/settled/reversed_cents`; `state`).
- `plan_versions`, `plan_tiers`, `plan_addons`, `plan_limits` (centavos `bigint`; `plans.price` legado mantido até migração controlada), `subscription_events`, `billing_competences`, `invoices`/`invoice_lines` (com `calculation_memo jsonb`).
- Control Plane: `platform_users`, `platform_role_assignments`, `support_access_grants`, `support_tickets`/`support_ticket_messages`, `platform_audit_logs` — RLS fechada ao tenant, acesso só por `service_role`/guard próprio.
- Ajustar `subscriptions.status` (acrescentar `grace`, `suspended`) e `EntitlementsService` (tratar `trialing`/`grace`).

## 6. Questões abertas

**Comerciais:** preços/faixas e definição de faturamento elegível (origens/estados/estornos); gratuidade e limites; trial/carência (duração e restrição); pró-rata em upgrade; quem arca a tarifa do gateway; política final de estorno de comissão; forma de cobrança do recebível (fatura × compensação); marketplace com contrato.
**Técnicas:** provedor, suporte real a split nativo e relatórios de liquidação; formato/assinatura de webhooks; conta do gateway (do restaurante × da plataforma) e implicações regulatórias/fiscais de repasse; cofre de segredos; política de `super_admin` na RLS; significado de "restrito" no acesso por inadimplência; Ajuda e Suporte (anexos/LGPD).

## 7. Plano incremental

| Etapa | Entrega | Pré-condição |
| --- | --- | --- |
| **13B** | Primeiro provedor Pix (sandbox) atrás de `PixPaymentProvider`; migrations de cobrança/eventos/comissão; webhook assinado; Pix manual preservado; flags por tenant em DEV. | Escolha do provedor, contrato, credenciais de teste. |
| **13C** | Conciliação/liquidação, estornos, recebível de comissão, painel financeiro do tenant (sem expor receita da plataforma). | 13B estável, política de estorno decidida. |
| **13D** | Planos versionados, assinaturas com trial/carência, competência e faturas; correção do `EntitlementsService`. | Preços/faixas e regra de faturamento elegível. |
| **13E / MVP-15** | Control Plane completo (SaaS Admin) em app/guard próprios, RBAC `platform:*`, suporte seguro, tickets e "Ajuda e Suporte" no merchant-web | O MVP-13A prepara apenas os contratos e interfaces; o SaaS Admin completo permanece no **MVP-15**, dependente de decisão de identidade/infraestrutura e do 13D para billing. |
