# MVP-10.5 — 99Food Financial API v3 (Hardening Integral e Governança)

> **Estado real em 25/11/2026:**
> - **Implementação concluída e integrada:** PR #47 (`0059b3b3`) e hotfix PR #48 (`8ced11e8d5dda954144d7def5319e464d071bbc2`) integrados na `main`.
> - **Banco Cloud DEV (`zuysaglsyixtxszmrlex`):** **44/44 migrations sincronizadas** (`node scripts/migration-gate.cjs --target=dev`), após backup lógico (`Sistema-SaaS-PRO-20261125-0340`) e restauração isolada aprovada (`mismatches: []`). **Migration #44 (`20261125053128_mvp10_5_99food_financial_app_shop_id.sql`, SHA-256 LF `0A7FFE5C8D98DDD9612CCE9546AF012F39D131C3D888CEF39ABBE7075A46D187`)** aplicada com `active_runs = 0` e backfill validado na Kigula Delivery (`financial_authorized_app_shop_id = 0fb3ab67-2203-46b8-96d6-4b066506bfcc`).
> - **Publicação passiva:** frontends Vercel publicados; **deploy da API no Dokploy pendente** (executado pelo ChatGPT mediante autorização específica, preservando `INTEGRATIONS_WORKER_ENABLED`/polling/webhooks operacionais).
> - **Homologação externa real e sincronização automática:** **PENDENTES / BLOQUEADAS** (`NINE9FOOD_FINANCIAL_API_ENABLED=false`, `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`, `NINE9FOOD_FINANCIAL_WORKER_ENABLED=false`). Conexão piloto **Kigula Delivery**: `tenantId=bcef8278-6f97-4771-9aca-eca443e956c7`, `storeId=0fb3ab67-2203-46b8-96d6-4b066506bfcc`, `connectionId=bd21c6e1-42c5-4cfb-a2ad-67b76b691e0d`, `externalStoreId=5764608533723874210` (`shop_id` oficial) e `app_shop_id=0fb3ab67-2203-46b8-96d6-4b066506bfcc` (`acceptor_code`).

---

## 1. Contrato Técnico Verificado vs. Pendências de Confirmação Externa

Base de verificação comparativa autorizada pelo proprietário do projeto: repositório anterior **`Gestor-Delivery-SaaS-PRO`** (`branch main-copy`, commit `952d52e36dee97235a58227d93aa6c32147c5aba`), especificamente `docs/contracts/99food-financial-reconciliation.md`, `food99-financial-token.service.ts`, `food99-financial-client.service.ts` e `food99-financial-reconciliation.service.ts`.

### 1.1 O que está comprovado pelo repositório de referência (`legacy-ref`)

