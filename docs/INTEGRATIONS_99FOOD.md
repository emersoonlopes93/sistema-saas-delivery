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


