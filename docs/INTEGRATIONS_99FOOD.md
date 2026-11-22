# Hub de Integrações Externas (`integrations`) — Arquitetura & Conector 99Food (MVP-10)

## 1. Ordem Oficial de Prioridade
Conforme alinhado no roadmap do produto:
1. **99Food** (Prioridade 1 — implementada no MVP-10 como primeiro conector oficial sobre o Hub multi-provider).
2. **iFood** (Prioridade 2 — previsto no Hub; ainda não habilitado para produção nesta entrega).
3. **Gateways de Pagamento / Pix Dinâmico** (Prioridade 3 — previsto no Hub).
4. **Impressoras Térmicas ESC/POS** (Prioridade 4 — previsto no Hub).

> **Nota de Licenciamento (`Entitlements`):** O módulo `integrations` depende obrigatoriamente de `orders` ativo (`integrations -> orders`), validado pelo `EntitlementsGuard` no backend e refletido na visibilidade do painel administrativo.

---

## 2. Referência Oficial Pesquisada — 99Food Open Platform & Open Delivery
Fontes consultadas durante o desenho da arquitetura:
- Portal oficial de desenvolvedores 99Food: https://developer-food.99app.com/pt-BR/home (`openplatform.99app.com`, suporte `api-suporte@99app.com`).
- Diretório oficial de aderentes ao padrão **Open Delivery**: https://aderentes.opendelivery.com.br/companies/68f696345e89f79a1563008a (módulos compatíveis: `Stores`, `Menus`, `Orders`).

> **Separação explícita de APIs:** Este conector trata exclusivamente de pedidos, cardápio e status de loja da **99Food Open Platform / Open Delivery** — não confundir com a API logística **99Entrega** (despacho avulso de corridas).

### O que segue a especificação pública documentada
1. **Autorização e Vínculo de Loja (99Food Open Platform v1/v3):**
   - Utiliza as credenciais de plataforma configuradas exclusivamente no backend (`NINE9FOOD_APP_ID`, `NINE9FOOD_CLIENT_SECRET`, `INTEGRATIONS_ENCRYPTION_KEY`), com geração de link oficial via `POST /v1/auth/authorizationpage/getUrl`, consulta assinada de lojas autorizadas via `POST /v3/auth/authorization/getAuthorizedShops`, vínculo via `POST /v3/auth/authorization/shopBind` e emissão/renovação de `auth_token` via `GET /v1/auth/authtoken/get` e `/v1/auth/authtoken/refresh`.
   - **Separação rigorosa de ambientes:** `NINE9FOOD_API_BASE_URL` e `NINE9FOOD_AUTHORIZATION_API_BASE_URL` apontam para `https://openapi.99food.com` em produção; chamadas marcadas como `sandbox` exigem `NINE9FOOD_SANDBOX_BASE_URL` explícito e são bloqueadas caso não configurado (nunca há fallback silencioso de sandbox para produção).
   - **Comprovação de controle e proteção multi-tenant:** como `getAuthorizedShops` lista globalmente lojas autorizadas para o `app_id` sem retornar `state` por sessão, o SaaS nunca vincula automaticamente uma loja apenas por aparecer na lista global; exige confirmação explícita do `shop_id` pelo lojista, consumo atômico single-use da sessão (`state`), bloqueio de lojas já vinculadas a outra integração/projeto (`bound_flag = 1` com `app_shop_id` divergente) e bloqueio cross-tenant.
2. **Recepção Híbrida (Webhook Push + Reconciliação por Polling):**
   - **Webhook Push:** Assinatura HMAC-SHA256 sobre `{timestamp}.{rawBody}` comparada em tempo constante, exigindo segredo configurado e rejeitando requisições não autenticadas (`401`/`403`).
   - **Polling & Acknowledgment (modelo Open Delivery):** Ciclo `GET /v1/events:polling` seguido de `POST /v1/events/acknowledgment` para garantir entrega em caso de instabilidade transitória de webhook.
