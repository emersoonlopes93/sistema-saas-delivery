# Gates de ativação — Mercado Pago Pix/split e 99Food Financial API
**Inventário somente leitura, 24/11/2026 | `main@18ac7a4b`. Nenhuma integração financeira foi ativada por este relatório.**

## 1. Evidência remota — Supabase Cloud DEV `zuysaglsyixtxszmrlex`

- Projeto `ACTIVE_HEALTHY`, **40 migrations** aplicadas, última `20261123120000`.
- **Mercado Pago:** tabela `payment_provider_accounts` sem contas; `payment_charges=0`; `platform_commission_entries=0`. **`platform_settings.pix_split_enabled=false`, `external_billing_enabled=false` e `auto_charge_enabled=false`; há 1 regra e 1 versão de comissão cadastradas.** Nunca interpretar ausência de contas como prova de `nativeSplit=verified`.
- **99Food:** 2 conexões `integration_connections` `provider='99food'`, ambiente `production`, status `connected` e `enabled=true`, porém `financial_api_enabled=false` **e** `financial_api_authorized=false` em ambas. `marketplace_financial_sync_runs=0`, `marketplace_financial_bill_entries=0`, `marketplace_financial_settlements=0`.
- Não foi verificado que o Supabase self-hosted (se houver) ou outro banco de produção contenha a mesma sequência/dados. Nenhum dado de loja nem segredo foi lido para este relatório.
- As flags efetivas do processo backend no Dokploy **não foram lidas**: o conector disponível mostra a aplicação/deploy, mas não expõe inventário de variáveis runtime. Código e `.env.example` adotam `false` para as features financeiras; **não usar isso como verificação remota do processo**.

## 2. Mercado Pago — Split Pix: estado e como preparar homologação

### Implementado
- MVP-13A: contratos puros, regras por tenant e versões, cálculo de comissão, `nativeSplit ∈ {unknown, unsupported, verified}`, estratégia explícita `native_split` ou `ledger_receivable`.
- MVP-13B: `MercadoPagoPixProvider`, OAuth vendedor com PKCE/state, tokens criptografados, webhooks HMAC, Pix `POST /v1/payments`, refund, ledger, RLS/idempotência.
- MVP-13C: conciliação e quarentena de CSV manual, Releases Report, backoffice visual ligado em Production. A flag de **painel** não ativa cobrança/split.
- Comissão global inicial versionada: **20 centavos por Pix elegível**, não cobrado de Pix manual, e nunca assumir receita liquidada sem evidência.

