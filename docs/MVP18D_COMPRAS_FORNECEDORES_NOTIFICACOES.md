# MVP-18D — Compras, Fornecedores, Reposição e Central de Notificações

**Status:** Homologado (14/14 itens aprovados pelo responsável em 14/12/2026), integrado na `main` (`1ccb4924c37e41ea7ec0837be8f47c499a707cee`, PR `#85`), publicado no Self-Hosted DEV (`67/67`), API Dokploy (`76gZMzgNE91jL716Qo9hk`) com `OPERATIONAL_ALERTS_WORKER_ENABLED=true` (`30000 ms`), Merchant Web Vercel (`dpl_J3ptZMx4ompqZeJb1AKvA2te76DD`, domínio `pedehub.vercel.app`) e Trello concluído (`https://trello.com/c/7SqXkJ22`).

---

## 1. Baseline, Worktree e Migration Candidata

- **Repositório:** `emersoonlopes93/sistema-saas-delivery`
- **Worktree exclusivo:** `C:\Projetos\Sistema-SaaS-MVP18D`
- **Branch:** `feat/mvp18d-purchases-suppliers-and-operational-alerts`
- **Base oficial (`origin/main`):** `f2de478d3a7d53346859019b817aa599c0126b61` (árvore `89fe90747c606bff392743703e68cd91a762445d`)
- **Migration candidata (`#67`):** `supabase/migrations/20261214020000_mvp18d_purchases_suppliers_and_alerts.sql`
- **SHA-256 da migration:** `31816b2bd6ab4cacea3aeb32443c855fb72a32b9c0a62f73f565f39444ec9449`
- **Self-Hosted DEV:** sincronizado em `67/67` migrations após backup, ensaio e aplicação atômica como `supabase_admin`.
- **Preservação paralela:** `C:\Projetos\Sistema-SaaS-MVP21B` e Draft PR `#75` preservados integralmente; testes comprovaram coexistência em ambas as ordens de aplicação das migrations paralelas (`20261211090100`, `20261211090200`).

---

## 2. Arquitetura Entregue

### 2.1. Banco de Dados (`#67`)
- **Apresentações compostas:** `inventory_ingredient_presentations` ganhou `pack_count`, `pack_unit_amount` e `pack_unit` com restrição atômica (`inventory_presentations_pack_triple_chk`) e RPC `upsert_inventory_presentation_v2`, convertendo embalagens aninhadas (ex.: caixa `27 × 395 g = 10.665 g`) sem conversão entre famílias incompatíveis.
- **Estoque desejado por loja:** `inventory_store_balances.desired_qty_milli` opcional, sempre estritamente maior que `min_qty_milli` (`inventory_store_balances_desired_gt_min_chk`), atualizado com validação via RPC `update_store_ingredient_thresholds`.
- **Fornecedores (`inventory_suppliers`):** biblioteca compartilhada por tenant com histórico operacional isolado por loja (`address_text`, `typical_lead_time_days`, `payment_terms`, `notes`, `active`, `archived_at`); bloqueio destrutivo quando há histórico de compras.
- **Compras (`inventory_purchases` e `inventory_purchase_items`):**
  - Rascunhos mutáveis (`draft`) sem efeito em saldo físico ou financeiro.
  - Confirmação integral transacional (`confirm_inventory_purchase`) com locks determinísticos por insumo/loja, verificação transacional de `expectedRevision`, vinculação sob lock entre modo financeiro autorizado (`p_allow_finance_posting`) e modo efetivo do rascunho, revalidação de fornecedor/insumos/apresentações ativos, chave de idempotência + hash do payload (preservando replay após incremento de revisão), captura de snapshots pré-compra (`pre_balance_version`, `pre_qty_milli`, `pre_known_cost_qty_milli`, `pre_known_value_cents`, `post_balance_version`), movimento `purchase_entry`, valorização via `inventory_valuation_step` (preservando absorção explícita de saldos negativos preexistentes) e snapshots imutáveis.
  - Rateio determinístico proporcional de descontos gerais, frete e despesas (`allocate_purchase_costs`) preservando exatamente a soma final da compra e tratando itens/compras com valor zero conhecido.
  - Proibição de compras para preparos de produção interna (`prepared`).
  - Correção compensatória exata (`correct_inventory_purchase` -> `purchase_correction`) com reconstrução fiel do saldo e valorização anteriores em ordem inversa de confirmação (suportando inclusive múltiplas linhas do mesmo insumo em cadeia contígua de versões, mantendo movimentos imutáveis e versões monotônicas), bloqueando reversão automática após saldo negativo pré-existente, consumo/movimento posterior incompatível ou liquidação financeira.
