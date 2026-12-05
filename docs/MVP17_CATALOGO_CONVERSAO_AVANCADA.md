# MVP-17 — Catálogo e Conversão Avançada

> **04/12/2026 — MVP-17.1, correções de homologação:** baseline confirmada em `main@4a05e985` (PR #60). Conforme homologação informada pelo responsável, o **MVP-17 está publicado integralmente no DEV (56/56)**, com homologação humana parcial **14/28**. O **MVP-17.1 está implementado localmente**, com migration **#57 ainda não aplicada remotamente**; push/Draft PR e homologação final são registrados em [MVP17D1_HOMOLOGACAO_CATALOGO_UX.md](MVP17D1_HOMOLOGACAO_CATALOGO_UX.md). Inclui contrato enriquecido da listagem, editor de combos em quatro etapas, componentes independentes, preço único explícito, duplicação segura, disponibilidade inicial para tenant com uma unidade e vitrines sem cortes/preços coerentes. Este registro prevalece sobre os estados históricos anteriores. Merge, banco remoto, deploy e ativação continuam gates independentes.


> **Estado:** **implementado e validado localmente na branch `feat/mvp17-catalog-conversion`** (`56` migrations locais · baseline remoto em Cloud DEV `zuysaglsyixtxszmrlex` preservado em `55/55`; base `main@31ef2a64`, árvore `2039fd4c`, último SHA funcional homologado `ba3365fd`).
> **Atenção:** este documento descreve **código implementado e validado em ambiente local descartável**. Não significa banco implantado no DEV/Produção, aplicação publicada, homologação humana/externa ou ativação comercial. Os 4 gates do `AGENTS.md` seguem independentes e pendentes de autorização explícita.

## 1. Fase 1 — Inventário confirmado

### 1.1 Migrations (divergência 56 × 55 esclarecida)
- `supabase/migrations/` contém **56 entradas**: 51 arquivos `AAAAMMDDHHMMSS_*.sql`, 4 legados `0000N_*.sql` e o diretório `proposals/` (não é migration).
- **55 migrations versionadas** = 51 + 4. Não há versões duplicadas. O gate (`scripts/migration-gate.cjs`) filtra `*.sql` e usa `/^([0-9]+)_(.*)\.sql$/`; ignora diretórios. **Não há migration pendente nem inconsistência.**
- Próxima migration do MVP-17: versão `> 20261202140000` (a #56).
- Verificação feita apenas localmente; o banco remoto não foi consultado.

### 1.2 Lacunas confirmadas
`git grep` por `combo|upsell|cross-sell|showcase|vitrine` só encontra nomes de fixtures/textos (ex.: “Combo Especial”, “Vitrine pública” como rótulo de branding). **Não existem** motor de combos, vitrines comerciais, etiquetas, regras de upsell/cross-sell, nem telemetria de conversão.

### 1.3 Reutilizado (não duplicar)
| Capacidade | Onde existe |
|---|---|
| Produtos/variantes/categorias/complementos | `catalog_products`, `catalog_variants`, `catalog_categories`, `catalog_modifier_groups/options`, `catalog_product_groups` |
| Disponibilidade e preço por loja | `catalog_store_variants (available, price_override_cents)` |
| Preço de complementos (grátis/pagos) | `calculateCatalogPrice` (`catalog-pricing.ts`) |
| Publicação atômica de produto + imagem | RPC `publish_catalog_product_atomic` e `catalog_products.image_path` |
| Fuso da loja | `stores.settings->>'timezone'` (padrão `America/Sao_Paulo`) |
| Checkout | `OrdersService.createPublicOrder` + RPC `create_public_order` (versão atual na migration #54) |
| Cupons/cashback/pontos | `coupon-engine.ts`, tabelas de marketing, RPC de pedido |
| Estoque | `apply_order_inventory_consumption` / `reverse_order_inventory_consumption` |
| RBAC/entitlements | `Permissions.CATALOG_*`, `@RequireModule('catalog')`, `EntitlementsGuard` |

### 1.4 Achado crítico sobre o checkout
`create_public_order` **não recalcula preços**: o serviço NestJS monta os snapshots (`unitPriceCents`, `extrasCents`, `totalCents`) e a RPC só valida a aritmética. Para combos isso é insuficiente (o requisito exige revalidação na fronteira transacional). Decisão em §2.4.

### 1.5 Frontend — auditoria dos fluxos do cardápio
- `/catalog/products/new` e `/catalog/products/[id]/edit` são **páginas dedicadas** → serão convertidas em modais (rotas legadas mantidas como redirecionamento/abertura do modal).
- `catalog-view.tsx` e `management.tsx` já usam `ModalForm` (categorias, complementos) → reutilizar.
- Storefront: `storefront.tsx` (43 KB) e `checkout-panel.tsx` (61 KB) concentram vitrine/carrinho/checkout; serão estendidos sem redesign.

## 2. Modelo de dados definitivo (migration #56 aditiva)

### 2.1 Princípio
**Combo é uma especialização de produto**, não um catálogo paralelo: `catalog_products.product_kind IN ('simple','combo')` (default `'simple'`, backfill implícito). Um combo tem exatamente uma variante “Combo” em `catalog_variants` (carrega o preço base e preserva FKs de `order_items`, elegibilidade de cupom por produto/categoria, imagem, categoria e disponibilidade por loja via `catalog_store_variants`).

### 2.2 Tabelas novas (todas com `tenant_id`, FKs compostas `(tenant_id, id)`, RLS ligada, `REVOKE` de `anon/authenticated`, `GRANT` só a `service_role`)
| Tabela | Finalidade |
|---|---|
| `catalog_combo_definitions` | 1:1 com produto combo. `pricing_mode` (`fixed`, `fixed_plus_surcharges`, `sum_discount_fixed`, `sum_discount_percent`), `discount_value`, `published_version`, `draft_revision`, agendamento (`valid_from/until`, `days_of_week`, `time_start/end`), `published_snapshot jsonb`. |
| `catalog_combo_groups` | Grupos de escolha/componentes fixos: `kind` (`fixed`,`choice`), `min_quantity`, `max_quantity`, posição. |
| `catalog_combo_group_items` | Itens elegíveis: `component_product_id`, `component_variant_id`, `quantity`, `surcharge_cents`, `max_picks`, `is_default`, `modifiers_included`. Trigger bloqueia componente `combo` (sem aninhamento) e quantidade `<> 1` em grupos `choice`. |
| `catalog_combo_publications` | Histórico imutável (`version`, `snapshot jsonb`, `published_at`, `published_by`). |
| `catalog_showcases` | Vitrines: `kind` (`manual`,`featured`,`best_sellers`,`new_arrivals`,`combos`,`offers`,`recommended`,`custom`), `status` (`draft`,`active`,`paused`,`archived`), `max_items`, ordenação, agendamento, `label_id`. |
| `catalog_showcase_items` | Itens manuais (referência a produto; **nunca duplica produto**). |
| `catalog_showcase_stores` | Aplicabilidade por loja (vazio = nenhuma; explícito). |
| `catalog_labels` | Etiquetas comerciais reutilizáveis + `catalog_product_labels`. |
| `conversion_rules` (+ `conversion_rule_stores`) | Regras de upsell/cross-sell: gatilhos (produto/variante/categoria/conteúdo/valor do carrinho), alvo, `placement`, prioridade, agendamento. |
| `conversion_events` | Telemetria pseudônima (sem PII), deduplicada por `(tenant_id, store_id, session_hash, event_key)`, retenção por limpeza. |
| `conversion_order_attributions` | Atribuição derivada **no backend** de pedidos válidos (nunca de valores do navegador). |

`order_items` ganha colunas aditivas: `item_kind` (`'simple'|'combo'`, default `'simple'`), `combo_version`, `composition_snapshot jsonb`, `composition_hash`. Pedidos legados permanecem válidos.

### 2.3 Publicação, efeito imediato e precificação por unidade
- **Exigem nova publicação (`published_snapshot`):** grupos, componentes, limites (`min_quantity`/`max_quantity`/`max_picks`), modalidade de preço (`pricing_mode`), desconto (`discount_value`), acréscimos (`surcharge_cents`) e semântica de `modifiers_included`.
- **Efeito imediato:** pausa/arquivamento do combo, agendamento comercial, disponibilidade por loja (`catalog_store_variants`), preço base da variante do combo e override por loja, disponibilidade/preço/estado dos componentes e status/preço dos complementos.
- **Semântica de `modifiers_included`:** quando `true`, os preços dos complementos daquele componente são cobertos pelo combo (`extrasCents` cobrado = `0`, registrando `waivedCents` no snapshot); todos os limites estruturais (`min_quantity`, `max_quantity`, `max_per_option`, `active`) continuam sendo validados, evitando dupla cobrança e inclusão indevida.
- **Preço efetivo:** `fixed` e `fixed_plus_surcharges` usam `COALESCE(price_override_cents, price_cents)` da variante do combo; `sum_discount_fixed` e `sum_discount_percent` somam os preços efetivos na unidade dos componentes escolhidos mais acréscimos e aplicam o desconto (percentual truncado em centavos, piso `0`).
- **Disponibilidade:** combo só vende se a variante do combo estiver disponível na loja **e** os componentes ativos/disponíveis satisfizerem os grupos obrigatórios (`min_quantity`) e seus complementos obrigatórios.
- **Preço mínimo e economia (`combo_storefront_summary`):** ordenação ciente da modalidade sobre composições realmente válidas (considerando escolhas obrigatórias e menor custo de complementos obrigatórios); economia real exibida apenas quando `referenceCents > unitPrice`.
- **Configurações independentes:** picks repetidos do mesmo componente preservam seleções independentes de complementos e entradas próprias no snapshot.

### 2.4 Integridade transacional, compatibilidade entre versões, POS e marketplaces (P0)
- **Fonte autoritativa e paridade:** `resolve_combo_sale` (SQL) é a **única fonte autoritativa** de precificação e validação de combos; o TypeScript consulta essa função para cotação/pré-visualização, e `price_component_modifiers` mantém paridade exata com `calculateCatalogPrice` (`catalog-pricing.ts`), coberta por testes automatizados.
- **Locks determinísticos e proteção contra inserções fantasma (`lock_combo_rows` + triggers):** dentro de `create_public_order` (somente **após** a checagem e retorno de replays idempotentes), adquire em ordem hierárquica crescente: `catalog_combo_definitions` (`FOR SHARE`) → `catalog_products` → `catalog_categories` (`FOR SHARE`) → `pg_advisory_xact_lock_shared('mvp17_prod:...')` (serializa `INSERT/UPDATE/DELETE` em `catalog_product_groups`, `catalog_variants` e `catalog_store_variants`) → `catalog_modifier_groups` (`FOR SHARE`) → `pg_advisory_xact_lock_shared('mvp17_mgrp:...')` (serializa `INSERT/UPDATE/DELETE` em `catalog_modifier_options`) → `catalog_variants` → `catalog_store_variants` → `catalog_modifier_options` (`FOR SHARE`), prevenindo alterações concorrentes, inserções/exclusões fantasma e deadlocks evitáveis.
- **Integração cirúrgica na RPC (`resolve_combo_order_items`):** acoplada à `create_public_order` sem reescrever sua lógica de entrega/benefícios/fidelidade; valida versão publicada, agendamento no fuso da loja, cardinalidade, limites, disponibilidade e preços, gravando `item_kind`, `combo_version`, `composition_snapshot` e `composition_hash` imutáveis em `order_items`.
- **Rejeição de combo como item simples:** `resolve_combo_order_items` e a trigger `order_items_combo_guard` rejeitam qualquer item `simple` (ou payload sem composição) que aponte para `product_kind = 'combo'`.
- **Compatibilidade entre versões (API antiga x banco novo / rollback):** `catalog_products_combo_guard` impede `product_kind = 'combo'` com `status = 'active'` (APIs antigas só listam/vendem `status = 'active'`), `catalog_search_products` filtra `product_kind = 'simple'`, e `order_items_combo_guard` bloqueia gravação sem composição validada mesmo após criação de combos reais.
- **POS e marketplaces:** POS bloqueia venda de combos explicitamente enquanto não suportar composição; `integration_mappings_combo_guard` bloqueia associação (`integration_product_mappings`) de produto externo a combo (`combo_not_mappable`); pedidos legítimos recebidos de marketplaces com `external_item_id` apontando para combo são preservados automaticamente como itens **não associados** (`product_id = NULL`, `variant_id = NULL`, `is_unmapped = true`, `orders.has_unmapped_items = true`).
- **Autorização multi-loja:** `Permissions.CATALOG_COMMERCIAL_MANAGE` + `CommercialScopeService.assertTenantWide` (owner/admin ou vínculo ativo em todas as lojas ativas do tenant) para definições globais (combos, vitrines, etiquetas); `Permissions.CATALOG_STORE_COMMERCIAL_MANAGE` + `CommercialScopeService.assertStoreScope` para configurações exclusivas da unidade ativa.
- **Fingerprints legados:** pedidos simples/legados mantêm exatamente o mesmo `requestHash` e fluxo de replay.

### 2.5 Benefícios comerciais (política aprovada)
Desconto do combo já está incorporado ao preço comercial; cupons gerais usam a base elegível existente; cupons por produto/categoria avaliam o produto-combo vendido; componentes internos **não** geram desconto/cashback/pontos adicionais; nenhum ledger novo.

### 2.5.1 Estoque, leitores operacionais, recompra e bloqueio no PDV (Fase 3)
- **Estoque (`apply_order_inventory_consumption`):** para `item_kind = 'combo'`, expande exclusivamente `composition_snapshot->'components'` e respectivos `modifiers`, multiplicando pela quantidade do combo e aplicando as fichas técnicas existentes (`variant` e `modifier_option`); receitas eventualmente associadas ao produto/variante pai do combo nunca são consumidas. A reversão (`reverse_order_inventory_consumption`) lê exclusivamente `order_inventory_consumptions.snapshot_json` com idempotência.
- **Checkout (`OrdersService.createPublicOrder` + contratos):** `checkoutItemInputSchema` aceita itens simples legados (sem adicionar `itemKind`, preservando o hash exato) e itens `combo` validados via `CombosService.quote` + `resolve_combo_order_items`; combos enviados como item simples são rejeitados antes da RPC.
- **Leitores operacionais e financeiros:** `OrdersService` (`listAdmin`, `publicTracking`), `KdsService`, `PrintingService` (`renderEscPosDocument` em `escpos.ts`), `PaymentsService` e `ConsumerPortalService` (`listOrders`, `getOrderDetail`) expõem a composição de cada combo sem duplicar receita, descontos ou totais.
- **Favoritos e recompra (`ConsumerPortalService`):** `addFavorite` e `listFavorites` reconhecem combos publicados (`product_kind = 'combo'`, `catalog_combo_definitions.status = 'published'`, vendabilidade via `combo_storefront_summary`); `rebuyOrder` reconstrói os picks pelo snapshot histórico e revalida integralmente contra `getPublicDetail` e `resolve_combo_sale`, nunca reutilizando preços antigos e nunca substituindo componentes silenciosamente (`reconfigurable: true` quando alterado; `reconfigurable: false` quando indisponível).
- **PDV (`PosService`):** `buildPricedSnapshots` rejeita explicitamente itens `combo` em cotação e venda (`BadRequestException`), mantendo a barreira de banco em `order_items_combo_guard`.

### 2.6 Telemetria e métricas — definições formais (Fase 4)
- **Sessão e janela de atribuição:** identificador pseudônimo de navegação (`sessionHash`, janela de 30 min de inatividade) e token pseudônimo de atribuição *last-touch* de até 24 h no navegador (`localStorage`/cookie próprio sem PII), vinculados à loja.
- **Dedupe:** chave `event_key` (tipo + sessão + alvo + janela) única por `(tenant_id, store_id, session_hash, event_key)`.
- **Métricas corrigidas:**
  - **Conversão** = sessões distintas com pelo menos um pedido confirmado / sessões elegíveis;
  - **Abandono de carrinho** = sessões com carrinho sem pedido confirmado / sessões com carrinho;
  - **Abandono de checkout** = sessões com checkout iniciado sem confirmação / sessões com checkout iniciado;
  - **Pedidos por sessão** = quantidade de pedidos confirmados / sessões elegíveis.
- **Fechamento de janelas:** apenas sessões cuja janela de inatividade já encerrou são contabilizadas como abandonadas.
- **Atribuição por item e valores reais:** receita atribuída por item comprado (invariante `UNIQUE (tenant_id, order_item_id)`, nunca dupla contabilização entre regras), validando aceite, contexto, loja e item correspondente via `record_order_conversion_attribution`, derivada exclusivamente das colunas reais de `orders`/`order_items` e `payment_charges.refunded_cents` (tratando descontos proporcionais em `orders.discount_cents`, cancelamentos e estornos totais/parciais).
- **Receita atribuída ≠ incremental:** a central (`conversion_store_overview`) rotula como “atribuída”; não afirma causalidade sem experimentação controlada.
- **Proteção:** rate limit por IP+loja (`PublicConversionRateGuard`: 60 req/min em `/events`, 120 req/min em `/recommendations`), lote máximo de 25 eventos, esquema `.strict()`, rejeição de `order_confirmed` público, zero PII; falha de telemetria nunca bloqueia compra (`recordOrderAttributionSafe` isolado fora do `requestHash`); retenção de 90 dias via `cleanup_old_conversion_events`.
- **Implementação Fase 4:** Seção 10 da migration #56 (`conversion_rules`, `conversion_rule_stores`, `conversion_events`, `conversion_order_attributions`, 6 RPCs), contratos em `packages/contracts/src/conversion.ts`, `ConversionModule` (`/conversion/*` e `/public/menu/:tenantSlug/:storeSlug/conversion/*`), recomendações determinísticas + co-compra real (`>= 2` pedidos válidos), incentivos factuais de carrinho e integração isolada em `OrdersService`.

## 3. Limitações documentadas (decididas na Fase 1)
- Conversão automática de produto avulso em combo **fica fora** do incremento (não há garantia de equivalência com preservação integral das escolhas).
- Pizzas meio a meio, A/B, sincronização de combos com marketplaces e IA generativa: fora de escopo.

## 4. Plano de fases
1. ✅ Auditoria, lacunas e modelo (este documento).
2. ✅ Migration #56, contratos e backend de combos/vitrines/etiquetas (`ccfd8c78`).
3. ✅ Checkout, snapshots, estoque, locks fantasma, KDS, impressão, histórico, recompra e bloqueio PDV (`84f3995b`).
4. ✅ Recomendações, upsell/cross-sell, conversão no carrinho, telemetria pseudônima, atribuição e indicadores (`b91a8c1d`).
5. ✅ Merchant Web (modais em todo o catálogo, `/catalog/combos`, `/catalog/showcases`, etiquetas, `/marketing/conversion`, leitores em Pedidos/KDS — `9d49877d`) e Storefront (vitrines, etiquetas, configurador de combos com cotação ao vivo, recomendações/incentivos com consentimento explícito, telemetria fail-safe, rastreio público e recompra de combo).
6. ✅ Testes consolidados, validação em PostgreSQL 17.11 descartável (instalação limpa `0 → 56`, upgrade `#55 → #56` e regressões `#54`/`#55`), integração na CI e documentação oficial.

## 5. Migration #56 — Metadados, compatibilidade e segurança

- **Arquivo:** `supabase/migrations/20261203120000_mvp17_catalog_combos_showcases.sql`
- **Formato e integridade:** **147.574 bytes**, terminação **LF** exclusiva (`2.922` quebras LF, `0` CRLF), SHA-256 `741b644d9403ac8d8c8f71b439fef38c71cf5ba8667aa82b6877f50e447b540e`.
- **Compatibilidade parcial:** a API nova não é integralmente compatível com o schema #55; é obrigatório coordenar migration e deploy. Os padrões legados preservam pedidos e replays existentes.
  - Novas colunas em `catalog_products` (`product_kind`, `published_snapshot` via `catalog_combo_definitions`) e `order_items` (`item_kind`, `combo_version`, `composition_snapshot`, `composition_hash`) possuem valores padrão legados (`'simple'`), preservando integralmente pedidos e replays anteriores.
  - **13 novas tabelas** criadas com isolamento por `tenant_id`, FKs compostas, **RLS habilitada**, `REVOKE ALL` para `PUBLIC`/`anon`/`authenticated` e `GRANT ALL` restrito a `service_role`: `catalog_combo_definitions`, `catalog_combo_groups`, `catalog_combo_group_items`, `catalog_combo_publications`, `catalog_showcases`, `catalog_showcase_items`, `catalog_showcase_stores`, `catalog_labels`, `catalog_product_labels`, `conversion_rules`, `conversion_rule_stores`, `conversion_events`, `conversion_order_attributions`.
  - Triggers e RPCs SECURITY DEFINER com `SET search_path = ''` garantem segurança entre versões (`catalog_products_combo_guard`, `order_items_combo_guard`, `integration_mappings_combo_guard`), rejeição de combo como item simples, locks determinísticos com serialização de inserções/exclusões fantasma (`mvp17_lock_product_relation`, `mvp17_lock_modifier_group_relation`), expansão de estoque para `composition_snapshot->'components'` e deduplicação/atribuição por `UNIQUE (tenant_id, order_item_id)`.

## 6. Evidências de validação (Fase 6 — após correções)

Na correção residual, `mvp17-phase4-pg-test.cjs` passou em PostgreSQL 17.11 descartável com lista vazia ou ausente, três unidades diretas e uma recomendada, rejeição de aceites duplicados e reutilização entre pedidos. `mvp17-e2e.cjs` passou com remoção de recomendação e adição direta posterior e com três unidades diretas mais uma recomendada; os quatro testes de telemetria passaram, inclusive falha HTTP e timeout. Build e testes offline também passaram. O schema #56 não foi aplicado remotamente.

Todas as execuções abaixo ocorreram em `C:\Projetos\Sistema-SaaS-MVP17` sem consultar nem modificar bancos ou ambientes remotos:

- **Dependências e Build completo (`pnpm.cmd install --frozen-lockfile && pnpm.cmd -r run build`):** exit code `0` — todos os pacotes (`@saas/database`, `@saas/ui`, `@saas/utils`, `@saas/contracts`, `@saas/auth`, `@saas/permissions`, `@saas/tenant`) e aplicações (`apps/print-agent`, `apps/api`, `apps/storefront` `5/5` páginas, `apps/merchant-web` `66/66` páginas, `apps/platform-admin` `16/16` páginas) compilados com sucesso.
- **Suíte offline consolidada (`pnpm.cmd test`):** exit code `0`:
  - `@saas/utils`: `7/7` aprovados
  - `@saas/contracts`: `100/100` aprovados
  - `@saas/permissions`: `13/13` aprovados
  - `apps/print-agent`: `4/4` aprovados
  - `apps/api`: `445/445` aprovados (após hardening pré-PR: matriz de compatibilidade, degradação pré-#56, auth negativa de imagem de combo e eventos forjados)
  - Scripts raiz (`migration-gate.test.cjs` `7/7`, `check-env-docs.test.cjs` `3/3`, `backup-manifest.test.cjs` + `security-headers-sync.test.cjs` + `run-offline-tests.test.cjs` `8/8`)
- **Telemetria do Storefront (`apps/storefront/src/lib/conversion-telemetry.test.ts`):** `2/2` aprovados (sessão 30 min, atribuição last-touch 24 h sem PII, falha de rede silenciosa sem bloquear checkout).
- **Variáveis de ambiente (`node scripts/check-env-docs.cjs`):** `ENV_DOCS_CHECK_PASS files=5 dynamic_accesses=0` (nenhuma nova variável de ambiente adicionada pelo MVP-17).
- **Auditoria limpa em PostgreSQL 17.11 descartável (`0 → 56` via `node scripts/db-security-audit.cjs --json`):** `DB_SECURITY_AUDIT_PASS PostgreSQL 17.11, 56 migrations` (`newFindings: []`, `rls_disabled_tables: 0`, `anon_table_privileges: 0`, `authenticated_without_rls: 0`, `security_definer_without_search_path: 0`, `views_without_security_invoker: 0`, `permissive_true_policies: 0`).
- **Suíte funcional Migration #56 (`node scripts/mvp17-catalog-pg-test.cjs`):** `PASSED` — upgrade `#55 → #56`, compatibilidade retroativa, CAS/publicação, 4 modalidades de preço + `modifiers_included`, paridade SQL × `calculateCatalogPrice`, picks repetidos independentes, agendamento por fuso horário da loja, integridade transacional, bloqueio PDV/marketplace e vitrines/etiquetas.
- **Suíte Fase 3 PG 17.11 (`node scripts/mvp17-phase3-pg-test.cjs`):** `PASSED` — cupons, fidelidade, locks de inserção/exclusão fantasma em 2 sessões concorrentes, baixa/reversão de estoque com fichas técnicas sem duplicar no produto pai, replays idempotentes e recompra com revalidação.
- **Suíte Fase 4 PG 17.11 (`node scripts/mvp17-phase4-pg-test.cjs`):** `PASSED` — regras de upsell/cross-sell, co-compra em histórico real (`>= 2` pedidos válidos), atribuição *last-touch* sem dupla contagem, métricas P1 #5 (desconto proporcional sem subtração dupla de cashback, estorno parcial, janelas fechadas) e retenção de 90 dias.
- **Regressões PostgreSQL 17.11:** `node scripts/mvp16d1-branding-cas-pg-test.cjs` (`MVP16D1_BRANDING_CAS_PG_TEST_PASS migrations=55`) e `node scripts/mvp16d-db-test.cjs` (`MVP16D_DB_TEST_PASS`) aprovadas; zero containers Docker remanescentes.
- **E2E completo em navegador (`node scripts/mvp17-e2e.cjs`):** `MVP17_PLAYWRIGHT_E2E_PASS orders=2 attributed_items=2` — PostgreSQL 17.11 + PostgREST `v12.2.3` + API NestJS + `merchant-web` + `storefront` em Chromium Playwright (preservação de filtros, modal de produto com guarda `A -> B -> A`, criação/composição/disponibilização/publicação de combo, etiquetas/vitrines, regras upsell `replace` + cross-sell `add`, mobile `390x844` + desktop `1280x800` sem overflow, checkout combo + substituição real sem duplicação + pedido convencional, rastreio, `/orders` e atribuição persistida em banco); integrado a `.github/workflows/ci.yml`.
- **Hardening pré-PR consolidado:** negociação de capacidade `capabilities.conversion` no menu público para compatibilidade retroativa com `31ef2a64`, degradação graciosa pré-#56, substituição real `handleAcceptReplace` sem duplicação, separação entre `recommendation_click` / `recommendation_config_start` / `recommendation_accept` com `flushConversionTelemetry` antes do checkout, `acceptedItems` validado no servidor com retry único em `recordOrderAttributionSafe`, validação estrita em `ingestPublicEvents`, bloqueio de combos em `/catalog/products/:id/image` + rotas `/catalog/combos/:id/image` sob `CATALOG_COMMERCIAL_MANAGE`, `BrandingContextGuard` com `openingEpoch` (`A -> B -> A`) em todos os modais do catálogo/conversão, `IntersectionObserver` para impressões visuais, janela de pedidos estendida em `conversion_store_overview` e retenção de 365 dias para atribuições em `cleanup_old_conversion_events`.

## 7. Validação dos modais e UX no catálogo

- **`packages/ui/src/modal-form.tsx`:** estendido para suportar larguras até `6xl`, rodapé customizável (`footer` / `hideFooter`) e confirmação de saída com alterações não salvas (`onBeforeClose`), mantendo padrão visual consistente nos modais do painel.
- **Produtos em modal no Merchant Web (`catalog-view.tsx`, `ProductEditorModal`, `ProductEditor`):** criação (*"Novo produto"*) e edição (*"Editar produto"*) passam a abrir em modal sobre a listagem, preservando filtros, busca, paginação e rolagem; as rotas legadas `/catalog/products/new` e `/catalog/products/[id]/edit` continuam funcionando e abrem diretamente o fluxo em modal sem quebrar links antigos; gerenciamento de etiquetas comerciais em modal próprio.
- **Combos, vitrines, etiquetas e conversão:**
  - `/catalog/combos`: `ComboEditorModal` em 4 abas (Dados e preço, Grupos e itens, Agendamento e resumo comercial, Prévia comercial), modais de configuração de unidade e duplicação.
  - `/catalog/showcases`: `ShowcaseEditorModal`, `LabelsManagerModal` e modal de pré-visualização da vitrine ao vivo.
  - `/marketing/conversion`: `ConversionRuleModal`, aviso explícito de que receita atribuída não afirma causalidade incremental, métricas P1 #5 e alternância por unidade.
- **Storefront (`ComboConfiguratorModal` e `ConversionRecommendations`):** configurador nativo em `<dialog className="sheet">`, escolha independente de complementos para picks repetidos, destaque explícito quando `modifiersIncluded = true`, cotação debounced autoritativa no servidor, economia exibida apenas quando `savingsCents > 0`, e recomendações não intrusivas com consentimento explícito e confirmação quando `replace` alterar compatibilidade de complementos.

## 8. Decisões técnicas, riscos residuais e gates independentes

- **Decisões e desvios justificados:**
  - `resolve_combo_sale` em PostgreSQL foi definida como única fonte autoritativa para evitar divergências de arredondamento e estado concorrente entre NestJS e banco, mantendo paridade comprovada em teste com `calculateCatalogPrice`.
  - Bloqueio explícito de combos no PDV (`PosService` + guard em SQL) enquanto o módulo de PDV não possuir configurador interativo de grupos/componentes — decisão documentada e segura para não vender combos sem composição.
  - Combos proibidos em mapeamento automático de marketplaces (`combo_not_mappable`); pedidos externos que chegam com vínculo legado permanecem preservados como itens não associados.
  - `scripts/mvp16d1-checkout-matrix-e2e.cjs` ajustado de `assert.equal(migFiles.length, 55)` para `>= 55` para não quebrar após a adição da Migration #56, e os 3 testes PG 17.11 do MVP-17 foram integrados a `.github/workflows/ci.yml`.
- **Riscos residuais e limitações conhecidas:**
  - Os testes E2E completos com navegador Playwright/GoTrue do `ci.yml` (`h6-ui-test.cjs`, `mvp16b-pwa-browser.cjs`, `mvp16d-storefront-e2e.cjs`, `mvp16d-gotrue-e2e.cjs`, `mvp16d1-branding-editor-e2e.cjs`, `mvp16d1-checkout-matrix-e2e.cjs`) rodarão integralmente na esteira remota da CI após a abertura da PR; localmente foram validados todos os builds Next.js, testes unitários/contrato/telemetria, `scripts/mvp17-e2e.cjs` em Chromium Playwright e as 6 auditorias/suítes em PostgreSQL 17.11 descartável.
  - A homologação visual humana em ambiente publicado DEV permanece como gate independente após revisão/CI/merge e promoção controlada da Migration #56.
  - A retenção de 90 dias (`cleanup_old_conversion_events`) está implementada em banco; sua execução recorrente em produção dependerá de agendamento operacional quando o recurso for promovido.
- **Gates independentes (todos pendentes de autorização explícita):**
  1. Revisão e merge da branch `feat/mvp17-catalog-conversion` na `main` (com CI verde).
  2. Backup lógico novo testado por restauração + `scripts/migration-gate.cjs --target=dev` + autorização explícita para aplicar Migration `#56` no Supabase Cloud DEV (`zuysaglsyixtxszmrlex`, atualmente `55/55`).
  3. Deploy coordenado no Dokploy (`apps/api`) e Vercel (`merchant-web`, `storefront`, `platform-admin`).
  4. Homologação humana/funcional em DEV e decisão comercial sobre uso pelos lojistas (sem alteração das flags financeiras/notificações existentes; zero novas flags ou segredos necessários no `.env`).
