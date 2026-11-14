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
1. **Autenticação OAuth 2.0 (`client_credentials` + vínculo de loja):**
   - Exige `Client ID` e `Client Secret` emitidos pela 99Food para o parceiro integrador, além da autorização explícita do lojista no portal da loja para vincular o `external_store_id`.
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

