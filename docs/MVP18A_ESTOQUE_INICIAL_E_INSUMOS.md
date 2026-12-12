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
- **SHA-256:** `4f4d87acad2951d6153d63ed8021a7b462e2db2baa99604bebc40fc742711c17`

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
2. **Arredondamento e cobertura parcial:** Baixas proporcionais usam `ROUND(..., 6)` em `numeric` para evitar perda cumulativa de centavos; em pools parciais (`known_cost_qty_milli < current_qty_milli`), `inventory_valuation_step` usa `FLOOR` para `covered_qty` e os consumidores checam explicitamente `known_cost_qty_milli < current_qty_milli`, impedindo que quantidades pequenas sejam promovidas a `known`/`complete`. Na baixa total (`v_out >= p_qty`), o valor residual exato (`known_value_cents`) é consumido integralmente. Em cancelamentos pós-preparo com `cost_coverage = 'partial'`, a parcela conhecida (`total_cost_cents`) é preservada em `unrecoverableCancelledCmvCents` com sinalização explícita (`unrecoverableCancelledCmvPartialCount`, `unrecoverableCancelledCmvIsPartial`) de que o valor integral da perda é desconhecido; no DRE, `cmvUncostedRevenueCents` contabiliza a receita dos pedidos sem cobertura integral e os resultados dependentes do CMV exibem o selo `Provisório`.
3. **Custo desconhecido vs zero:** Custo desconhecido mantém `known_cost_qty_milli = 0` e `cost_status = 'unknown'`. Zero conhecido explícito (ex.: saldo 0 ou custo 0 informado) é distinguido por `cost_status = 'not_applicable'` / `'known'`.
4. **Saldo negativo:** Em consumos operacionais com bloqueio desativado, saldos negativos zeram `known_cost_qty_milli` e `known_value_cents`. Operações administrativas novas bloqueiam saldo negativo; inventário físico permite regularização segura.
5. **Backfill legado:** A migration reproduz (`replay`) as movimentações históricas de cada loja em ordem cronológica. Somente entradas da própria loja com `total_cost_cents` registrado viram custo conhecido; `inventory_ingredients.unit_cost_cents` é preservado em `legacy_global_unit_cost_cents` apenas como referência, nunca copiado como custo confirmado.

## 4. Plano de Promoção e Compatibilidade Banco ↔ API

### Compatibilidade efetivamente comprovada (`scripts/mvp18a-compat-test.cjs`)
Testado com o **`InventoryService` real compilado da baseline `85aae52`** contra **PostgreSQL 17.11 + PostgREST v12.2.3** (64 migrations aplicadas):
- **Compatível:** `createIngredient` (o campo global `unit_cost_cents` é ignorado na valorização por loja), `updateIngredient` sem alterar custo global, `listIngredients`, `listRecipes`, `updateStoreIngredientMinQty` (preserva `version`), `recordMovement` (exceto bloqueio de saldo negativo) e consumo/reversão de pedidos.
- **Incompatível / bloqueado após migration `#64`:**
  - `listMovements` da API `85aae52` falha com **`PGRST201`** (embed ambíguo `inventory_ingredients!inner(name, unit)` devido à nova FK composta `inventory_movements_tenant_ingredient_fk`), exigindo a versão nova da API que desambigua a FK.
  - `updateIngredient` com `unitCostCents` falha com `global_unit_cost_edit_disabled` (trigger de imutabilidade do custo global).
  - Reenvio cross-version (`85aae52` pré-`#64` → `#64` → API nova com mesma `idempotencyKey`) é rejeitado com `ConflictException` (`idempotency_key_reused`) porque o hash canônico novo inclui campos omitidos pelo legado (`minQtyMilli`, `presentationId`, `presentationQty`, `totalCostCents`), garantindo zero duplicação física ou financeira.
- **Estratégia de promoção coordenada (rollback para API `85aae52` NÃO é seguro após `#64`):**

1. **Janela e ordem de promoção:**
   - **Passo 1:** Backup lógico do Self-Hosted DEV + teste de restauração + `node scripts/migration-gate.cjs`.
   - **Passo 2:** Bloquear temporariamente mutações/listagem administrativa de estoque (ou drenar requisições em andamento na janela curta de manutenção).
   - **Passo 3:** Aplicar `20261211090000_mvp18a_inventory_opening_foundation.sql` (com autorização explícita).
   - **Passo 4:** Publicar imediatamente `@saas/contracts`, `apps/api` e `apps/merchant-web` no mesmo ciclo coordenado e validar `/api/health/ready` + leitura/movimentação em `/inventory`.
2. **Contenção / Rollback:**
   - **Não reverter apenas a API para `85aae52` após `#64`**, pois `listMovements` (`PGRST201`), edição de custo global e interpretação de custos por loja ficariam quebrados.
   - Em caso de falha na atualização da aplicação, manter o bloqueio administrativo temporário e restaurar o backup lógico validado no Passo 1 (ou aplicar hotfix forward na API/Web mantendo `#64`).

## 5. Validações Executadas

