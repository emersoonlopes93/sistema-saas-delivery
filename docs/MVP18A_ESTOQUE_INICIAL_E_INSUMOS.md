# MVP-18A — Estoque Inicial e Gestão de Insumos

## 1. Resumo Executivo

O MVP-18A evolui o `InventoryModule` existente (MVP-07) para suportar:
- **Cadastro atômico de insumos** com apresentações de compra e abertura de estoque opcional em transação única (`create_inventory_ingredient`).
- **Unidades e apresentações de compra** (`box`, `package`, `sack`, `bucket`, `bale`, `bottle`, `can`, `jar`, `other`) com conversão autoritativa exata em milésimos canônicos (`mg`, `µl`, `milli-unit`) e arquivamento seguro quando já referenciadas.
- **Abertura única de estoque inicial por loja** (`inventory_openings` + `open_inventory_stock`), com suporte a saldo com custo conhecido, custo desconhecido ou zero conhecido, protegida contra concorrência e reenvios idempotentes, sem gerar compras, despesas, contas a pagar ou movimentações financeiras.
- **Valorização e custo médio por loja** (`tenant_id + store_id + ingredient_id` em `inventory_store_balances`), substituindo o custo global compartilhado (`inventory_ingredients.unit_cost_cents` mantido apenas como referência legada imutável).
- **Inventário físico por loja** (`inventory_count_sessions` e `inventory_count_items`), com contagem explícita obrigatória de todos os itens selecionados, detecção de movimentações concorrentes via `balance_version`, re-snapshot opcional (`refresh_inventory_count_items`), fechamento atômico e cancelamento auditável.
- **Compatibilidade financeira e com pedidos**: `apply_order_inventory_consumption` e `reverse_order_inventory_consumption` passam a usar a valorização específica da loja, preservando combos, adicionais e pizzas fracionadas, e registrando `cost_coverage` (`legacy`, `complete`, `partial`, `unavailable`) para evitar CMV zero artificial em `get_dre_analytics`, `FinanceService` e `OrderProjectionAndProfitabilityService`.

## 2. Migration e Artefato de Banco

- **Arquivo:** `supabase/migrations/20261211090000_mvp18a_inventory_opening_foundation.sql`
- **Versão:** `20261211090000` (64ª migration do repositório)
- **Tamanho:** `84.144` bytes
- **SHA-256:** `510347d604e3995e6221d40fc5c54fd3ada4574fdf3a36a271dfb492b085e4de`

### Tabelas criadas
- `public.inventory_ingredient_presentations`
- `public.inventory_operation_requests`
- `public.inventory_openings`
- `public.inventory_count_sessions`
- `public.inventory_count_items`

### Colunas adicionadas em tabelas existentes
- `public.inventory_ingredients`: `archived_at`, `archived_by`
- `public.inventory_store_balances`: `known_cost_qty_milli`, `known_value_cents (numeric(24,6))`, `version`, `legacy_global_unit_cost_cents`, `valuation_updated_at`
- `public.inventory_movements`: `qty_before_milli`, `cost_status`, `value_delta_cents`, `value_after_cents`, `known_qty_after_milli`, `covered_qty_milli`, `presentation_id`, `presentation_qty`, `count_session_id`, `reference_movement_id`, `source`, `balance_version`
- `public.order_inventory_consumptions`: `cost_coverage`, `unknown_cost_items`

### Funções e RPCs
- `public.inventory_unit_family(text)`
- `public.inventory_valuation_step(bigint, bigint, numeric, bigint, bigint, numeric)`
- `public.inventory_presentation_base_qty(numeric, text)`
- `public.upsert_inventory_presentation(uuid, uuid, uuid, text, text, numeric, text, uuid)`
- `public.set_inventory_min_qty(uuid, uuid, uuid, bigint)`
- `public.open_inventory_stock(...)`
- `public.create_inventory_ingredient(...)`
- `public.correct_inventory_valuation(...)`
- `public.create_inventory_count_session(...)`
- `public.record_inventory_count_item(...)`
- `public.refresh_inventory_count_items(...)`
- `public.close_inventory_count_session(...)`
- `public.cancel_inventory_count_session(...)`
- Atualizadas: `record_inventory_movement`, `apply_order_inventory_consumption`, `reverse_order_inventory_consumption`, `get_dre_analytics`.

## 3. Regras de Valorização, Escala e Migração Conservadora

