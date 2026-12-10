# Matriz de Paridade Web × Mobile (Merchant)

> Documento permanente. Criado no MVP-21B (inventário inicial). Última revisão: 2026-12-10.
> Baseline: `main` `e504e6b` (árvore `2f1997e`). Branch: `feat/mvp21b-mobile-first-catalog-and-store-management`.

**Legenda de status:** `implementada` · `parcial` · `ausente` · `planejada` · `n/a` · `dependente`.
Presença de tipo, rota ou coluna **não** equivale a funcionalidade operacional; a coluna "Evidência" só cita testes ou código efetivamente exercido.

> [!IMPORTANT]
> Esta é a **primeira revisão** do inventário. Os módulos abaixo estão detalhados por endpoint quando
> verificados diretamente nos controllers (Pedidos, Catálogo, Lojas, Horários, Áreas de entrega, Tenant). Os demais
> módulos estão no nível de controller (quantidade de endpoints extraída do código) e precisam de detalhamento por
> endpoint/permissão/entitlement antes de seu MVP responsável. Nenhuma linha foi marcada como "implementada"
> sem verificação no código do Mobile.

## 1. Mobile hoje (`apps/merchant-mobile`, baseline MVP-21A)

Rotas: `/` (início), `/orders`, `/orders/:id`, `/alerts`, `/account`, impressão (`/printing`), preferências de alerta, seletor de tenant/unidade, recuperação de senha.
Nativo: FCM, Android Keystore, PKCE, notificações, Print Agent Windows (via API).
Ausente: catálogo (qualquer escrita), configurações de loja, imagens (câmera/galeria), áreas de entrega, vendas.

## 2. Pedidos

| Funcionalidade | Web | Endpoint | Permissão | Mobile (baseline) | Mobile (MVP-21B local) | Lacuna / Observação | Prior. | MVP |
|---|---|---|---|---|---|---|---|---|
| Listar pedidos (ativos/todos) | Kanban (até 100 ativos) | `GET /orders?limit&offset&status&fulfillment&search&active` | `ORDERS_VIEW` | parcial: janela de 30 | **parcial→implementada localmente**: carga completa dos ativos (páginas de 100, máx. 500) | Homologação física pendente | P0 | 21B |
| Filtro por origem/canal | Não há filtro no Web | `GET /orders?source=` (**novo, retrocompatível**) | `ORDERS_VIEW` | ausente | implementada localmente (servidor, antes da paginação) | Valores: `storefront,pos,ifood,99food,marketplace` | P0 | 21B |
| Detalhe do pedido | sim | `GET /orders/:id` | `ORDERS_VIEW` | implementada | — | — | P0 | 21A |
| Transição de status | sim | `PATCH`/`POST /orders/:id/status` | `ORDERS_UPDATE_STATUS` | implementada | — | Regras via contrato `getNextOrderStatus` | P0 | 21A |
| Cancelamento | sim | `POST /orders/:id/cancel` | `ORDERS_CANCEL` | implementada | — | — | P0 | 21A |
| Responsabilidade logística | sim | `POST /orders/:id/delivery-ownership` | `ORDERS_UPDATE_STATUS` | implementada | — | — | P0 | 21A |
| Atribuição de entregador | sim | `POST /deliveries/orders/:id/assign` | entregas | implementada | — | — | P1 | 21A |
| Impressão | sim | `POST /printing/orders/:id/enqueue` | printing | implementada | — | Depende do Print Agent Windows | P1 | 21A |
| Configurações de pedido | sim | `GET/PUT /orders/settings` | `STORE_SETTINGS_MANAGE` | ausente | **implementada localmente** | Somente flags de modalidade e pagamento (Pix manual) | P0 | 21B |
| Zonas nominais | sim | `GET/POST/PUT /orders/delivery-zones` | `STORE_SETTINGS_MANAGE` | ausente | **implementada localmente** | CRUD completo com taxas em centavos | P0 | 21B |
| Dashboard comercial | sim | `GET /orders/dashboard` | `ORDERS_VIEW`+`STORE_SETTINGS_MANAGE` | implementada (início) | — | — | P1 | 21A |

