# MVP-10.5 — Financial API Automática da 99Food

## 1. Visão Geral

O **MVP-10.5** implementa a integração oficial com a Financial API v3 da 99Food no PedeHub, adaptando o comportamento comprovado do projeto legado para a arquitetura Supabase PostgreSQL + NestJS + Next.js, com execução **desligada por padrão** (`NINE9FOOD_FINANCIAL_API_ENABLED=false` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`).

## 2. Separação Contábil Estrita (Fatos Oficiais)

| Fato | Origem | Onde persiste | Confirma banco? |
| --- | --- | --- | --- |
| **Pedido operacional** | Webhook / Polling de pedidos | `orders`, `integration_external_orders` | Não |
| **Bill Data (lançamentos)** | `GET /v3/finance/finance/getShopBillDetail` | `marketplace_financial_bill_entries` + `marketplace_financial_bill_revisions` | Não |
| **Settlements Data (repasses)** | `GET /v3/finance/finance/getShopBillWeek` | `marketplace_financial_settlements` + `marketplace_financial_settlement_day_payments` | **Nunca (`bank_confirmed = false` por `CHECK`)** |
| **Liquidação bancária real** | Extrato bancário / OFX / conciliação | Fluxo financeiro / `confirmed_payout_cents` | Sim (fora da Financial API) |

- A Financial API **nunca** preenche `orders.confirmed_payout_cents`, `orders.settled_at`, saldo bancário ou lançamentos automáticos de DRE.
- A importação manual de XLSX/CSV e a view canônica (`#33`) continuam preservadas e coexistem sem duplicidade.

## 3. Banco de Dados — Migration #38 (`20261122120000_mvp10_5_99food_financial_api.sql`)

- **Autorização isolada por conexão:** colunas `financial_api_enabled`, `financial_api_authorized`, `financial_contract_version`, `financial_last_sync_at`, `financial_last_success_at`, `financial_last_error`, `financial_last_error_at` em `integration_connections` (sem misturar com o token OAuth operacional da loja).
- **Persistência lossless:** IDs longos (`external_order_id`, `day_payment_id`, `week_payment_id`, `shop_id`) armazenados como `text`; valores monetários como `bigint` assinado em centavos.
- **Fila durável (`marketplace_financial_sync_runs`):**
  - Coalescing ativo por `(tenant_id, store_id, connection_id, coalescing_key)`.
  - Apenas 1 execução `processing` por conexão (`mkt_fin_sync_single_processing_uidx`).
  - Lease com `lease_token` (fencing), `lease_expires_at`, checkpoints por `(current_window_index, current_endpoint, current_page_no)` e transição automática para `dead_letter` ao esgotar `max_attempts`.
- **Associação tardia de pedidos:** trigger `trigger_orders_link_99food_bill_entries` em `public.orders` e RPC `associate_99food_financial_bill_orders` vinculam exclusivamente por `(tenant_id, store_id, external_provider='99food', external_order_id)`.
- **Segurança:** RLS habilitada em todas as tabelas, privilégios revogados para `PUBLIC`, `anon` e `authenticated`, e 9 RPCs `SECURITY DEFINER SET search_path = ''` restritas a `service_role`.

## 4. Endpoints Backend (`/api/finance/marketplaces/99food/*`)

Protegidos por `AuthGuard`, `TenantGuard`, `StoreGuard`, `EntitlementsGuard` (`@RequireModule('finance')`) e `PermissionsGuard`:

- `GET /api/finance/marketplaces/99food/status` (`FINANCE_VIEW`)
- `GET /api/finance/marketplaces/99food/reconciliation` (`FINANCE_VIEW`)
- `GET /api/finance/marketplaces/99food/settlements/:id` (`FINANCE_VIEW`)
- `GET /api/finance/marketplaces/99food/sync-runs` (`FINANCE_VIEW`)
- `PUT /api/finance/marketplaces/99food/connections/:connectionId/financial-preference` (`FINANCE_MANAGE`) — registra apenas o desejo de habilitação do tenant (`financialApiEnabled`), sem conceder autorização externa (`financial_api_authorized`).
- `POST /api/finance/marketplaces/99food/sync` (`FINANCE_MANAGE`) — exige `authorizationState === 'ready'` (autorização operacional + credenciais da aplicação + autorização financeira externa comprovada da loja).

## 5. Checklist de Ativação Controlada (Quando Autorizado)

1. Promover migrations pendentes (#37 MVP-14 e #38 MVP-10.5) após backup recuperável e `migration-gate`.
2. Configurar credenciais de plataforma (`NINE9FOOD_APP_ID`, `NINE9FOOD_CLIENT_SECRET`) no backend.
3. Habilitar `NINE9FOOD_FINANCIAL_API_ENABLED=true` (e opcionalmente `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=true`).
4. Autorizar explicitamente cada conexão via `PUT .../financial-authorization` ou painel `/finance/reconciliation`.