3. **Mapeamento de Status Permitidos (99Food <-> Sistema SaaS):**
   - Entrada (`99food -> orders`): eventos de criação/confirmação/pronto/despacho/entrega/cancelamento são gravados na inbox idempotente (`integration_events`) e aplicados com proteção contra eventos duplicados e fora de ordem.
   - Saída (`orders -> 99food`): apenas transições internas válidas são enfileiradas em `integration_sync_jobs`:
     - `accepted` -> `confirm`
     - `preparing` -> `preparing` (ou confirmação operacional equivalente configurada no adaptador)
     - `ready` -> `readyForPickup`
     - `dispatched` -> `dispatch`
     - `completed` -> `delivered`
     - `cancelled` -> `cancel`
   - **Prevenção de loops:** alterações aplicadas pela própria ingestão da 99Food (`actor = 'integration:99food'`) não re-enfileiram notificação de retorno para a 99Food.

---

## 3. O que depende de Credenciais Reais / Homologação Externa 99Food
Nenhum endpoint não verificado é simulado como conexão produtiva real. Para sair de `sandbox_simulation` para `live_api`, o lojista/parceiro precisa:
1. Solicitar `Client ID`, `Client Secret` e aprovação de aplicativo junto ao portal `developer-food.99app.com` (`api-suporte@99app.com`).
2. Configurar URL pública HTTPS no portal da 99Food apontando para `POST /api/public/integrations/99food/webhook/:connectionId` e segredo de assinatura HMAC.
3. Obter aprovação/vínculo da loja (`external_store_id`) e certificação em **Sandbox 99Food** com cardápio espelhado antes de ativar em produção (`environment = 'production'`).

Enquanto a loja operar com `mode = 'sandbox_simulation'`, o sistema exibe explicitamente o badge **"Modo Simulação Local / Aguardando Credenciais Oficiais 99Food"** e jamais afirma sincronização real com servidores externos da 99Food.

---

## 4. Segurança, Isolamento Financeiro e Estoque
- **Segredos protegidos:** `client_secret`, `webhook_secret`, `oauth_access_token` e `oauth_refresh_token` permanecem exclusivamente no servidor/tabela protegida por RLS (`REVOKE ALL FROM PUBLIC, anon, authenticated`). Respostas HTTP e logs retornam apenas metadados seguros (`hasClientSecret`, `hasWebhookSecret`, prefixo mascarado).
- **Financeiro / Caixa / DRE:** Pedidos `source = '99food'` com liquidação online da plataforma (`external_payment_type = 'platform_online'`) registram `platform_fee_cents` e `platform_net_cents` sem movimentar o caixa físico (`cash_sessions` / `cash_movements`), evitando distorção de gaveta de dinheiro ou dupla contagem no DRE.
- **Estoque (CMV / Ficha Técnica):** Pedidos importados da 99Food mapeiam `product_id` / `variant_id` / `modifier_option_id` e reutilizam `apply_order_inventory_consumption` nas transições de preparo/aceite exatamente como pedidos próprios; itens não mapeados são sinalizados com `has_unmapped_items = true` sem substituição silenciosa por outro produto.

---

## 5. Evolução MVP-10.1 — Onboarding Self-Service e Identificação Determinística

### 5.1 Autorização Oficial e Endpoints 99Food
- Credenciais e chaves de plataforma (`NINE9FOOD_APP_ID`, `NINE9FOOD_CLIENT_SECRET`, `INTEGRATIONS_ENCRYPTION_KEY`, `NINE9FOOD_API_BASE_URL`, `NINE9FOOD_AUTHORIZATION_API_BASE_URL`, `NINE9FOOD_SANDBOX_BASE_URL`) permanecem exclusivamente no servidor, sem solicitação de segredos ou URLs técnicas ao tenant.
- `Nine9FoodAdapter.getBaseUrl` e `getAuthorizationBaseUrl` utilizam `https://openapi.99food.com` em produção, ignoram overrides legados apontando para `openplatform.99app.com`, e bloqueiam operações `sandbox` quando `NINE9FOOD_SANDBOX_BASE_URL` não está configurado.
- Fluxo self-service protegido por `state` single-use com consumo atômico (CAS), comprovação explícita de controle do `shop_id` em modo oficial, preservação de estabelecimentos já vinculados a projetos legados (`bound_flag = 1`) e bloqueio de conflito cross-tenant (`409`).