## 3. Catálogo (controllers: `catalog` 38, `combos` 15, `pizzas` 12, `labels` 5, `showcases` 7)

Estado Mobile: **implementada localmente no MVP-21B** em `src/catalog/` e `src/catalog-advanced/` (com 18 testes unitários de lógica pura + E2E). Pendência: homologação física no DEV.

| Funcionalidade | Endpoint(s) verificados no controller | Permissão alvo | Mobile | Critério de aceite |
|---|---|---|---|---|
| Visão unificada | `GET /catalog/unified`, `GET /catalog/categories/overview` | `CATALOG_VIEW` | **implementada localmente** | Lista paginada com busca/filtro, skeleton, revalidação silenciosa |
| Categorias | `GET/POST /catalog/categories`, `GET/PUT /catalog/categories/:id` | `CATALOG_CREATE/UPDATE` | **implementada localmente** | CRUD e ordenação |
| Produtos | `GET/POST /catalog/products`, `GET/PUT /catalog/products/:id`, `GET /catalog/creation-context` | `CATALOG_CREATE/UPDATE` | **implementada localmente** | Criar/editar; modos de venda |
| Modo de venda | `PUT /catalog/products/:id/sales-mode` | `CATALOG_UPDATE` | **implementada localmente** | — |
| Duplicação | `POST /catalog/products/:id/duplicate` | `CATALOG_CREATE` | **implementada localmente** | — |
| Readiness/Publicação | `GET /catalog/products/:id/readiness`, `POST …/publish` | `CATALOG_UPDATE` | **implementada localmente** | Publicar só com readiness OK |
| Variações | `GET/POST /catalog/products/:id/variants`, `PUT /catalog/variants/:id`, `PUT …/variants/:variantId/availability` | `CATALOG_UPDATE`, `CATALOG_STORE_COMMERCIAL_MANAGE` | **implementada localmente** | Preço/disponibilidade por unidade |
| Preço | `POST /catalog/products/:id/price` | `CATALOG_COMMERCIAL_MANAGE` | **implementada localmente** | — |
| Grupos de complementos | `GET/POST/PUT /catalog/modifier-groups…`, opções, vínculo/desvínculo em produto | `CATALOG_MANAGE_MODIFIERS` | **implementada localmente** | Aviso de impacto em grupo compartilhado |
| Imagem de produto | `GET/POST/DELETE /catalog/products/:id/image` (multipart `image`, 5 MB) | `CATALOG_UPDATE` | **implementada localmente** | Cliente multipart + câmera/galeria + preview |
| Combos | `catalog/combos` (15 endpoints, imagem própria) | combos | **implementada localmente** | Regras avançadas, agendamento, simulação, 409 |
| Pizzas/sabores | `catalog/pizzas` (12 endpoints, imagem própria) | pizzas | **implementada localmente** | Matriz tamanho × sabor adaptativa (mobile/tablet) |
| Etiquetas / Vitrines | `catalog/labels`, `catalog/showcases` | catálogo | **implementada localmente** | — |
| Manutenção de imagens órfãs | `GET/POST /catalog/image-cleanup…` | privilegiada | n/a (não expor no Mobile) | Ciclo automático preservado |
| Conversão (catálogo) | `/conversion` (7) | conversão | **implementada localmente** | Overview, criação/edição e toggle por unidade |

## 4. Configurações da loja

| Funcionalidade | Web | Endpoint | Mobile | Lacuna |
|---|---|---|---|---|
| Empresa | sim | `GET/PATCH /tenants/current` | **implementada localmente** | Edição com `expectedUpdatedAt` |
| Unidades | sim | `GET/POST /stores`, `GET/PATCH /stores/:storeId` | **implementada localmente** | Edição, endereço, criação (`STORE_CREATE`) e seletor no topo |
| Branding do cardápio | sim | `GET/PATCH /stores/:id/branding`, `POST/DELETE …/assets/:slot` | **implementada localmente** | Cores, textos, upload logo/capa + QR Code SVG |
| Horários | sim | `GET/PUT /operating-hours`, `PUT /operating-hours/schedule`, `GET/PUT …/status` | **implementada localmente** | Grade semanal, overnight e abertura/fechamento manual |
| Entrega/retirada/pagamentos | sim | `GET/PUT /orders/settings` | **implementada localmente** | Pix manual ≠ Pix online |
| Pedido mínimo / prazo | `storeSettingsSchema` possui `minOrderAmount`/`defaultPrepTimeMinutes`, mas `updateStoreInputSchema` **não** os expõe e nenhuma camada os consome no checkout | — | **bloqueio de contrato** | Decisão de produto necessária antes de estender API/checkout |
| Áreas de entrega | MapLibre/Terra Draw | `GET/POST/PATCH /delivery-areas`, `GET/PUT …/mode`, `POST …/test-point` | **implementada localmente** | Editor SVG touch-first sem WebGL; `expectedVersion` + `Idempotency-Key`; modos `LEGACY`/`SHADOW` apenas |

