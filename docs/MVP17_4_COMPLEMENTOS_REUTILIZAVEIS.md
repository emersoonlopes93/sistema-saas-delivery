# MVP-17.4 — Complementos e Adicionais Reutilizáveis por Produto

> **Estado atual:** Implementado e validado localmente na branch `feat/mvp17-4-reusable-product-modifiers` (criada a partir da `main@c78a0e4`).  
> **Gates independentes pendentes:** CI e merge na `main`, aplicação da migration `#87` (`20261224180000_mvp17_4_product_modifier_rules.sql`) no Supabase Self-Hosted DEV (após backup + restauração testada), deploy coordenado e homologação humana.

---

## 1. Problema Resolvido

Anteriormente, os limites de escolha (`min_quantity`, `max_quantity`, `free_quantity`, `max_per_option`) ficavam exclusivamente no grupo (`catalog_modifier_groups`). Assim, quando a mesma lista de complementos precisava de regras diferentes em produtos diferentes (ex.: *Açaí 330 ml* até 3, *Açaí 550 ml* até 5, *Açaí 770 ml* até 7), o lojista era obrigado a duplicar a lista inteira.

## 2. Arquitetura Entregue (100% Retrocompatível)

### Banco de Dados — Migration `#87` (`20261224180000_mvp17_4_product_modifier_rules.sql`)
- **`public.catalog_product_groups` (vínculo produto ↔ grupo):** adiciona colunas opcionais (`NULL` = herda padrão do grupo):
  - `min_quantity`, `max_quantity`, `free_quantity`, `max_per_option`, `active` (pausar grupo só naquele produto) e `updated_at`.
- **`public.catalog_product_group_options` (ajustes opcionais por produto + opção):**
  - `price_cents`, `max_quantity`, `active` (pausar item só naquele produto) e `position` (ordem customizada no produto).
  - RLS ativo, acesso revogado de `PUBLIC`/`anon`/`authenticated` e exclusivo de `service_role`.
- **Funções SQL atualizadas atomicamente (`search_path = ''`, ACL `service_role`):**
  - `publish_catalog_product`: valida limites efetivos por produto, capacidade efetiva das opções e ignora grupos pausados somente naquele produto.
  - `price_component_modifiers`, `mvp17_min_modifier_cost`, `catalog_max_modifier_cost`: aplicam regras e preços efetivos por produto em combos e cotações.
  - `catalog_duplicate_product`: preserva regras e overrides de opções ao duplicar produtos.

### Backend (`apps/api`)
- Resolvedor único autoritativo em `apps/api/src/modules/catalog/modifier-rules-resolver.ts`.
- Novo endpoint `PUT /api/catalog/products/:id/modifier-groups/:groupId/rules` (`Permissions.CATALOG_MANAGE_MODIFIERS`), além de suporte a regras iniciais no `POST /api/catalog/products/:id/modifier-groups/:groupId`.
- Integrado em `CatalogService` (`productComplements`, `price`, `evaluateReadiness`), `PublicCatalogService` (Storefront), `OrdersService` (Checkout), `PosService` (PDV), `CombosService` e `MenuImportService` (importador de cardápio reutiliza um único grupo e grava regras por produto quando os limites variam entre produtos).

### Interfaces (Gestor Web e App Android)
- **Gestor Web:** modal **"Regras neste produto"** em `ProductComplementsInline` com selos claros (*"Regras deste produto"* vs *"Padrão da lista"*), edição de mínimo, máximo, quantidade gratuita, repetição por item, pausa local, ordem e ajustes por item (preço/pausa/ordem só naquele produto), botão *"Voltar ao padrão da lista"* e aviso explícito quando uma alteração afeta a lista compartilhada.
- **App Gestor Android (`apps/merchant-mobile`):** `Sheet` **"Regras neste produto"** no editor de produto (`product-editor-screen.tsx`) preservando APKs homologados.