- **Publicação operacional no Self-Hosted DEV (12/12/2026):**
  - Gate pré-aplicação: `63/63`, sem versões não rastreadas.
  - Backup cifrado atualizado: `infra-dev01_20261212T094717Z.tar.gz.gpg`, 4.844.510 bytes, SHA-256 `50c4dc5146bfc9e731399495893ffaa45633625f3c24121be56e3b0d67ec2542`, status `verified` e upload R2 confirmado.
  - Migration `#64` aplicada em transação única e versão registrada no histórico; gate pós-aplicação: `64/64`.
  - PostgREST recebeu `NOTIFY pgrst, 'reload schema'`; cinco tabelas novas e oito RPCs públicas foram confirmadas.
  - API `https://api2.kigula.dpdns.org/api/health/ready`: `200` com `config`, `database` e `shuttingDown=false`; a rota `/api/inventory/ingredients` sem autenticação respondeu `401`.
  - Código compilado da API publicado contém `open_inventory_stock`, `create_inventory_ingredient`, `inventory_ingredient_presentations` e `inventory_openings`.
  - Smoke rollback-only no banco oficial: criação de insumo, apresentação, abertura conhecida, entrada, sessão de inventário, contagem e fechamento passaram; `ROLLBACK` removeu integralmente os fixtures (`0|0|0` em tenant, ingrediente e requests).
  - Contagens pós-smoke: 5 ingredientes, 5 saldos, 6 movimentos, 0 apresentações/aberturas/sessões/itens e 0 FKs não validadas.
  - A homologação física autenticada de cadastro, abertura, movimentação, inventário e pedidos permanece pendente porque não há credencial de usuário autorizada para criar membership artificial; não foi concedida.

- `node scripts/mvp21a-systemic-acl-pg-test.cjs`: **PASS** (`clean: 64`, `upgrade: 60->61->62->63->64`, `signatures: 198`, `relations: 159`, `failClosed: true`, ACL/RLS pós-`#64` íntegras).
- `node scripts/mvp18a-inventory-pg-test.cjs`: **PASS** (`270` verificações em PostgreSQL 17.11 descartável, cobrindo instalação limpa, upgrade `63 -> 64`, abertura concorrente, idempotência, conversões, custo conhecido/desconhecido/zero, custo parcial e guarda de arredondamento `FLOOR`, regularização de saldo negativo, cenário `10 kg R$120 -> -2 kg -> +5 kg R$100 -> reversão = 15 kg R$220`, cancelamento pós-preparo parcial `R$8 + R$2 + desconhecido = R$10 conhecido` com `unrecoverableCancelledCmvPartialCount`, `cmvUncostedRevenueCents`, duas lojas independentes, valorização posterior, inventário concorrente com `refresh_inventory_count_items`, RLS e ACL).
- `node scripts/mvp18a-compat-test.cjs`: **PASS** (PostgreSQL 17.11 + PostgREST v12.2.3 executando o `InventoryService` real compilado da baseline `85aae52` + serviço atual para compatibilidade e idempotência cross-version).
- `node scripts/mvp18a-inventory-e2e.cjs`: **PASS** (Playwright Chromium + Next.js Merchant Web + NestJS API + PostgREST + PG 17.11: fluxo administrativo completo em 13 etapas, persistência após reload, troca de loja `Loja Centro` → `Loja Jardins`, `0` registros financeiros artificiais, validação visual Desktop `1440×900`, Tablet `768×1024`, Celular `390×844` e temas claro/escuro sem overflow horizontal).
- `node scripts/db-security-audit.cjs`: **PASS** (`DB_SECURITY_AUDIT_PASS PostgreSQL 17.11, 64 migrations`, `0` novos achados).
- `node scripts/mvp17-2-pizza-pg-test.cjs`: **PASS** (`213` verificações em PostgreSQL 17.11).
- `node scripts/mvp17-phase3-pg-test.cjs`: **PASS** em PostgreSQL 17.11.
- `pnpm.cmd install --frozen-lockfile`, `pnpm.cmd -r run build`, `pnpm.cmd test` (`apps/api`: `489/489`), `node scripts/check-env-docs.cjs`, `git diff --check`: **PASS**.
- **CI (`.github/workflows/ci.yml`) — Ajuste de checkout e compatibilidade:** na execução `48889830740`, o job `build-and-test` falhou na etapa de compatibilidade (`fatal: could not read Username for 'https://github.com'`) porque `actions/checkout` combinava clone raso com `persist-credentials: false` antes de um `git fetch` posterior. Corrigido com `fetch-depth: 0` + `persist-credentials: false` no checkout do `build-and-test`, remoção do `git fetch` posterior e verificação direta `git cat-file -e "${MVP18A_BASE_SHA}^{commit}"` (`MVP18A_BASE_SHA=85aae5246978f1ba04cbabf4271ad79caf763ec9`) antes de `node scripts/mvp18a-compat-test.cjs`.
- **Sinalização financeira final (`/finance` e `/finance/dre`):**
  - `FinanceOverviewResponse.kpis` e `FinanceService.getOverview` propagam `unrecoverableCancelledCmvCents` e `unrecoverableCancelledCmvIsPartial`.
  - `/finance` (`apps/merchant-web/src/app/finance/page.tsx`) sinaliza **Provisório** nos cards de **Lucro bruto & Margem bruta** (quando `cmvIsPartial`) e **Resultado operacional estimado** (quando `cmvIsPartial` ou `unrecoverableCancelledCmvIsPartial`).
  - `/finance/dre` (`apps/merchant-web/src/app/finance/dre/page.tsx`) exibe cancelamentos pós-preparo mesmo com custo integralmente desconhecido (`Custo desconhecido` / `Custo não apurado`) e marca **5. Margem de Contribuição** e **7. Resultado Operacional Estimado** como **Provisória/Provisório** quando `unrecoverableCancelledCmvIsPartial` é verdadeiro, preservando **4. Lucro Bruto** independente de perdas pós-preparo.