| Item de Contrato | Implementação no PedeHub (Hardening #43) | Evidência / Correção Aplicada |
| --- | --- | --- |
| **Token financeiro isolado** | `POST {baseUrl}/v3/auth/authtoken/signIn` com JSON `{ retailer: appId, secret: appSecret }` | Cache em memória com buffer de 60s, single-flight coalescing e **isolamento absoluto** de `integration_connections.oauth_access_token_enc` (token operacional da loja nunca é sobrescrito). |
| **Endpoints financeiros** | `POST /v3/finance/finance/getShopBillDetail` e `POST /v3/finance/finance/getShopBillWeek` | Headers `Authorization: Bearer <token>`, `Accept: application/json`, `Content-Type: application/json`, `x-correlation-id`; retry único em HTTP `401` após refresh forçado. |
| **Parâmetros de consulta** | `{ acceptor_code, start_date: YYYYMMDD, end_date: YYYYMMDD, page_no, page_size }` | `acceptor_code` recebe o `app_shop_id` efetivo (`stores.id` canônico ou `connection.id` legado comprovado via `self_service_shop_bound`), enquanto `integration_connections.external_store_id` preserva o `shop_id` oficial da 99Food; limite máximo de **31 dias** por chamada, até **3 meses** de backfill dividido em janelas não sobrepostas, `page_size <= 200`. |
| **Unidade monetária** | **Centavos inteiros assinados (minor units `1/100 BRL`)** em `parseFood99FinancialCents` | **Bug de 100x corrigido:** a implementação anterior no PedeHub multiplicava inteiros por 100 (`parseSignedDecimalToCents`). O repositório de referência prova que Bill Data e Settlement Data chegam em **centavos inteiros assinados** (ex.: `'5000'` / `5000` = R$ 50,00). Decimais inesperados são rejeitados explicitamente com `FINANCIAL_INVALID_MONEY_VALUE`. |
| **IDs lossless 64-bit** | `parseFood99FinancialJson` preserva como string antes de `JSON.parse` | Protege `orderId`, `orderIndex`, `dayPaymentId`, `dayPaymentID`, `weekPaymentId`, `shopId`, `contractorId`, `acceptor_code`, `businessTs`, `businessDateTime` e todos os inteiros dentro de `dayPaymentIDList`. |
| **`orderType` e sinais** | `1` Receita, `2` Refund total, `3` Refund parcial na venda, `4` Refund pós-venda, `5` Despesa não vinculada a pedido, `8` Perda de refeição, `9` Ajuste por troca de item | Sinais originais preservados em `bigint` no PostgreSQL. Tipo `5` não exige vínculo com `orders`. |
| **Páginas vazias vs. inválidas** | Lista `[]` é sucesso; omissão da lista só é aceita quando `errno=0`, `total_num=0`, `total_page in (0, 1)`, `page_no = currentPage` e `page_size > 0` | HTML, XML, JSON malformado ou envelope contraditório lançam `INVALID_RESPONSE` (`retryable=false`), nunca são convertidos em `R$ 0,00`. |
| **Correlação estrutural** | `marketplace_financial_bill_entries.day_payment_id` → `marketplace_financial_settlement_day_payments.day_payment_id` → `marketplace_financial_settlements.week_payment_id` | Nunca vincula fatos por valor, data aproximada ou observação livre. |

### 1.2 O que ainda depende de validação real na Financial API oficial (Gate G2)

- Comportamento real do ambiente `sandbox` da 99Food para `/v3/finance/finance/*` (vs. produção em `openapi.99food.com`).
- Relação exata em tráfego real entre `acceptor_code` (`external_store_id`) e `shopId` (`financial_provider_shop_id`) para múltiplas lojas de uma mesma conta parceira.
- Presença/omissão opcional de campos em eventos reais (`expectSettleDate`, `vatAmount`, `cercAmount`, `dayPaymentAmountList`) e headers exatos de rate-limit (`429 Retry-After`).

---

## 2. Separação Estrita dos 5 Estágios Financeiros

O PedeHub **jamais mistura** os 5 estágios no banco, na API ou na UI:
1. **Venda Bruta do Pedido** (`orders.total_cents` / `gmv_cents`)
2. **Recebível Estimado / Provisório** (`orders.expected_payout_cents` e projeções de webhook/polling)
3. **Lançamento de Demonstrativo da API** (`marketplace_financial_bill_entries`) — evento explicativo por pedido/dia; não altera caixa nem gera DRE automático.
4. **Repasse Processado pelo Provedor** (`marketplace_financial_settlements`, `provider_status IN ('processed_unconfirmed', 'reconciliation_discrepancy')`, coluna `#38` `bank_confirmed` travada em `false`).
5. **Recebimento Confirmado em Banco** (`marketplace_financial_settlement_confirmations` + `finance_bank_accounts` + `marketplace_financial_settlement_confirmation_audits`), registrado **exclusivamente** via ação manual auditada e idempotente (`FINANCE_MANAGE` + conta bancária explícita + referência de extrato/OFX/TED/Pix). Se o provedor alterar o repasse após a confirmação, o sistema sinaliza `post_confirm_divergence` sem apagar ou sobrescrever o recibo bancário confirmado.

---

## 3. Arquitetura Hardened (#43 + Worker Isolado + Control Plane)

### 3.1 Worker Financeiro Completamente Desacoplado

- `Food99FinancialSyncWorker` (`apps/api/src/modules/integrations/food99-financial-sync.worker.ts`) possui **timer próprio (`NINE9FOOD_FINANCIAL_WORKER_INTERVAL_MS`)**, **flag própria (`NINE9FOOD_FINANCIAL_WORKER_ENABLED=false` por padrão)**, **mutex próprio (`financialTickRunning`)** e fila durável em PostgreSQL (`marketplace_financial_sync_runs`).
- Removido completamente de `IntegrationsService.runBackgroundTick()` e de `backgroundTickRunning`. Consultas financeiras lentas ou backfills nunca atrasam polling, webhooks ou ingestão de pedidos operacionais.
- Preserva contadores incrementais (`bill_entries_received`, `bill_entries_upserted`, `settlements_received`, `settlements_upserted`) a cada checkpoint de página via `p_checkpoint_state`, impedindo perda ou dupla contagem após quedas e retomadas com lease/fencing.

### 3.2 Autorização e Revogação no Control Plane (Super Admin)

- **Nunca controlada pelo lojista:** `PUT /api/finance/marketplaces/99food/connections/:id/financial-preference` altera apenas `financial_api_enabled` (preferência do tenant).
- **Governança privilegiada (`PlatformFood99FinancialController`):** exige `PlatformAuthGuard` + `PlatformPermissionsGuard` + `@RequirePrivilegedMfa(true)` (`aal2`) + permissão `platform:integrations_financial:manage`.
  - `POST /api/platform/integrations/99food/financial/connections/:id/authorize`: exige `contractVersion`, `externalEvidenceRef`, `reason` e conexão operacional `connected`/`enabled` com `external_store_id`.
  - `POST /api/platform/integrations/99food/financial/connections/:id/revoke`: revoga imediatamente `financial_api_authorized = false`, **cancela na mesma transação todas as execuções `pending`/`failed`/`processing` (`status = 'canceled'`)**, bloqueia novos upserts/checkpoints em voo (`financial_authorization_revoked`), registra `marketplace_financial_authorizations` (imutável) e `platform_audit_logs`, **sem afetar pedidos, webhooks ou polling operacional da loja**.

### 3.3 Migration #43 e Comparativo API × Planilha XLSX (MVP-10.4 × MVP-10.5)

- **Migration:** `supabase/migrations/20261124160000_mvp10_5_99food_financial_hardening.sql`
- **SHA-256 (LF):** `2C38D9A228D2F947596614985D9A8EAB72126B30613B72435D57AA431649CB9B`
- Impõe ordem global de locks (`integration_connections` → `marketplace_financial_sync_runs` → tabelas filhas), revalidação pós-lock com `clock_timestamp()` (relógio, lease, fencing, autorização, preferência, identidade/ambiente/`app_id` e entitlements `finance`+`integrations`), verificação pré-requisição HTTP (`assert_99food_financial_run_active`), `FOR UPDATE SKIP LOCKED` na trigger de `orders` (`link_99food_bill_entry_on_order`) e auto-invalidação imediata em caso de mudança de identidade da conexão (`auto_invalidated_identity_change`).
- Corrige `upsert_99food_financial_bill_entry` para atualizar todos os **22 campos financeiros** em revisões (`IS DISTINCT FROM`) e grava snapshots antes/depois completos em `marketplace_financial_bill_revisions` e `marketplace_financial_settlement_revisions`, com checkpoints idempotentes via `persisted_page_keys`.
- Sanitiza segredos e PII de consumidores antes da gravação em `raw_payload_sanitized` (`sanitizeFood99FinancialPayload`) e bloqueia SSRF via allowlist de hosts e separação estrita `NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL` vs. `NINE9FOOD_FINANCIAL_API_BASE_URL`.
- Adiciona `get_99food_financial_reconciliation_summary` (agregação server-side sobre **todo** o conjunto filtrado, corrigindo KPIs que antes somavam apenas a página atual e removendo `.limit(100)`) e `get_99food_api_vs_xlsx_comparison` (filtrável por `p_connection_id`, separação semântica de vendas/taxas/reembolsos/ajustes com normalização `abs()` de taxas, distinção `NULL` vs. `0`, elegibilidade estrita de `official_statement_import` e sinalização de `ambiguous_correlation` / `overlappingXlsxStatements`).

---

## 4. Runbook de Homologação Externa (Gate G0–G6)

1. **G0 (Pré-gate de Banco e Deploy):** Backup lógico no DEV + `node scripts/migration-gate.cjs --target=dev` + aprovação humana para aplicar Migration `#43` e publicar `apps/api`, `apps/merchant-web` e `apps/platform-admin`.
2. **G1 (Governança Control Plane):** No Super Admin com MFA `aal2` verificado, anexar evidência oficial da 99Food e autorizar **apenas 1 conexão de loja teste** (`POST .../authorize`). Manter `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false` e `NINE9FOOD_FINANCIAL_WORKER_ENABLED=false`.
3. **G2 (Contrato Real / Token + Página Única):** Habilitar `NINE9FOOD_FINANCIAL_API_ENABLED=true` em janela controlada na API, disparar 1 sync manual curto (ex.: 3 dias) em loja teste e conferir: formato HTTP real de `signIn`, `getShopBillDetail`, `getShopBillWeek`, unidade monetária (centavos inteiros), presença de `shopId` vs `acceptor_code` e resposta vazia vs paginada.
4. **G3 (Auditoria e Idempotência):** Reexecutar a mesma janela manual e confirmar zero duplicações (`bill_entries_upserted = 0` sem alteração), conferência do fuso da loja e comparativo contra XLSX oficial do mesmo período.
5. **G4 (Confirmação Bancária Manual):** Cadastrar conta bancária explícita na loja teste e confirmar 1 repasse real usando referência de extrato bancário; validar separação visual e contábil.
6. **G5 (Worker Isolado e Revogação):** Ligar `NINE9FOOD_FINANCIAL_WORKER_ENABLED=true` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=true` apenas após G2–G4 verdes, validar ausência de impacto nos pedidos e testar revogação imediata pelo Super Admin.
7. **G6 (Liberação Comercial):** Autorizada explicitamente pelo responsável humano loja a loja após evidências anexadas.