### Bloqueios reais do código
- `PixPaymentsService.createOnlinePixCharge` procura conta `mercado_pago` com `environment='sandbox'` e exige `verified_live_mode=false`. O fluxo atual é **sandbox-only**. Outros caminhos de webhook, refund e recuperação também rejeitam conta não-sandbox.
- `payment_provider_accounts` inicia flags `provider_enabled=false`, `tenant_enabled=false`, `pix_enabled=false`, `split_enabled=false`, `allow_ledger_receivable=false`; conta sem flags elegíveis retorna `403`.
- `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `unknown`; adapter só envia `application_fee` ao Mercado Pago com `nativeSplitVerified=true` comprovado. A presença do campo no código não prova split Pix executado no provedor.
- Não há contas Mercado Pago no Cloud DEV; nenhuma cobrança Pix online ou comissão recebida.
- `ledger_receivable` é **recebível interno separado**, não transferência automática: exige aprovação comercial explícita e não substitui split real.

### Procedimento seguro (NÃO executado)
1. **Gate H0 — leitura:** verificar conta/comercial marketplace Mercado Pago, app OAuth, seller/payer de teste, política de Pix 1:1 e disponibilidade real de `application_fee`; consultar docs oficiais e contrato específico.
2. **Gate H1 — ambiente segregado:** preparar `PAYMENTS_ENCRYPTION_KEY`, `MERCADO_PAGO_CLIENT_ID`, `MERCADO_PAGO_CLIENT_SECRET`, `MERCADO_PAGO_REDIRECT_URI`, `MERCADO_PAGO_WEBHOOK_SECRET` no **backend**; não usar `NEXT_PUBLIC_*`, nem imprimir valores.
3. **Gate H2 — OAuth sandbox:** chamar `POST /api/payments/online/providers/mercado_pago/oauth/start` e `.../complete` autenticados com `INTEGRATIONS_MANAGE`; conferir `GET /api/payments/online/providers/mercado_pago/account?environment=sandbox` na loja fixture e `verified_live_mode=false`.
4. **Gate H3 — autorização de ativação com RBAC:** após prova sandbox, habilitar somente a conta/loja teste as flags explícitas `provider_enabled`, `tenant_enabled`, `pix_enabled` por procedimento privilegiado auditado, **sem SQL ad hoc ou alteração geral de produção**. Não existe autorização para ligar flags neste levantamento.
5. **Gate H4 — Pix / idempotência:** criar pedido fixture com forma Pix e conferir `POST /api/payments/online/pix/charges`, QR, expiração, webhook assinado, reentregas, retry/timeout, confirmação e proibição de efeito duplicado.
6. **Gate H5 — split `application_fee`:** executar cenários sandbox onde o provedor **de fato** suporte Pix split, conferir valor e recebimento nas duas contas, taxas, `application_fee` e estornos. Só registrar `nativeSplit='verified'` com evidência externa, autorização específica e revisão. Se sandbox não suporta, marcar `NÃO HOMOLOGADO` e **não** forçar capacidades.
7. **Gate H6 — conciliação:** validar Release Report oficial, fonte autoritativa, `money_release_status`, `money_release_date`, líquido liquidado; CSV HTTP manual permanece não verificado.
8. **Rollout real:** requer desenvolvimento/revisão adicional para sair do bloqueio sandbox-only, contrato/compliance, credenciais produção, monitoramento, rollback, limites e aprovação explícita. **Não ativar dinheiro real** apenas alterando variáveis.

Fontes oficiais: [Mercado Pago — requisitos 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/prerequisites), [integração 1:1 e application_fee](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/integration-configuration/integrate-marketplace). É necessário confirmar elegibilidade específica de Pix junto ao provedor, não inferir de exemplos genéricos de checkout.

## 3. 99Food Financial API v3: estado e ativação controlada

### Implementado
- Cliente de `GET /v3/finance/finance/getShopBillDetail` (lançamentos) e `GET /v3/finance/finance/getShopBillWeek` (repasses); autenticação financeira, paginação, precisão de inteiros monetários, retries, date windows.
- Migration #38: tabelas de bills, revisions, settlements, day payments e fila durável com idempotência, lease/fencing, checkpoints, `dead_letter`; RLS estrita; dados financeiros separados de confirmação de banco.
- Serviços NestJS, hooks `order_activity`/scheduled e painel real `/finance/reconciliation`. `FINANCE_VIEW` para ler; `FINANCE_MANAGE` para preferências e sincronização.
- Testes isolados e E2E com provedor simulado realizados durante desenvolvimento; **nenhuma prova de API externa financeira nas contas atuais**.

### Gates concretos
- As **2 lojas 99Food operacionais conectadas** ainda não autorizaram escopo financeiro externo; `financial_api_authorized=false` nas duas.
- `PUT /api/finance/marketplaces/99food/connections/:connectionId/financial-preference` muda **somente** `financial_api_enabled`, não a autorização do provedor. Atualmente o controller `Food99FinancialController` **não implementa** `PUT .../financial-authorization`, apesar de esse caminho aparecer em documentação anterior. **Não inventar essa rota nem fazer UPDATE direto para simular prova externa.**
- `POST /api/finance/marketplaces/99food/sync` só fica efetivo quando `authorizationState='ready'`: flag global ativa, credenciais de plataforma, conexão operacional ativa, preferência da loja habilitada e autorização financeira externa verdadeira. Estado inicial atual das lojas: **authorization_required** quando a flag for ativada.
- Worker compartilhado `IntegrationsSyncWorker`: código o inicia salvo se `NODE_ENV=test` **ou** `INTEGRATIONS_WORKER_ENABLED === 'false'`. A variável **ausente** não equivale a desabilitada. Esse worker também processa integrações de pedidos; não ligar indiscriminadamente.
- `NINE9FOOD_FINANCIAL_API_ENABLED` é flag principal; `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED` exige também a principal. Dados de API financeira **não** confirmam recebimento bancário: `bank_confirmed=false` por constraint.

### Procedimento por gates (NÃO executado)
1. **G0 inventário**: verificar ambiente efetivo do banco/backend, documentação de escopo v3 e autorização financeira **real da 99Food** para app e duas lojas; obter acesso homologação aprovado pelo provedor.
2. **G1 completar produto de autorização**: implementar fluxo **privilegiado, auditável e revogável** que, após evidência verificável do provedor, concede `financial_api_authorized` à conexão correta; consentimento/escopo financeiro não podem ser inferidos de OAuth operacional. Corrigir documentação e testar RBAC, loja/tenant, auditoria e revogação. **Este é um gap do código atual.**
3. **G2 configurar credenciais no Dokploy**: `NINE9FOOD_APP_ID`, `NINE9FOOD_CLIENT_SECRET`, `INTEGRATIONS_ENCRYPTION_KEY` quando necessário; `NINE9FOOD_FINANCIAL_CONTRACT_VERSION=v3`, base/sandbox validada e rotas oficiais conferidas. Segredos privados apenas em backend. Não trocar credenciais da integração operacional sem snapshot/rollback.
4. **G3 homologação passiva**: manter explicitamente `INTEGRATIONS_WORKER_ENABLED=false`, `NINE9FOOD_FINANCIAL_API_ENABLED=false`, `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false` enquanto G0–G2 não forem concluídos. Validar `GET /api/finance/marketplaces/99food/status` na loja teste sem PII.
5. **G4 manual controlado**: após credenciais, autorização externa verificada, consentimento/preferência da loja e aprovação específica, habilitar **somente** `NINE9FOOD_FINANCIAL_API_ENABLED=true`, manter `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=false`, selecionar janela pequena com fixture/loja de teste, `POST /api/finance/marketplaces/99food/sync`, executar worker isolado de homologação e conferir `sync-runs`, `reconciliation`, `settlements/:id`. Atenção: enfileirar com worker desligado **não** processa o job; planejar ativação temporária limitada e protegida.
6. **G5 validar números**: comparar faturas e repasses oficiais 99Food com banco, pedidos importados, IDs lossless, taxa, descontos, reversões, carry-over e diferença por dia/semana; garantir que a API nunca converte repasse previsto em recebimento bancário confirmado.
7. **G6 auto-sync controlado**: só após G4–G5 passarem, considerar `NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED=true` e `INTEGRATIONS_WORKER_ENABLED=true`, com isolamento do worker compartilhado, cadência, dead letters, logs sem segredos, alertas, rollback e autorização separada.

**Endereço da UI:** `https://pedehub.vercel.app/finance/reconciliation` → painel **99Food — Financial API Automática**. O botão “Solicitar Habilitação Financeira” indica intenção da loja; não equivale à autorização da 99Food. “Sincronizar Período” somente funciona com `authorizationState='ready'`.

**Lembrete:** autorizar operações financeiras, alterar environment no Dokploy, executar jobs da fila e aplicar migrations são ações separadas e **não foram feitas** nesta auditoria.

## 4. Decisões pendentes para o responsável

- Mercado Pago: disponibilidade contratual de split Pix para marketplace, vendedor de teste, CPF/CNPJ e exigências de compliance; política de tarifa/estorno.
- 99Food: como obter e comprovar a autorização **financeira** por loja para o app; quem aprova, onde registrar prova e como revogar.
- Banco runtime: confirmar se API do Dokploy usa exatamente Supabase Cloud DEV identificado ou instância distinta antes de qualquer mutação ou experimento externo.
- Autorizar os gates de testes **read-only** separadamente de flags, dinheiro real, workers e deploys.

**Referências internas:** [Roadmap oficial](ROADMAP.md), [MVP-13C Gate MP](MVP13C_GATE_HOMOLOGACAO_MERCADO_PAGO.md), [MVP-10.5](MVP10_5_99FOOD_FINANCIAL_API.md).
