# MVP-17.3 — Catálogo Unificado, UX de Pizzarias e Correções de Homologação

> **Estado real (08/12/2026):** **Integrado na `main@abc9bc83` (PR #68), migration `20261207064000_mvp17_3_unified_catalog_pizza_ux.sql` aplicada no Supabase Self-Hosted DEV (`60/60`), API Dokploy (`8T-q46ECeHLkq5pXvJgd6`) e frontends Vercel (`dpl_6omc6KjeQtR4Ntyh6oBk6JKwpH6K`, `dpl_An6e2xnB878Yc5eSuPuBLfAEvw5L`, `dpl_Ap713HYv3YQtzQYeS4KQmhsT7QrE`) publicados em DEV e homologado em DEV (`21/21` critérios aprovados na homologação comercial conjunta em 08/12/2026).** Próximo passo planejado: **MVP-21A**. Ver [MVP14_MVP17_3_PUBLICACAO_DEV.md](MVP14_MVP17_3_PUBLICACAO_DEV.md).

---

## 1. Diagnóstico técnico dos defeitos da homologação (MVP-17.2)

1. **HTTP 400 ao editar, salvar rascunho ou publicar pizzas com sabores pausados:**
   - **Causa raiz:** `public.pizza_validate_definition` (migration `20261206215855_mvp17_2_fractional_pizzas.sql`) exigia `catalog_pizza_flavors.active = true` e `catalog_modifier_groups.active = true` durante o salvamento e publicação da definição.
   - **Correção:** separação rigorosa entre **configuração** e **disponibilidade**. `pizza_validate_definition` passou a validar existência e pertencimento ao mesmo `tenant_id` (`catalog_pizza_flavors` e `catalog_modifier_groups`), permitindo salvar rascunho (`PUT /catalog/pizzas/:id/definition`) e publicar (`POST /catalog/pizzas/:id/publish`) com sabores ou grupos pausados, sem reativá-los automaticamente. O resolvedor autoritativo de venda (`resolve_pizza_sale`) e o cardápio público (`pizza_public_menu`) preservam integralmente a validação de disponibilidade ativa — inclusive bloqueando o tamanho caso um grupo obrigatório vinculado esteja pausado.
2. **Mensagens genéricas e recuperação difícil de erro (HTTP 400 / 409 / 404):**
   - `GET /catalog/pizzas/:id/publish` retornava 404 por usar método incorreto (a rota de escrita é `POST`).
   - `mapPizzaDomainError` em `apps/api/src/modules/catalog/pizzas.service.ts` e `PizzasController` passaram a emitir mensagens específicas por tamanho, sabor, divisão, complemento e revisão, sem nunca mascarar erro sob `"Configuração de pizza inválida"`.
   - No `PizzaEditorModal`, falhas preservam o rascunho em memória, exibem botão de salto para a aba relacionada e permitem fechar ou recuperar conflitos HTTP 409 (`Carregar configuração atual`).
3. **Grupos `"Complementos"` duplicados:**
   - **Causa raiz:** embora `catalog_product_groups` e `catalog_pizza_size_groups` possuam chave primária impedindo duplicação do mesmo `group_id` no vínculo, `catalog_modifier_groups` permite múltiplos grupos distintos com o mesmo nome (`"Complementos"`). As telas exibiam apenas `{g.name}`, sem regras, contagem de opções ou produtos vinculados.
   - **Correção:** novo endpoint `GET /catalog/modifier-groups/overview` e `GET /catalog/products/:id/complements` retornando `options_count`, `active_options_count`, `option_preview_names`, `linked_products_count`, `linked_product_names`, `is_shared` e `duplicate_name_count`, permitindo desambiguação clara (`#id`, regras obrigatório/opcional, prévia das opções e produtos que compartilham o grupo) na biblioteca `/catalog/modifiers`, nos complementos inline e no editor de pizzas.
4. **Clique no nome do sabor alternava disponibilidade acidentalmente:**
   - **Causa raiz:** `apps/merchant-web/src/app/catalog/pizzas/page.tsx` envolvia o nome do sabor em um `<Button onClick={... active: !flavor.active}>`.
   - **Correção:** `PizzaFlavorsModal` separa o título/descrição do sabor dos botões explícitos `Editar` e `Pausar`/`Reativar`, com confirmação explícita quando há pizzas vinculadas e aviso claro do escopo global na empresa.

---

## 2. Migration #59 (`20261207064000_mvp17_3_unified_catalog_pizza_ux.sql`)

- Arquivo: `supabase/migrations/20261207064000_mvp17_3_unified_catalog_pizza_ux.sql` (**40.629 bytes LF**, SHA-256 `160cddabef6d7e9585c82b4e0f7bde656c77cebca4415a549fa233ae22670ffd`).
- Preserva integralmente a migration `20261206215855_mvp17_2_fractional_pizzas.sql` (SHA-256 `b69c2517121e048a03fb1ab630b0fa00f69078e033c45cbb0e2cf9a199a855a0`) e a migration paralela do Print Agent `20261206180000_mvp14_print_agent_api_base_url.sql` (testada em ambas as ordens possíveis).
- Principais evoluções aditivas:
  - `catalog_categories.default_product_kind` (`'simple' | 'pizza' | 'combo' | 'mixed'`, default `'simple'`).
  - `public.pizza_validate_definition`: validação de configuração separada da disponibilidade viva, com códigos específicos `<codigo>:<nomeTamanho>`.
  - `public.pizza_public_menu`: retorno enriquecido com `description`, `diameterCm`, `slices`, `minPriceCents` real (incluindo mínimos de complementos obrigatórios), `priceFrom` e descrição de opções/grupos.
  - `public.catalog_categories_overview(p_tenant_id, p_store_id)` e `public.catalog_unified_search(...)`: leitura unificada sem N+1 de `simple`, `pizza` e `combo`, avaliando cada pizza publicada sem truncamento de 100 itens (`pizza_public_menu(..., cand.id)` por produto elegível, mantendo `combo_storefront_summary` já sem `LIMIT`), com preços comerciais reais + overrides por unidade tanto no caminho ativo quanto no administrativo (nunca `0` de variante técnica), `sellable_now` e `unavailable_reason`.
  - Segurança: todas as RPCs com `SET search_path = ''`, `REVOKE ALL FROM PUBLIC, anon, authenticated` e `GRANT EXECUTE TO service_role`.

---

## 3. Catálogo Unificado, Editor de Pizzas e Configurador Visual

- **Catálogo Unificado (`/catalog/products`):**
  - Sidebar de categorias no desktop e navegação horizontal responsiva no mobile, com criação/edição in-place (`CategoryEditorModal` com `default_product_kind`).
  - Consolidação da barra lateral de `Cardápio` para `Produtos`, `Complementos` (`/catalog/modifiers`) e `Vitrines e destaques` (`/catalog/showcases`), mantendo `/catalog/categories`, `/catalog/pizzas` e `/catalog/combos` como redirecionamentos compatíveis.
  - Listagem agrupada por categorias expansíveis/recolhíveis, filtros de busca, tipo (`Tradicionais`, `Pizzas`, `Combos`), situação e disponibilidade real na loja, assinatura em lote de imagens (`createSignedUrls` sem N+1) e abertura do editor próprio de cada motor.
  - Painel expansível sob demanda `Complementos (N grupos) ▾` abaixo de produtos tradicionais e pizzas (`ProductComplementsInline`), com edição rápida de preço, pausa/ativação de opção e aviso explícito de compartilhamento global (`is_shared`, produtos vinculados).
- **Editor Administrativo de Pizzas (`PizzaEditorModal` + `PizzaFlavorsModal`):**
  - 4 abas navegáveis (`1. Informações`, `2. Tamanhos e sabores`, `3. Complementos`, `4. Disponibilidade e preços`) com separação explícita entre escopo global da empresa e escopo da unidade ativa.
  - Atalhos de tamanhos (`Broto 25cm`, `Média 30cm`, `Grande 35cm`, `Família 45cm`), separação entre fatias físicas e divisões comerciais (`1..4`), matriz responsiva Tamanho × Sabor com busca/filtros/criação inline de sabores e recuperação de conflito 409 CAS.
- **Configurador Visual de Pizza (`@saas/ui` — Storefront e PDV):**
  - Eliminação total de `<select>` para tamanhos, divisões e sabores.
  - Cards visuais de tamanho (diâmetro, fatias físicas e preço inicial real), cards SVG de divisão (`Inteira`, `Meio a meio`, `3 partes`, `4 partes`), preview SVG ao vivo com resumo fracionário textual, busca instantânea por nome e ingredientes (escalável para dezenas de sabores), steppers `[ - ] N [ + ]` com repetição de sabores e troca rápida quando completo, rodapé fixo com cotação autoritativa e suporte a modo compacto `mode="pos"` no PDV.

---

## 4. Verificação Local e Limites Pendentes

- **Testes automatizados locais:** build completo do monorepo (`pnpm -r run build`), `pnpm test`, `packages/contracts` (`115/115`), `apps/api` (`474/474`), `node scripts/check-env-docs.cjs`, `git diff --check`, `node scripts/db-security-audit.cjs` (`PostgreSQL 17.11, 59 migrations, newFindings: []`), `node scripts/mvp17-2-pizza-pg-test.cjs` (`213/213` verificações incluindo regressão com >100 pizzas comercialmente disponíveis e overrides por unidade), `node scripts/mvp17-catalog-pg-test.cjs`, `node scripts/performance-navigation.cjs after` e `node scripts/mvp17-e2e.cjs` (incluindo `mvp17-2-browser-cases.cjs`, `mvp17-2-review-browser-cases.cjs` e `mvp17-3-browser-cases.cjs` com 16 capturas em `docs/evidence/mvp17.3/`).
- **Pendências explícitas (gates independentes):**
  1. Revisão e aprovação da Draft PR com CI remota verde antes de merge na `main`.
  2. Pré-check (`migration-gate.cjs`), backup lógico verificado e autorização explícita antes de aplicar a migration `#59` no Self-Hosted DEV (respeitando também a migration paralela `20261206180000_mvp14_print_agent_api_base_url.sql`).
  3. Deploy coordenado após merge/migration (API Dokploy + `merchant-web` + `storefront`).
  4. Homologação humana conjunta no ambiente publicado.

---

## 5. Hotfix MVP-17.3.1 — Ações, Dropdowns e Layout Responsivo do Catálogo (08/12/2026)

Após a homologação comercial conjunta `21/21` em DEV (`main@abc9bc83`), foi implementado na branch `fix/mvp17.3.1-catalog-actions-layout` o hotfix exclusivo de frontend em `apps/merchant-web`:

- **Eliminação de ações duplicadas (`unified-catalog-view.tsx`):**
  - Botão externo `Pausar` / `Ativar` (com ícone `Pause`/`Play`) exclusivamente para itens `active` e `paused`, respeitando permissões, `isAssistedEdit`, `draft` e `archived`.
  - `Editar` / `Configurar` movido exclusivamente para o menu de três pontos (`RowActionsMenu`), removendo também duplicações de `Pausar`/`Ativar` e `Disponibilidade e preços` quando visíveis externamente.
  - Preservados os atalhos externos `Complementos (N)` e `Unidade e preços`, além de `Duplicar`, `Etiquetas comerciais` e `Arquivar` (com confirmação).
- **Menu de três pontos controlado via Portal (`RowActionsMenu`):**
  - Substituição de `<details>` por menu único controlado (`openMenuId`) renderizado via `createPortal(..., document.body)` em posição `fixed`, escapando de `overflow-hidden` sem alterar cantos arredondados dos cards.
  - Abertura automática para cima quando não há espaço inferior, respeito aos limites da viewport, fechamento por clique externo, `Escape` (devolvendo foco ao botão), seleção de ação, `scroll` e `resize`.
- **Otimização visual e responsiva (`merchant-admin-shell.tsx` + `unified-catalog-view.tsx`):**
  - Container mais amplo nas rotas `/catalog*` (`max-w-[1840px]` com padding lateral reduzido), sidebar de categorias sticky em desktop, descrições em até 2 linhas (`line-clamp-2`), alinhamento consistente de preços (`tabular-nums`) e quebra limpa em tablet (`768px`) e celular (`390px`) sem overflow horizontal.
- **Escopo estrito:** sem migrations, sem alterações de backend e sem mudanças de variáveis de ambiente.