## 5. Demais módulos (nível controller)

| Módulo | Controllers (endpoints) | Mobile | MVP alvo |
|---|---|---|---|
| PDV / Caixa | `pos` (9), `cash` (8), `payments` (4) | ausente | 21C |
| KDS | `kds` (3) | ausente | 21C |
| Equipe | `team` (6) | ausente | 21C |
| Entregadores | `deliveries` (7) | parcial (atribuição) | 21C |
| Marketplaces | `integrations` (21), `finance/marketplaces/99food` (13) | parcial (pedidos exibidos) | 21C+ |
| Estoque/receitas/CMV | `inventory` (11) | ausente | pós-21C |
| Financeiro | `finance` (49) | ausente | pós-21C |
| Marketing / CRM / Promoções | `marketing` (17), `customers` (2) | ausente (planejada) | pós-21C |
| Relatórios e DRE | `finance` (49), `orders/dashboard` (1) | parcial (Vendas = dashboard resumido) | pós-21C |
| Plano e assinatura | `entitlements` (1), `onboarding` (2) | parcial (leitura de entitlements) | 21C |
| Pix online | `payments/online` (18) | ausente | 15/13D (gate financeiro) |
| Suporte | `support` (8) | ausente | 21C |
| Onboarding | `onboarding` (2) | ausente | 21C |
| Notificações | `notifications` (12), `notifications/native` (6) | implementada | 21A |
| Impressão | `printing` (16), `print-agent` (7) | parcial (fila/enfileirar) | 21A / 14B |

## 6. Jornada do novo Owner (dependências de computador)

| Etapa | Web | Mobile (pós-MVP-21B local) | Dependência de PC | MVP |
|---|---|---|---|---|
| Cadastro / confirmação de e-mail | sim | ausente | sim | 21C |
| Empresa e unidade | sim | **implementada localmente** (edição + criação `STORE_CREATE`) | apenas onboarding inicial | 21B / 21C |
| Plano / assinatura | sim | ausente | sim | 21C |
| Horários | sim | **implementada localmente** (grade, overnight, abertura/fechamento) | **não** | 21B |
| Entrega/pagamento | sim | **implementada localmente** (zonas, áreas SVG, Pix manual) | **não** | 21B |
| Catálogo inicial | sim | **implementada localmente** (simples, combos, pizzas, imagens) | **não** | 21B |
| Impressão | sim | parcial (fila/reimpressão via API) | sim (Print Agent Windows) | 14B (Bluetooth ESC/POS) |
| Publicação / link / QR | sim | **implementada localmente** (link, share e QR Code SVG) | **não** | 21B |
| Primeiro pedido | sim | implementada (recebimento, aceite e despacho) | **não** | 21A / 21B |

## 7. Critério comercial definitivo (pré-piloto)

- Antes do piloto comercial, executar homologação ponta a ponta com um **Owner recém-cadastrado operando exclusivamente pelo aplicativo Android**, comprovando configuração completa do estabelecimento e operação cotidiana sem utilizar o Merchant Web. A aprovação isolada de módulos não substitui essa validação de autonomia completa.

## 8. Divergências documentação × código

- Documentos históricos citam Kanban Web com 100 ativos; o Mobile usava 30 (corrigido localmente, ver MVP-21B doc).
- O contrato `/orders` não possuía filtro de origem até este MVP (agora `source`).