### 5.2 Identificação Automática Determinística (`IntegrationCatalogResolver`)
- Aplicada em `IntegrationsService.importNewExternalOrder` (reutilizável por `99food` e futuros conectores como `ifood`) dentro do escopo estrito `(tenantId, storeId)`:
  1. Verifica vínculo explícito ativo (`integration_product_mappings`).
  2. Caso contrário, resolve deterministicamente por correspondência exata (nunca por nome aproximado):
     - Prioridade 1: `catalog_variants.sku` ativo e disponível na loja (`catalog_store_variants`).
     - Prioridade 2: `catalog_products.internal_code` apenas quando o produto está `active` e possui exatamente 1 variação ativa disponível na loja (produtos com múltiplas variações exigem `sku` por variação, evitando adivinhação).
  3. Rejeita códigos duplicados (`duplicate_code`), ausentes (`missing_code`), produtos/variações inativos (`inactive_product`) ou indisponíveis na loja (`unavailable_in_store`).
  4. `CatalogService` valida unicidade case-insensitive por tenant de `catalog_products.internal_code` e `catalog_variants.sku` ao criar/editar produtos e variações (`409 ConflictException`).

### 5.3 Tratamento de Exceção e UX do Hub
- Itens não identificados permanecem preservados no pedido (`order_items.is_unmapped = true`, `orders.has_unmapped_items = true`) sem alterar preços externos e sem baixa incorreta de estoque.
- Endpoints `GET /api/integrations/unmapped-items` e `POST /api/integrations/unmapped-items/resolve` alimentam o modal `ResolveUnmappedProductModal`, acionado tanto pelo banner contextual `"Produto não encontrado no cardápio"` no **Hub de Integrações** (`/integrations`) quanto pelos cards/detalhes da **Central de Pedidos** (`/orders`).
- Navegação principal em `MerchantAdminShell` reorganizada em 9 seções recolhíveis (`Visão geral`, `Cardápio`, `Operação`, `Estoque`, `Financeiro`, `Marketing & Fidelidade`, `Integrações` com item único **Hub de Integrações**, `Configurações`, `Ferramentas avançadas`), removendo `/integrations/mappings` do fluxo normal do tenant (mantido apenas como rota legada/fallback).

---

## 6. MVP-10.4 — Extração Financeira Oficial (Fase 2A) e Plano da Migration #31 (Fase 2B)

### 6.1 O que a API de pedidos (`GET /v1/order/order/detail`) já entrega oficialmente
Comprovado em resposta real do ambiente conectado:
- **Presentes em `order/detail`:** `price.order_price` (bruto dos produtos), `price.commission_price` (comissão oficial da plataforma), `data.logistics_cost` (custo oficial de logística), `price.store_charged_delivery_price` (armazenado neutramente sem sobrescrever `delivery_fee_cents`), `price.items_discount`, `price.delivery_discount`, `price.others_fees.service_price` (taxa de serviço ao cliente), `price.refund_price`, `price.in_sale_refund_to_c_fee` e `promotions[]` (`promo_type`, `promo_discount`, `shop_subside_price`).
- **Ausentes em `order/detail`:** taxa de processamento de pagamento (ex.: 3,2%), ajustes/estornos pós-liquidação, ganho líquido demonstrado completo, ciclo de pagamento e confirmação de transferência bancária.
- **Regras de proteção da Fase 2A (`nine9food-finance.ts` + `nine9food.adapter.ts`):**
  - Distinção estrita entre campo `missing`, zero legítimo (`present_zero`), válido (`present_valid`) e `invalid` em centavos inteiros.
  - Nenhum percentual fixo aplicado para comissão, processamento ou repasse.

---

## 7. Separação entre Integração de Código e Ativação Externa (Saneamento PR #19)