- **Integração financeira opcional:** coordenação transacional dentro de `confirm_inventory_purchase` para modos `inventory_only`, `payable_open` e `payable_settled` reutilizando `finance_payables` (`category = 'inventory_purchase'`, `dre_group = 'inventory_purchase'`, excluída de despesas operacionais da DRE para não duplicar CMV) e `finance_payable_settlements`, com vínculo `purchase_id` protegido contra alterações incompatíveis (`finance_payables_purchase_guard_trg`).
- **Central de Notificações e Alertas Operacionais:**
  - Separação entre pendências do sino (`is_bell_pending`) e eventos em tempo real/som/voz/Web Push (`realtimeEvents`, preservando `order.created`).
  - Configurações por loja em `store_operational_alert_settings` (limites iniciais: aceite `2 min`, retirada `5 min`, preparo com tolerância `5 min` e prazo padrão `25 min`, e flags modulares sem gerar alertas retroativos anteriores à ativação).
  - Triggers para sincronização automática de alertas de estoque (`inventory.low_stock`, `inventory.out_of_stock`, `inventory.negative_stock`, `inventory.production_needed`), timestamps de estágio de pedidos e falhas de impressão (`printing.job_failed`), além de avaliador idempotente `evaluate_store_operational_alerts` com lock autoritativo por pedido (`FOR UPDATE SKIP LOCKED`), exclusão de pedidos já alertados no estágio (evitando inanição acima de 200 pedidos) e reconciliação de fila segura por timestamp (`updated_at`).
  - `OperationalAlertsWorker` ativado exclusivamente com `OPERATIONAL_ALERTS_WORKER_ENABLED=true` (padrão seguro `false`) e paginação determinística por cursor entre todas as lojas ativas (>100/>500 lojas).
  - RLS fail-closed e ACL validados pelo teste sistêmico do MVP-21A e `db-security-audit.cjs`.

### 2.2. Contratos (`@saas/contracts`) e Backend (`apps/api`)
- Novos contratos em `packages/contracts/src/purchases.ts` e evoluções em `inventory.ts`, `notifications.ts` e `native-push.ts`.
- Novos módulos em `apps/api/src/modules/inventory/`: `SuppliersService`/`SuppliersController`, `PurchasesService`/`PurchasesController`, `ReplenishmentService`/`ReplenishmentController` (exigindo `FINANCE_MANAGE` + entitlement `finance` apenas quando `financialMode !== 'inventory_only'`).
- Evolução de `NotificationsService`, `NotificationPolicy`, `WebPushService` (payload genérico sanitizado para tela bloqueada e toggle opt-in `inventorySoundEnabled: false` por padrão) e `OperationalAlertsWorker`.
- Ajuste de compatibilidade de tipos em `apps/merchant-mobile/src/alert-policy.ts` mantendo comportamento silencioso padrão no app Android.
- Variáveis de ambiente documentadas em `apps/api/.env.example` e `docs/AMBIENTE_E_VARIAVEIS.md`:
  - `OPERATIONAL_ALERTS_WORKER_ENABLED`
  - `OPERATIONAL_ALERTS_SCAN_INTERVAL_MS`

### 2.3. Interface (`apps/merchant-web`)
- Evolução de `/inventory` com abas **Compras** (`purchases-tab.tsx` incluindo sub-visão **Comparação de preços** normalizada na unidade de referência), **Fornecedores** (`suppliers-tab.tsx`), **Reposição** (`replenishment-tab.tsx` com metas, arredondamento por embalagem, cópia de lista, encaminhamento de preparos físicos para Produção e criação assistida de rascunho de compra) e embalagens compostas no cadastro de apresentações.
- Central de alertas (`notification-center.tsx`) com abas **Pendências** e **Histórico**, contador real sem limite fixo de 40 itens, filtro por módulo, marcação de ciência/leitura distinta da resolução automática, configuração de limites operacionais da loja protegida por permissão e proteção contra corrida no carregamento das preferências da loja.

---

## 3. Evidências de Validação Local (após último ajuste de código)