1. **Escala e precisão:** Quantidades permanecem inteiras em milésimos (`bigint`, limite `±10^15`). O valor conhecido da loja é armazenado em `numeric(24,6)` centavos (`known_value_cents`) junto com a parcela de quantidade com custo conhecido (`known_cost_qty_milli`).
2. **Arredondamento:** Baixas proporcionais usam `ROUND(..., 6)` em `numeric` para evitar perda cumulativa de centavos; movimentações e snapshots registram `ROUND(...)` inteiro em centavos. Na baixa total (`v_out >= p_qty`), o valor residual exato (`known_value_cents`) é consumido integralmente, zerando o residual sem deriva.
3. **Custo desconhecido vs zero:** Custo desconhecido mantém `known_cost_qty_milli = 0` e `cost_status = 'unknown'`. Zero conhecido explícito (ex.: saldo 0 ou custo 0 informado) é distinguido por `cost_status = 'not_applicable'` / `'known'`.
4. **Saldo negativo:** Em consumos operacionais com bloqueio desativado, saldos negativos zeram `known_cost_qty_milli` e `known_value_cents`. Operações administrativas novas bloqueiam saldo negativo; inventário físico permite regularização segura.
5. **Backfill legado:** A migration reproduz (`replay`) as movimentações históricas de cada loja em ordem cronológica. Somente entradas da própria loja com `total_cost_cents` registrado viram custo conhecido; `inventory_ingredients.unit_cost_cents` é preservado em `legacy_global_unit_cost_cents` apenas como referência, nunca copiado como custo confirmado.

## 4. Plano de Promoção e Compatibilidade Banco ↔ API

### Compatibilidade efetivamente comprovada (`scripts/mvp18a-compat-test.cjs`)
Testado em **PostgreSQL 17.11 + PostgREST v12.2.3** com as 64 migrations aplicadas e as chamadas exatas da API anterior (`85aae52`):
- **Compatível:** cadastro legado de insumos (o campo global `unit_cost_cents` é ignorado na valorização por loja), edição de nome/código/status sem alterar custo global, atualização de estoque mínimo (`inventory_store_balances.min_qty_milli`), movimentações via `record_inventory_movement`, listagens e consumo/reversão de pedidos.
- **Bloqueado com segurança pelo banco:** edição silenciosa de `inventory_ingredients.unit_cost_cents` na API antiga falha com `global_unit_cost_edit_disabled` (trigger de integridade), e saídas/perdas administrativas negativas falham com `insufficient_inventory`.
- **Conclusão de promoção:** a migration `#64` não permite que a API anterior corrompa a nova valorização por loja; porém, para evitar erro `400` ao tentar editar `unit_cost_cents` pela UI antiga durante o rollout, a promoção deve ser **coordenada em sequência curta**:

1. **Ordem de promoção:**
   - **Passo 1:** Backup lógico do Self-Hosted DEV + teste de restauração + `node scripts/migration-gate.cjs`.
   - **Passo 2:** Aplicar `20261211090000_mvp18a_inventory_opening_foundation.sql` (com autorização explícita).
   - **Passo 3:** Publicar imediatamente `@saas/contracts`, `apps/api` e `apps/merchant-web` no mesmo ciclo coordenado.
2. **Contenção / Rollback:**
   - Em caso de regressão na API/Web, reverter o deploy da aplicação mantendo o banco (operações de leitura, pedidos, consumo/reversão e movimentações continuam funcionais; apenas edição de custo global permanece bloqueada por segurança).
   - Em caso de necessidade de rollback completo antes de novas operações em produção, restaurar o backup lógico validado no Passo 1.

## 5. Validações Executadas

- `node scripts/mvp18a-inventory-pg-test.cjs`: **PASS** (`264` verificações em PostgreSQL 17.11 descartável, cobrindo instalação limpa, upgrade `63 -> 64`, abertura concorrente, idempotência com hash anterior/novo, conversões, custo conhecido/desconhecido/zero, custo parcial e regularização de saldo negativo, cenário `10 kg R$120 -> -2 kg -> +5 kg R$100 -> reversão = 15 kg R$220`, cancelamento pós-preparo, duas lojas independentes, valorização posterior, inventário concorrente com `refresh_inventory_count_items`, consumo/reversão/DRE, imutabilidade, RLS e ACL).
- `node scripts/mvp18a-compat-test.cjs`: **PASS** (PostgreSQL 17.11 + PostgREST v12.2.3 validando compatibilidade e bloqueios de integridade com a API `85aae52`).
- `node scripts/mvp18a-inventory-e2e.cjs`: **PASS** (Playwright Chromium + Next.js Merchant Web + NestJS API + PostgREST + PG 17.11: fluxo administrativo completo em 13 etapas, persistência após reload, troca de loja `Loja Centro` → `Loja Jardins`, `0` registros financeiros artificiais, validação visual Desktop `1440×900`, Tablet `768×1024`, Celular `390×844` e temas claro/escuro sem overflow horizontal).
- `node scripts/db-security-audit.cjs`: **PASS** (`DB_SECURITY_AUDIT_PASS PostgreSQL 17.11, 64 migrations`, `0` novos achados).
- `node scripts/mvp17-2-pizza-pg-test.cjs`: **PASS** (`213` verificações em PostgreSQL 17.11).
- `node scripts/mvp17-phase3-pg-test.cjs`: **PASS** em PostgreSQL 17.11.
- `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test`, `node scripts/check-env-docs.cjs`, `git diff --check`: **PASS**.