- **Fluxo homologado pelo proprietário:** conciliação financeira por importação de demonstrativo XLSX da 99Food (preview validado, sessões distribuídas, view canônica `marketplace_effective_settlement_entries` e fila durável `marketplace_statement_recovery`, sem inferir repasse bancário).
- **Código implementado e desativado com segurança (fail-closed):**
  - **Financial API oficial (MVP-10.5):** `financial-sync-policy.ts`, `Food99FinancialTokenService`, `Food99FinancialClientService`, `Food99FinancialReconciliationService` e `Food99FinancialController` implementam a sincronização automática e manual de Bill Data (`/v3/finance/finance/getShopBillDetail`) e Settlements Data (`/v3/finance/finance/getShopBillWeek`), com `NINE9FOOD_FINANCIAL_API_ENABLED=false` e `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false` por padrão, mantendo separação estrita (`bank_confirmed=false`, sem preencher `orders.confirmed_payout_cents`, `orders.settled_at` ou DRE). Detalhes em `docs/MVP10_5_99FOOD_FINANCIAL_API.md`.
  - **Polling em segundo plano:** só executa quando `NINE9FOOD_POLLING_ENABLED === 'true'` e com conexão explicitamente `enabled = true`, `polling_enabled = true`, `mode = 'live_api'`, protegido por lease atômico em `last_sync_at`.
  - **Webhook oficial (`POST /api/public/integrations/99food/webhook` e `.../webhook/:connectionId`):** rejeita requisições sem assinatura válida (`401`) ou para conexões inexistentes/desativadas (`403`/`404`), não cria conexões automaticamente e não altera o callback do aplicativo legado que compartilha o `App ID`.
  - **Worker (`IntegrationsSyncWorker` / `runBackgroundTick` / `enqueueOutboundOrderStatusSync` / `retrySyncJob`):** `recover_marketplace_statement_orders` opera com fila durável e locks em linha; todas as entradas de `integration_sync_jobs` usam o mesmo claim atômico por CAS (`pending`/`failed`/`dead_letter` ou `processing` expirado > 5 min → `processing` com `updated_at` único) e fencing explícito em todas as escritas terminais (`eq('status','processing').eq('updated_at', claimUpdatedAt)`), impedindo que uma tentativa antiga suspensa sobrescreva o resultado durável de uma tentativa mais recente. (Nota: a entrega HTTP externa à 99Food permanece *at-least-once* em falhas pós-envio antes do retorno.)
- **Fluxos dependentes de homologação externa (permanecem pausados):** entrega real de webhook oficial no callback compartilhado com o app legado e sincronização automática via Financial API oficial.
  - `customerPaidCents` permanece `null` quando `price.real_pay_price` está ausente (não é declarado como pago pelo cliente por fallback de `payment_status`), separando `reconstructed_customer_payable` (`internally_calculated`).
  - `price.real_price` nunca é classificado como repasse oficial ou liquidação confirmada; `order_items[].real_price` permanece em escopo de item (`itemRealPriceCents`).
  - Códigos desconhecidos de `promo_type` são preservados sem inferir escopo (`item` vs `delivery`).

### 6.2 Diferenciação conceitual para Faturas e Extratos Oficiais (Dependência Fase 2C)
> **Dependência explícita:** antes de desenvolver qualquer importador de fatura/extrato na Fase 2C, é obrigatório obter uma **amostra real e sanitizada de fatura financeira XLSX/CSV** exportada do Portal 99Food Admin (`Financeiro > Lista de Pagamentos`) ou especificação oficial da API financeira junto à 99Food (`api-suporte@99app.com`).