| Suíte / Verificação | Resultado | Escopo / Observações |
|---|---|---|
| `pnpm.cmd install --frozen-lockfile` | PASS | Lockfile íntegro em 15 pacotes |
| `pnpm.cmd -r run build` | PASS | Todos os 14+1 workspaces compilados sem erros |
| `pnpm.cmd test` | PASS | `@saas/contracts`: 119/119; `@saas/api`: 501/501; raiz (env, headers, migration gate, segurança): 39/39 |
| `node scripts/check-env-docs.cjs` | PASS | `ENV_DOCS_CHECK_PASS files=6 dynamic_accesses=0` |
| `git diff --check` | PASS | Exit 0 |
| `node scripts/mvp18d-purchases-alerts-pg-test.cjs` | PASS | PG 17.11, 67 migrations, 89 checks (inclui P1 + concorrência real simultânea multi-sessão `balance -> queue`, `FOR SHARE` e aceitação concorrente), clean + upgrade `66→67` + PR `#75` 2 ordens |
| `node scripts/mvp21a-systemic-acl-pg-test.cjs` | PASS | `clean: 67`, `upgrade: 60->61->62->63->67`, 198 assinaturas, 159 relações, fail-closed |
| `node scripts/db-security-audit.cjs` | PASS | `DB_SECURITY_AUDIT_PASS PostgreSQL 17.11, 67 migrations`, `newFindings: []` |
| `node scripts/mvp18a-inventory-pg-test.cjs` | PASS | 270 checks, 67 migrations |
| `node scripts/mvp18b-recipes-pg-test.cjs` | PASS | Upgrade, ciclos, isolamento, ACL |
| `node scripts/mvp18c-production-pg-test.cjs` | PASS | Produção física, correção, isolamento |
| `node scripts/mvp18c-compat-pg-test.cjs` | PASS | Coexistência MVP-18C clean vs upgrade + donos mistos |
| `node scripts/mvp17-2-pizza-pg-test.cjs` | PASS | 215 checks, 67 migrations |
| `node scripts/mvp21a-native-push-pg-test.cjs` | PASS | 79 checks, 67 migrations |
| `node scripts/mvp18d-purchases-alerts-e2e.cjs` | PASS | Playwright Chromium real + Next.js + API + PostgREST + PG 17.11, 9 capturas |

**Evidências visuais validadas (Desktop claro/escuro 1440×900, Tablet 768×1024, Celular 390×844):**
- Central de alertas (pendências e limites da loja)
- Fornecedores e embalagem composta (`27 × 395 g`)
- Compra com frete, rascunho sem movimento, confirmação e comparação normalizada
- Reposição em tema claro, tema escuro desktop, tablet e celular sem overflow horizontal

---

## 4. Encerramento DEV, Contingência e Homologação (14/12/2026)

- **Integração:** PR `#85` integrada por squash na `main` em `1ccb4924c37e41ea7ec0837be8f47c499a707cee` (árvore `67402d5a082b0c9b9ad57af474cc7249a85cd88e`, blob da migration `64eb73bef7156cfb69e4fb71edcaa9f243c9ea81`, CIs pré-merge `49233937289`/`49233937480` e CI pós-merge `49238342341` — `SUCCESS`).
- **Backup e restauração fiel:** checkpoint cifrado `infra-dev01_20261214T075052Z.tar.gz.gpg` (`4.940.119` bytes, SHA-256 `dad1cc3551210e889c4b73ca26534d00273b692025126953d3a1bb20a17be970`, verificado externamente) restaurado com validação de `SHA256SUMS` na imagem `supabase/postgres:17.6.1.136` em container isolado (`--network none`), com ensaio completo da migration `#67` como `supabase_admin` (`67` migrations, `REHEARSAL_PASSED=true`).
- **Migration `#67` e contenção:** aplicada atomicamente como `supabase_admin` com parada da API Dokploy e pausa breve de `rest-1` e `storage-1`; gate final `67/67` (`pendingCount: 0`, `untrackedCount: 0`), PostgREST recarregado e fingerprints MD5 dos dados existentes 100% preservados.
- **Lacuna de contingência de webhooks:** durante a janela curta de aplicação da migration `#67`, o receptor temporário `pedehub-dev-inbox` não foi roteado/acionado; não há evidência de eventos externos capturados ou perdidos nesse intervalo, ficando registrada essa lacuna operacional para janelas futuras com tráfego externo ativo.
- **Publicação efetiva:** API Dokploy (`76gZMzgNE91jL716Qo9hk`, container `projeto-saas-delivery-dev-backend-api-oihlpm.1.wcrl63syaj5as1jjk4k9zdb6q`, `/api/health/ready` `200`, `/api/inventory/purchases` `401`) e Merchant Web Vercel (`dpl_J3ptZMx4ompqZeJb1AKvA2te76DD`, domínio `pedehub.vercel.app` confirmado no SHA funcional `1ccb4924c37e41ea7ec0837be8f47c499a707cee`).
- **Worker interno de alertas operacionais:** ativado exclusivamente `OPERATIONAL_ALERTS_WORKER_ENABLED=true` e `OPERATIONAL_ALERTS_SCAN_INTERVAL_MS=30000` (`0.13%` CPU, `88.95MiB / 5GiB`, zero deadlocks/erros, `0` alertas retroativos sobre pedidos legados), mantendo workers externos e bandeiras financeiras desligados.
- **Smoke e homologação humana:** smoke transacional controlado com rollback no Self-Hosted DEV aprovado (`SMOKE_ROLLBACK_PASSED=true`); homologação humana autenticada aprovada pelo responsável em 14/12/2026 com **14/14** itens do checklist.
- **Trello:** card oficial atualizado e marcado como concluído (`https://trello.com/c/7SqXkJ22`).
