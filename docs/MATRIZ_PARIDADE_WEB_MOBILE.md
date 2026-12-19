# Matriz de Paridade Web × Mobile (Merchant)
> **18/12/2026 — Encerramento no DEV do MVP-20 + MVP-22 e MVP-20B + MVP-22B (`main@a465728` · PR #97 integrada · DEV `73/73`):** Áreas `/deliveries/drivers` e `/deliveries/remuneration` publicadas em `https://pedehub.vercel.app` (`dpl_BfbUEXoB4coEZyGhDhSdSfZXJEQh`) e `apps/driver-mobile` publicado em `https://pedehub-entregador.vercel.app` (`dpl_7y8sBoVQtaJdoT1iGvTWBR4LG9Fv`) e no APK DEV `pedehub-entregador-dev-main-a4657284-fcm-map-rotated.apk` (SHA-256 `A462E71A72252697D0695AE4C58002C3AE7FFC2DED8AE60B1D3547E010DE665B`), com **aprovação funcional no DEV confirmada pelo proprietário**. Gestor Android R3 (`apps/merchant-mobile`) preservado intacto. [MVP-20+22](MVP20_MVP22_LOGISTICA_ENTREGADOR.md) · [MVP-20B+22B](MVP20B_MVP22B_GESTAO_ENTREGADORES_E_GANHOS.md).
> **18/12/2026 — MVP-20B + MVP-22B (histórico pré-merge · `feat/mvp20b-22b-delivery-ux-driver-management` sobre `main@3dccec1` · DEV `72/72`):** Adicionadas áreas `/deliveries/drivers` e `/deliveries/remuneration` no Merchant Web (bloqueadas para `driver`); `apps/driver-mobile` (Android + Web) reformulado em 4 abas (`Início`, `Entregas`, `Ganhos`, `Perfil`) com `DriverRouteMap` (`maplibre-gl`) e permissões contextuais automáticas. Gestor Android R3 (`apps/merchant-mobile`) preservado intacto. [Detalhes](MVP20B_MVP22B_GESTAO_ENTREGADORES_E_GANHOS.md).
> **18/12/2026 — MVP-20 + MVP-22 (Integrado em `main@3dccec1` · DEV `72/72`):** Fundação logística e `apps/driver-mobile` integrados (PR #95 + PR #96), migration `#72` aplicada e API publicada; homologação física pendente. [Detalhes](MVP20_MVP22_LOGISTICA_ENTREGADOR.md).
> **16/12/2026 — MVP-14B (Implementação local · `feat/mvp14b-android-bluetooth-printing` sobre `main@e3792cf0` · DEV `70/70`):** Impressão Bluetooth ESC/POS no Gestor Android (`bluetooth_classic`, `PrintForegroundService`, `PrintAgentVault`, UI em 3 abas em `/printing`) e gestão/resolução de indeterminados em `/settings/printing` implementadas e validadas localmente; pendente de integração, migration `#71`, publicação e homologação física.
> **16/12/2026 — MVP-21B.1 (Encerramento definitivo):** Homologação física/funcional do MVP-21B confirmada em **80/80** (incluindo C09 e C10) e **3/3** refinamentos de UX aprovados na branch `fix/mvp21b1-mobile-ux-polish` (sobre `main@e31e6fc`, Self-Hosted DEV `70/70`, APK DEV `com.pedehub.gestor.dev` SHA-256 `406B47056A0C96831F32518C9DBF0CF0112AD4D16D6D7847A626C1F71BC39367`, commit `0787a6304783d602991ce50701a77f49e403f632`). Navegação inferior em 5 colunas simétricas, tela **Mais** agrupada sem duplicação do Cardápio, abertura direta de produto/combo/pizza pela lista unificada e Gestor de Pedidos em 4 abas (`Novos`, `Em andamento`, `Em entrega`, `Histórico`) com paginação por cursor preservada. Próximo incremento: **MVP-14B — Impressão Bluetooth ESC/POS**.
> 14/12/2026 - MVP-21B residual: PR #75 segue Draft. Main f4ee2f93644e7f638e9be2e607247dfae4dc6386; Self-Hosted DEV em 67/67; duas migrations 21B pendentes. A branch contem 69 migrations locais e a regressao confirma upgrade 67->69 contra instalacao limpa. A jornada completa do novo Owner permanece pre-piloto.
> Baseline da paridade: main f4ee2f93644e7f638e9be2e607247dfae4dc6386 (MVP-18D). Os recursos MVP-21B indicados como implementados localmente continuam sujeitos a revisao/integracao, publicacao coordenada e homologacao; isso nao equivale a disponibilidade no DEV.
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
| Listar pedidos (ativos/todos) | Kanban (até 100 ativos) | `GET /orders?limit&offset&status&fulfillment&search&active` | `ORDERS_VIEW` | parcial: janela de 30 | **parcial**: cursor por data e ID, limite de segurança de 10.000 | Cursor validado em PostgREST descartável; homologação física pendente; leitura não é snapshot | P0 | 21B |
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
| Pedido mínimo / preparo | Formulário da unidade | `PATCH /stores/:id` e checkout | **implementação local em validação** | As duas migrations MVP-21B são as únicas pendentes no DEV 67/67; upgrade 67→69 validado isoladamente. Publicação coordenada e checkout físico continuam pendentes |
| Áreas de entrega | MapLibre/Terra Draw | `GET/POST/PATCH /delivery-areas`, `GET/PUT …/mode`, `POST …/test-point` | **implementada localmente** | Editor SVG touch-first sem WebGL; `expectedVersion` + `Idempotency-Key`; modos `LEGACY`/`SHADOW` apenas |

## 5. Demais módulos (paridade completa planejada)

| Módulo | Funcionalidade | Rota Web | Endpoint(s) e Contrato | Permissão / Entitlement | Mobile | Lacuna identificada | Prior. | MVP | Critério de aceite |
|---|---|---|---|---|---|---|---|---|---|
| PDV / Caixa | Venda balcão, abertura/fechamento de caixa, pagamentos presenciais | `/pos`, `/cash`, `/payments` | `pos` (9), `cash` (8), `payments` (4) | `POS_*`, `CASH_*` / `pos`, `orders` | ausente | Sem telas de PDV e caixa no app | P0 | 21C | Abrir/fechar caixa, lançar venda balcão e registrar pagamento no celular |
| KDS | Fila de cozinha e avanço de etapas | `/kds` | `kds` (3) | `KDS_VIEW` / `orders` | ausente | Sem modo tela de cozinha dedicado | P1 | 21C | Exibir fila por etapa e concluir preparo com alvos grandes |
| Equipe | Convites, papéis e membros da unidade | `/settings/team` | `team` (6) | `TEAM_MANAGE` / `core` | ausente | Sem gestão de membros/papéis no app | P0 | 21C | Convidar, alterar papel e revogar acesso pelo celular |
| Entregadores | Cadastro e operação de entregas | `/deliveries` | `deliveries` (7) | `DELIVERIES_*` / `delivery` | parcial (atribuição no pedido) | Sem gestão de frota/entregadores | P1 | 21C | Listar, cadastrar e atribuir entregadores com histórico |
| Marketplaces | Conexão 99Food/iFood, mapeamento SKU, eventos | `/integrations`, `/integrations/99food`, `/integrations/mappings`, `/integrations/events` | `integrations` (21), `finance/marketplaces/99food` (13) | `INTEGRATIONS_MANAGE` / `integrations` | parcial (pedidos exibidos + filtro `source`) | Sem onboarding/mapeamento SKU no app | P1 | 21C+ | Vincular loja, mapear itens e diagnosticar eventos pelo app |
| Estoque / Receitas / CMV | Insumos, fichas técnicas e baixas | `/inventory` | `inventory` (11) | `INVENTORY_*` / `inventory` | ausente | Sem controle de estoque e CMV | P2 | pós-21C | Consultar saldo, ajustar estoque e vincular receita |
| Financeiro e DRE | Contas, fluxo de caixa, pagar/receber, DRE, conciliação | `/finance`, `/finance/dre`, `/finance/payables`, `/finance/receivables`, `/finance/reconciliation/*` | `finance` (49) | `FINANCE_*` / `finance` | ausente | Sem módulos financeiros completos | P2 | pós-21C | Consultar DRE/fluxo e conciliar repasses respeitando gates |
| Marketing / CRM / Promoções | Cupons, fidelidade, segmentos e clientes | `/marketing`, `/marketing/coupons`, `/marketing/loyalty`, `/marketing/segments`, `/customers` | `marketing` (17), `customers` (2) | `MARKETING_*`, `CUSTOMERS_VIEW` / `crm_loyalty` | ausente (conversão parcial em `/catalog/conversion`) | Sem cupons, fidelidade e base de clientes | P2 | pós-21C | Criar cupons, campanhas e consultar histórico de clientes |
| Relatórios | Indicadores comerciais (Vendas) | `/dashboard` | `GET /orders/dashboard` | `ORDERS_VIEW` + `STORE_SETTINGS_MANAGE` | **implementada localmente** (aba Vendas) | Relatórios gerenciais avançados no Web | P1 | 21B / pós-21C | Exibir métricas reais autorizadas por período sem dados fictícios |
| Plano e assinatura | Consulta de plano, entitlements e cobrança SaaS | `/settings/billing` | `GET /entitlements`, `onboarding` (2) | `TENANT_MANAGE` | parcial (leitura de entitlements) | Sem contratação/troca de plano no app | P0 | 21C | Contratar e gerenciar assinatura sem depender de PC |
| Pix online | Onboarding Mercado Pago e split | `/integrations/mercadopago/callback` | `payments/online` (18) | `FINANCE_MANAGE` / gate financeiro | ausente | Depende de gate financeiro comercial | P1 | 15 / 13D | Conectar conta MP e validar cobrança após liberação |
| Suporte | Chamados e consentimento de assistência | `/support`, `/support/[ticketId]`, `/support/assistance` | `support` (8) | `SUPPORT_*` | ausente | Sem abertura/resposta de chamados no app | P1 | 21C | Abrir chamado, acompanhar resposta e aprovar assistência |
| Onboarding / Cadastro | Signup, confirmação e setup inicial | `/signup`, `/resend-confirmation`, `/onboarding` | `onboarding` (2) | público / autenticado | ausente | Novo Owner ainda cria conta/onboarding no Web | P0 | 21C | Cadastro → empresa → unidade → configuração 100% mobile |
| Notificações | Alertas operacionais, preferências e FCM | — (push/toast Web) | `notifications` (12), `notifications/native` (6) | autenticado | implementada | Isolamento físico entre unidades pendente pré-piloto | P0 | 21A | Receber alerta, som/vibração e abrir pedido correspondente |
| Impressão | Fila Print Agent e impressão térmica | `/settings/printing` | `printing` (16), `print-agent` (7) | `PRINTING_VIEW`, `PRINTING_PRINT` | parcial (fila/enfileirar) | Impressão direta Bluetooth ESC/POS Android | P0 | 21A / 14B | Imprimir cupom via Bluetooth sem depender de Windows |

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
