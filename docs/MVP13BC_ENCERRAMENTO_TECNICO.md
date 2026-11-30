# Encerramento Técnico — MVP-13B/C (Mercado Pago, Pix, Split e Conciliação)

**Data de consolidação:** 30/11/2026  
**Branch:** `fix/mercadopago-production-payment-readiness`  
**Banco Cloud DEV:** `zuysaglsyixtxszmrlex` (`51/51` migrations sincronizadas; nenhuma migration adicional necessária neste encerramento)  
**Estado de governança:** `FINANCE_LEDGER_POSTING_ENABLED=false` (modo sombra preservado); pedidos históricos `#94` (`c9557fd496726091bf6d115032ea4055`) e `#171` (`06ed0a92f4270944a07ec4a5eb07d3c3`) preservados integralmente.

---

## 1. Funcionalidades Implementadas

- **MVP-13A / 13B (Pagamentos Pix Online e OAuth):**
  - `MercadoPagoPixProvider`, `PixPaymentsService`, `PaymentWebhooksController`, `PixOAuthCallbackController`.
  - OAuth multi-ambiente (`production` / `sandbox`) com PKCE, criptografia AES-256-GCM de tokens, `state_hash` em `payment_oauth_attempts` e fencing monotônico.
  - Resolução canônica de ambiente (`ONLINE_PIX_ENVIRONMENT`, padrão `production`, sem fallback silencioso), allowlist de piloto (`ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS` / `ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS`) e ativação/rollback imediato pelo Super Admin (`/api/platform/finance/mercadopago/accounts/:accountId/pilot-activation`).
  - Cobrança Pix idempotente (`X-Idempotency-Key`), webhook com validação HMAC `x-signature` + consulta autoritativa na Payments API, estorno total e parcial limitado ao saldo restante, e compatibilidade PostgREST v12 (`claimLeaseWithOrNull`).
- **MVP-13C / H6 (Conciliação e Release Reports):**
  - `ReleaseReportService` e `PixReconciliationService`: inspeção/preparo de configuração, solicitação assíncrona, recuperação transacional com lease/fencing, consulta de tarefa, download automático, parser CSV oficial, correlação estrita por `(tenant_id, store_id, provider_account_id, receiving_account_id)` e quarentena automática de registros não conclusivos.
  - Contabilização agregada independente da paginação (`aggregateReportLineCounts` em lotes de 1.000 linhas, sem truncar em 200 ou 1.000), distinguindo contagens comprovadas (`reconciled_rows`, `quarantined_rows`, `skipped_rows`, `conflicting_rows`, `duplicate_rows`) de eventual **diferença de contagem histórica não classificada (`unclassified_rows`)**, preservando `lineKey` canônica e sem `UPDATE` pós-finalização sem fencing. Detalhamento retorna apenas campos sanitizados (`diagnosticReason`, sem `raw_line` integral).
  - Interface comercial de **Demonstrativos importados** (`pix-reconciliation-panel.tsx`) com período, data de importação, origem, status distinto entre processamento técnico e revisão financeira, totais por categoria, valores relevantes e área expandível para identificadores técnicos.
  - Ponte financeira (`MercadoPagoFinanceBridgeService`) integrada à outbox e ao ledger do **MVP-10.6** (em modo sombra).

---

## 2. Funcionalidades Homologadas em Ambiente Real (Produção Controlada)

- OAuth real de produção (`verified_live_mode=true`, tokens criptografados, PKCE/state limpos).
- Geração e pagamento Pix real, recebimento de webhook real, estorno total real, split real (`application_fee`), conciliação pela Payments API, tarifa efetiva e liquidação do lojista.
- Configuração, geração assíncrona, recuperação transacional, consulta de tarefa, download automático, parser CSV real, importação automática e quarentena de evidências não conclusivas do **Release Report**:
  - **Job:** `e7e837db-8694-4a80-8d41-ce67c79a545b` (`completed` / `accepted`, 1 tentativa, `last_error = NULL`, concluído em 30/11/2026 às 04:31 UTC).
  - **Task ID:** `893560875` | **Report ID:** `69420430` | **Relatório interno:** `56e19a9c-3b73-448d-a624-4aaa7116795f`.
  - **Contabilização comprovada vs. diferença histórica não classificada:**
    - `total_rows = 7` (linhas recebidas do CSV), `persisted_rows = 5` (`2 skipped_non_charge` + `3 quarantined`), `reconciled_rows = 0`, `conflicting_rows = 0`.
    - `duplicate_rows` reflete apenas duplicatas comprovadas (`0` persistido no histórico anterior); a diferença de `2` linhas ausentes no relatório histórico `56e19a9c` é exibida explicitamente como **diferença histórica não classificada (`unclassified_rows = 2`)**, sem inferir nem inventar classificação como duplicata.

---

## 3. Funcionalidades Validadas em Ambiente Simulado (PostgreSQL 17.11 / Testes Automatizados / Playwright)

