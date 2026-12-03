# MVP-17 — Catálogo e Conversão Avançada

> **Estado:** em implementação local (branch `feat/mvp17-catalog-conversion`, baseline `main@31ef2a64`, árvore `2039fd4c`).
> Nada deste documento significa banco implantado, aplicação publicada, homologação ou ativação comercial.
> As seções de evidências e relatório final serão preenchidas na Fase 6 apenas com resultados reais.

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
| `catalog_combo_group_items` | Itens elegíveis: `component_product_id`, `component_variant_id`, `quantity_per_pick`, `surcharge_cents`, `is_default`, `modifiers_included`. Trigger bloqueia componente `combo` (sem aninhamento). |
| `catalog_combo_publications` | Histórico imutável (`version`, `snapshot jsonb`, `published_at`, `published_by`). |
| `catalog_showcases` | Vitrines: `kind` (`manual`,`featured`,`best_sellers`,`new_arrivals`,`combos`,`offers`,`recommended`,`custom`), `status` (`draft`,`active`,`paused`,`archived`), `max_items`, ordenação, agendamento, `label_id`. |
| `catalog_showcase_items` | Itens manuais (referência a produto; **nunca duplica produto**). |
| `catalog_showcase_stores` | Aplicabilidade por loja (vazio = nenhuma; explícito). |
| `catalog_labels` | Etiquetas comerciais reutilizáveis + `catalog_product_labels`. |
| `conversion_rules` (+ `conversion_rule_stores`) | Regras de upsell/cross-sell: gatilhos (produto/variante/categoria/conteúdo/valor do carrinho), alvo, `placement`, prioridade, agendamento. |
| `conversion_events` | Telemetria pseudônima (sem PII), deduplicada por `(tenant_id, store_id, session_hash, event_key)`, retenção por limpeza. |
| `conversion_order_attributions` | Atribuição derivada **no backend** de pedidos válidos (nunca de valores do navegador). |

`order_items` ganha colunas aditivas: `item_kind` (`'simple'|'combo'`, default `'simple'`), `combo_version`, `composition_snapshot jsonb`, `composition_hash`. Pedidos legados permanecem válidos.

### 2.3 Preço e disponibilidade por unidade
- Preço fixo/fixo+acréscimos: `catalog_store_variants.price_override_cents` da variante do combo.
- Soma com desconto: soma dos preços efetivos da loja dos componentes escolhidos, menos desconto (fixo ou percentual, arredondado para baixo em centavos, nunca abaixo de zero).
- Disponibilidade: combo vende somente se, na loja, a variante do combo está disponível **e** os componentes disponíveis satisfazem os grupos obrigatórios (`min_quantity`).
- “Preço mínimo” e “economia real” são calculados do mesmo motor; economia só é exibida se a soma de referência for maior que o preço de venda.

### 2.4 Integridade transacional (decisão)
- Cálculo de preço de combo implementado **uma única vez**, no servidor (TypeScript reutilizando `calculateCatalogPrice` para complementos), sobre o `published_snapshot` (edições em rascunho não afetam vendas até a publicação).
- A RPC `create_public_order` (nova versão, `CREATE OR REPLACE` aditivo; payload legado inalterado) passa a, para itens `item_kind='combo'`:
  1. travar `catalog_combo_definitions` `FOR SHARE` (bloqueia publicação concorrente);
  2. exigir `comboVersion = published_version` e combo ativo/dentro do agendamento no fuso da loja;
  3. revalidar no banco cada componente (tenant, produto/variante pertencentes, não-combo, ativo, disponível na loja, preço efetivo igual ao do snapshot) e a aritmética da composição;
  4. gravar `composition_snapshot`/`composition_hash` imutáveis.
- Fingerprints e replays de pedidos legados **não mudam** (campos novos só entram no hash quando presentes).
- Canais sem suporte à composição (POS atual, importação 99Food) **rejeitam** itens `combo` explicitamente (erro de domínio), nunca os tratam como produto simples.

### 2.5 Benefícios comerciais (política aprovada)
Desconto do combo já está incorporado ao preço comercial; cupons gerais usam a base elegível existente; cupons por produto/categoria avaliam o produto-combo vendido; componentes internos **não** geram desconto/cashback/pontos adicionais; nenhum ledger novo.

### 2.6 Telemetria e métricas — definições formais
- **Sessão:** identificador pseudônimo aleatório gerado no navegador (`sessionHash`, 128 bits, `sessionStorage`), janela de 30 min de inatividade, por loja.
- **Dedupe:** chave `event_key` (tipo + sessão + alvo + janela) única; reenvio é idempotente.
- **Atribuição:** *last-touch*, janela de 24 h, um pedido atribui no máximo uma vez por regra; receita = soma de `order_items.total_cents` dos itens aceitos/relacionados em pedidos **não cancelados e sem estorno** (cancelamento/estorno revertem a atribuição).
- **Receita atribuída ≠ incremental:** a central rotula como “atribuída”; não afirma causalidade (sem experimento controlado).
- **Denominadores:** taxa de abandono = sessões com checkout iniciado sem pedido confirmado / sessões com checkout iniciado; conversão = pedidos confirmados / sessões elegíveis.
- **Proteção:** rate limit por IP+loja, tamanho máximo de lote, esquema estrito, sem PII/tokens; falha de telemetria nunca bloqueia compra; retenção de 90 dias.

## 3. Limitações documentadas (decididas na Fase 1)
- Conversão automática de produto avulso em combo **fica fora** do incremento (não há garantia de equivalência com preservação integral das escolhas).
- Pizzas meio a meio, A/B, sincronização de combos com marketplaces e IA generativa: fora de escopo.

## 4. Plano de fases
1. ✅ Auditoria, lacunas e modelo (este documento).
2. Migration #56, contratos e backend de combos/vitrines/etiquetas.
3. Checkout, snapshots, estoque, KDS, impressão, histórico e recompra.
4. Recomendações, upsell/cross-sell, telemetria, atribuição e indicadores.
5. Merchant Web, Storefront e modais.
6. Testes consolidados, PostgreSQL 17.11 (instalação limpa e upgrade #55→#56), documentação final e Draft PR.