Distinção arquitetural obrigatória entre os estágios financeiros:
1. **Ganhos demonstrados por pedido (`demonstrated_payout_cents`):** resultado líquido calculado/demonstrado para um pedido específico após produtos, descontos da loja, comissão, logística e taxa de processamento. Ainda **não** comprova crédito em conta corrente.
2. **Fatura financeira / demonstrativo do período (`marketplace_settlement_statements`):** documento oficial emitido pela 99Food consolidando pedidos concluídos, taxas de processamento, campanhas, ajustes, reembolsos e retenções dentro de uma janela de competência/faturamento.
3. **Valor de repasse por período:** soma líquida consolidada da fatura/ciclo após abater ajustes, taxas operacionais e eventuais débitos compensados.
4. **Pagamento dividido em lotes (`settlement_batches`):** um ciclo ou fatura pode ser liquidado em múltiplos lotes/parcelas (ex.: retenções parciais, desbloqueio escalonado ou agendamentos distintos). Cada lote possui identificador e valor próprio.
5. **Confirmação de transferência (`confirmed_payout_cents` + `settled_at`):** ocorre somente quando o lote/transferência bancária aparece explicitamente como liquidado/pago em extrato oficial comprovado ou conciliação bancária. Apenas esse valor alimenta `receivedAmountCents` no Contas a Receber.

### 6.3 Desenho Técnico da Próxima Migration — Fase 2B (Sem Execução SQL Nesta Etapa)
Compatível com as 30 migrations existentes (até `20261116000000_mvp10_3_operational_notifications_engine.sql`):

1. **Novas colunas em `public.orders` (todas anuláveis inicialmente para compatibilidade retroativa):**
   - `platform_logistics_cost_cents integer NULL CHECK (platform_logistics_cost_cents IS NULL OR platform_logistics_cost_cents >= 0)`
   - `payment_processing_fee_cents integer NULL CHECK (payment_processing_fee_cents IS NULL OR payment_processing_fee_cents >= 0)`
   - `platform_adjustments_cents integer NULL` *(pode ser negativo ou positivo conforme estorno/crédito oficial)*
   - `merchant_item_discount_cents integer NULL CHECK (merchant_item_discount_cents IS NULL OR merchant_item_discount_cents >= 0)`
   - `platform_item_discount_cents integer NULL CHECK (platform_item_discount_cents IS NULL OR platform_item_discount_cents >= 0)`
   - `merchant_delivery_subsidy_cents integer NULL CHECK (merchant_delivery_subsidy_cents IS NULL OR merchant_delivery_subsidy_cents >= 0)`
   - `platform_delivery_subsidy_cents integer NULL CHECK (platform_delivery_subsidy_cents IS NULL OR platform_delivery_subsidy_cents >= 0)`
   - `store_charged_delivery_price_cents integer NULL CHECK (store_charged_delivery_price_cents IS NULL OR store_charged_delivery_price_cents >= 0)`
   - `demonstrated_payout_cents integer NULL CHECK (demonstrated_payout_cents IS NULL OR demonstrated_payout_cents >= 0)`
   - `financial_provenance jsonb NULL` *(mapa por componente: `{ component -> { source, nativeField, presence, capturedAt } }`)*
   - `settlement_batch_ref text NULL` e `settled_at timestamptz NULL`