- Fluxo completo H1–H6 em API NestJS + PostgREST v12.2.3 + PostgreSQL 17.11 descartável (`mvp13b-h2-h6-real-api-test.cjs`).
- Auditoria de banco e concorrência H6 em PostgreSQL 17.11 (`h6-db-audit.cjs`: 51 migrations, RLS, RBAC, fencing V2, 6 claims concorrentes, retry de rejeição guardado, histórico diagnóstico, taxas conhecidas, deltas econômicos, proteção a estorno legado).
- Ciclo contábil completo no ledger MVP-10.6 em PostgreSQL 17.11 (`h6-ledger-runtime.cjs`): venda, reconhecimento de recebível, tarifa efetiva, liberação na carteira, comissão, estorno parcial, estorno total, reversão de comissão, tarifas não devolvidas, recuperação da outbox, replay, concorrência e ausência de dupla receita.
- Contabilização de linhas de demonstrativos (`h6-report-counting.test.ts`: prevenção de colisão intra-CSV e soma consistente `total = reconciled + quarantined + skipped + duplicate + conflicting + rejected`).
- Interface de conciliação e demonstrativos validada em navegador real via Playwright (`h6-ui-test.cjs`).

---

## 4. Tratamento do Modelo `reserve`, Comissão PedeHub e Limitações Documentadas

### 4.1 Modelo `reserve` no `release_report` (Pedido #94)
- No Pedido `#94`: bruto `399` centavos, comissão destinada ao PedeHub `20` centavos, tarifa efetiva na Payments API `4` centavos, líquido do lojista `375` centavos.
- No CSV oficial do `release_report`: `GROSS_AMOUNT = 399`, `MP_FEE_AMOUNT = -0.24` (`24` centavos), `NET_CREDIT_AMOUNT = 3.75` (`375` centavos), `SELLER_AMOUNT = 0.00`.
- **Evidência documental oficial:** conforme documentação do Mercado Pago (`released-money/report-fields` e `marketplace_sellers_sales`), o `release_report` padrão (`reserve`) não discrimina `MERCADOPAGO_FEE_AMOUNT` vs. `MARKETPLACE_FEE_AMOUNT` (campos exclusivos do relatório `marketplace_sellers_sales`).
- **Decisão segura aplicada:** manter a linha `reserve` em **quarentena** (`unsupported_record_type` / `reserve_report_requires_review`), preservar tarifa comprovada pela Payments API (`4` centavos), comissão contratual (`20` centavos) e líquido comprovado (`375` centavos), sem promover `24` centavos nem liberar valores automaticamente.

### 4.2 Liquidação da Comissão PedeHub
- Distinção preservada entre comissão contratual (`commission_cents`), comissão destinada pelo split, comissão a receber, comissão efetivamente liberada (`settled_platform_commission_cents`) e comissão revertida.
- Como o relatório do vendedor não comprova disponibilidade financeira na conta principal do PedeHub, `settled_platform_commission_cents` permanece **`NULL`** até homologação posterior por evidência independente na conta principal da plataforma (extrato/Release Report ou API da conta principal do PedeHub correlacionando `application_fee` recebida e eventual estorno proporcional), sem criar saldo fictício.

---

## 5. Dependências Externas Pendentes (Gates Comerciais — Não Bloqueantes do Encerramento Técnico)

1. Validação externa opcional de relatório `marketplace_sellers_sales` (ou confirmação oficial de composição do `MP_FEE_AMOUNT` no modelo `reserve`).
2. Comprovação independente de liquidação de `application_fee` na conta principal do PedeHub (`settled_platform_commission_cents`).
3. Estorno parcial real em produção (validado em simulação/PostgreSQL 17.11; pendente apenas execução comercial real se desejado).
4. Pré-requisitos operacionais do **MVP-10.6** no Cloud DEV para ativação do ledger (ver Seção 6).

---

## 6. Checklist Objetivo de Ativação do Ledger (MVP-10.6) e Liberação Comercial

Auditoria somente de leitura executada no Cloud DEV (`zuysaglsyixtxszmrlex`) para a Kigula Delivery (`bcef8278-6f97-4771-9aca-eca443e956c7`):

| Pré-requisito | Estado atual no DEV | Ação necessária |
| --- | --- | --- |
| Schema, outbox, triggers imutáveis e RPCs do ledger (`51/51`) | **Satisfeito** | — |
| Testes integrados de ciclo contábil em PostgreSQL 17.11 | **Satisfeito** | — |
| `FINANCE_LEDGER_POSTING_ENABLED=false` (modo sombra) | **Satisfeito** (`0` transações, `0` outbox) | Manter `false` até concluir itens pendentes abaixo |
| Cadastro canônico das contas (`finance_bank_accounts`) | **Pendente** (`3` contas todas com `canonical_type=marketplace_receivable`, inclusive `Caixa`) | Corrigir `canonical_type` de cada conta (`cash_register`, `bank_checking`, `marketplace_receivable`) |
| Regras de roteamento (`finance_receipt_routing_rules`) | **Pendente** (`0` regras cadastradas) | Cadastrar roteamento para Pix online, 99Food e caixa |
| Saldos de abertura auditados (`finance_opening_balances`) | **Pendente** (`0` registros) | Registrar saldos iniciais auditados na data de corte `D0` |
| Política de rollout e `D0` (`finance_ledger_rollout_policies`) | **Pendente** (`0` políticas) | Definir `D0` e habilitar política controlada por tenant antes de ligar `FINANCE_LEDGER_POSTING_ENABLED=true` |

---

## 7. Bloqueios Técnicos Reais

**Nenhum bloqueio técnico impeditivo.** Todas as correções de contabilização de linhas, interface de demonstrativos, segurança multi-tenant, idempotência financeira e preservação de histórico estão concluídas e validadas sem necessidade de nova migration.