2. **Espelhamento em `public.integration_external_orders` + nova tabela `public.marketplace_settlement_entries`:**
   - Adicionar `platform_commission_cents`, `platform_logistics_cost_cents`, `payment_processing_fee_cents`, `demonstrated_payout_cents`, `confirmed_payout_cents`, `financial_provenance jsonb` em `integration_external_orders`.
   - Nova tabela `marketplace_settlement_entries`:
     - Colunas: `id uuid PK`, `tenant_id uuid NOT NULL`, `store_id uuid NOT NULL`, `order_id uuid NULL`, `provider text NOT NULL`, `external_order_id text NOT NULL`, `statement_ref text NOT NULL`, `batch_ref text NULL`, `entry_type text NOT NULL CHECK (entry_type IN ('gross_sale','merchant_discount','delivery_subsidy','commission','logistics','processing_fee','adjustment','refund','batch_transfer'))`, `amount_cents integer NOT NULL`, `currency text NOT NULL DEFAULT 'BRL'`, `source text NOT NULL CHECK (source IN ('official_order_api','official_financial_api','official_statement_import'))`, `line_hash text NOT NULL`, `occurred_at timestamptz NULL`, `settled_at timestamptz NULL`, `created_at timestamptz NOT NULL DEFAULT now()`.
   - **Isolamento multi-tenant / multi-loja / provider (hardened Fase 2B):**
     - FKs compostas com coluna específica `(tenant_id, store_id, provider, order_id)` -> `public.orders(..., external_provider, id) ON DELETE SET NULL (order_id)` em `marketplace_settlement_entries` e `(tenant_id, store_id, provider, statement_id) ON DELETE SET NULL (statement_id)` em `marketplace_payout_batches` (jamais anula `tenant_id`, `store_id` ou `provider`), além de `ON DELETE RESTRICT` para faturas, lotes e pedidos auditados.
     - Auditoria `marketplace_financial_reconciliation_audits` efetivamente imutável: `service_role` restrito a `SELECT`, triggers `BEFORE UPDATE OR DELETE OR TRUNCATE` bloqueando mutações inclusive pelo owner, e `INSERT` exclusivo via `reconcile_external_order_financials`.
     - Comprovação documental estrita: `confirmed_payout_cents` só avança para `'settled'` mediante registro persistido em `marketplace_settlement_statements` e lote `'transferred'` em `marketplace_payout_batches` com mesmo `tenant_id`, `store_id`, `provider` e `currency`.
     - RLS habilitada restrita a membros do tenant/loja com permissão financeira e `service_role`.
   - **Índices e unicidade idempotente:**
     - `UNIQUE (tenant_id, store_id, provider, statement_ref, line_hash)` (impede duplicidade ao reimportar a mesma fatura XLSX/CSV).
     - `INDEX idx_mse_order_lookup (tenant_id, store_id, provider, external_order_id)`.

3. **Estratégia de atualização idempotente de pedidos existentes:**
   - Criar RPC dedicada `reconcile_external_order_financials(...)` (`SECURITY DEFINER`, `pg_advisory_xact_lock`, sem tocar `operational_status`, `order_items`, `inventory` ou `cash_sessions`).
   - Precedência estrita por fonte: `official_statement_import` / `official_financial_api` > `official_order_api` > `internally_calculated`; reentrega de webhook ou nova leitura de `order/detail` nunca sobrescreve um valor já confirmado por extrato oficial e nunca regride `settled` para `pending_settlement`.
   - Atualização de pedidos históricos somente sob execução explícita e auditada (backfill controlado via API oficial quando autorizado, sem disparo automático na migration).

4. **Estratégia de rollback não destrutivo (Fase 2B — preserva dados sem `DROP` automático):**
   - **Passo 1 (reversão segura de código):** Reverter a versão da API (desativando chamadas à RPC `reconcile_external_order_financials` e omitindo novos campos no payload de `import_external_marketplace_order`). Como todas as novas colunas em `orders` e `integration_external_orders` são anuláveis e não alteram `subtotal_cents`, `delivery_fee_cents`, `discount_cents`, `total_cents` ou `customer_paid_cents`, a API anterior continua operando normalmente sem perda de lançamentos ou distorção de DRE/Caixa.
   - **Passo 2 (script compensatório em banco, sem perda de lançamentos):** Caso seja necessário bloquear novas conciliações sem apagar histórico já gravado, executar `REVOKE ALL ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) FROM service_role;` e, se aplicável, restaurar a versão anterior de `import_external_marketplace_order`. **Nunca** executar `DROP TABLE` ou `DROP COLUMN` automaticamente após a migration #31 receber lançamentos reais; remoções estruturais exigem backup lógico prévio, exportação auditável e janela dedicada.
   - **Passo 3 (pré-checks e backup antes de eventual promoção ao DEV):** Gerar backup lógico somente-leitura pré-migration #31 (`scripts/backup-dev-snapshot.cjs`), validar 30 migrations via `node scripts/migration-gate.cjs --target=dev`, rodar o teste isolado `node scripts/postgis/verify-mvp10-4-financial-migration.cjs` em PostgreSQL descartável, e somente então promover `20261116030040_mvp10_4_official_financial_reconciliation.sql` após aprovação explícita.



