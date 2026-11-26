# Gate de homologação Mercado Pago — após o MVP-13C

**Estado em 26/11/2026.** H1 OAuth real de produção homologado na Kigula Delivery (`tenantId: bcef8278-6f97-4771-9aca-eca443e956c7`, `storeId: 0fb3ab67-2203-46b8-96d6-4b066506bfcc`). O [PR #53](https://github.com/emersoonlopes93/sistema-saas-delivery/pull/53) está em revisão técnica. H2–H6 aguardam homologação externa.
**Base de código:** `main@ff5ceba231f287d93ff0b4e368f89156cf105eda` (PR #52 integrada, CI `45871390370` SUCCESS).
**Banco de desenvolvimento:** Supabase Cloud DEV `zuysaglsyixtxszmrlex`, **48/48 migrations**; **Supabase self-hosted fora de escopo**.
**Interface:** painel de conciliação Pix habilitado somente no Vercel Production do `merchant-web`; API Dokploy publicada.
**Restrição central:** manter `ONLINE_PIX_CHECKOUT_ENABLED=false` e `FINANCE_LEDGER_POSTING_ENABLED=false` até autorização de ativação do piloto no Dokploy; `nativeSplit` permanece `'unknown'`.

## 1. Distinção de marcos

- **Concluído e homologado (H1):** OAuth real de produção na Kigula Delivery (`auth_status=authorized`, `verified_live_mode=true`, token criptografado presente, `state` e PKCE limpos). Conta `sandbox` permanece sem homologação externa.
- A oferta no checkout e as novas cobranças nas rotas pública e autenticada usam o ambiente explícito e exigem a presença do tenant e da loja nas duas listas do piloto. Utilizam a conta Mercado Pago exata da unidade, com OAuth verificado e liberação administrativa.
- A habilitação administrativa exige motivo, registro prévio de auditoria e uma atualização condicionada ao estado da conta. O lojista controla `pix_enabled` depois que o Super Admin libera provedor e tenant.
- A cobrança em recuperação retoma a conta e o vendedor originais, e o estorno verifica a mesma identidade antes de enviar a operação. A correção PostgREST v12 em `claimLeaseWithOrNull` cobre cobrança, webhook e estorno.
- **Ainda não comprovado externamente (H2–H6):** cobrança Pix real em produção na Kigula, webhook real, estorno parcial/total real, tarifa efetiva, liquidação, Release Report e split nativo com `application_fee`.
- **Não autorizado neste ciclo:** liberação comercial geral para outras lojas/tenants ou ativação do ledger definitivo (`FINANCE_LEDGER_POSTING_ENABLED=true`).

## 2. Pré-requisitos — Gate H0 (somente leitura)

1. Confirmar `main`, CI, deployment da API e do painel, Supabase Cloud DEV 36/36, isolamento tenant/loja e estado fail-closed.
2. Revisar os contratos `packages/contracts/src/payment-provider.ts` e `pix-split.ts`; adapter `apps/api/src/modules/payments/mercado-pago.pix.provider.ts`; serviços `pix-payments.service.ts`, `pix-reconciliation.service.ts`; controllers, webhook e runner finito de recuperação.
3. Conferir a documentação oficial **atual** do Mercado Pago sobre contas de teste, Pix, OAuth, notificações, estornos, split 1:1 e relatórios. Não inferir que o sandbox suporta cada cenário: registrar limitações por produto/conta.
4. Inventariar pré-requisitos de aplicação de teste, seller/payer de teste, credenciais, URL de callback, webhook e segredo de assinatura; registrar somente presença/ausência, ambiente e escopo, **nunca valores secretos**.
5. Definir ambiente isolado com base descartável, snapshots/backup recuperáveis e endpoints não comerciais; sem reutilizar credenciais de produção. Qualquer escrita em Supabase DEV ou provedor requer nova autorização explícita.
6. Definir observabilidade: IDs de correlação, idempotência, eventos e relatórios; logs sem token, QR Pix, dados pessoais ou segredos. Preparar procedimento de interrupção e restauração.
7. Verificar que `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `'unknown'` e todas as flags operacionais de Pix/split/workers continuam desativadas.

**Saída H0:** inventário de pendências e matriz de capacidade do sandbox; GO/NO-GO para **preparar** ambiente de testes, sem acionar o provedor.

## 3. Matriz de homologação proposta (cada execução requer autorização separada)

| Gate | Cenários obrigatórios | Evidência mínima | Critério de bloqueio |
| --- | --- | --- | --- |
| **H1 — OAuth e identidade** | `state` + PKCE, callback, vínculo seller/tenant/store, `live_mode`, code replay, renovação/rotação, duas sessões concorrentes e reautorização | Identidade da conta consultada independentemente, escopo, timestamps, falhas/retries e isolamento sem tokens | Conta/ambiente divergente, token incerto, replay aceito ou vazamento de escopo |
| **H2 — Cobrança Pix** | `POST /v1/payments` com `X-Idempotency-Key`, QR/expiração, retry/timeout/unknown, moeda BRL, pagamento pendente/aprovado/expirado quando suportado | IDs anonimizados, valores de teste, chave idempotente mascarada, resposta autoritativa e ausência de duplicidade | Criação duplicada, confirmação sem fonte autoritativa ou capacidade do sandbox não comprovada |
| **H3 — Webhooks e concorrência** | HMAC `x-signature`/`x-request-id`/`data.id`, assinatura inválida, replay, ordem invertida, 503/reentrega, leases/fencing, isolamento tenant/store | Logs redigidos, eventos e hashes, efeitos financeiros exatamente uma vez | ACK falso, processamento cruzado, replay com efeitos duplicados ou estado incerto tratado como sucesso |
| **H4 — Estornos** | Total e parcial, resposta pendente, timeout, recibos externos, webhook antes/depois da resposta, reembolso repetido e comissão | IDs de estorno, estados externos e locais, ledger antes/depois, reversão idempotente | Estorno duplicado, perda de correlação, regressão financeira ou compensação inventada |
| **H5 — Split Pix** | Seller/payer teste, `application_fee`, tarifa do gateway, líquido do vendedor, reembolsos e diferenças de capacidades | Evidência autoritativa do provedor por conta e cenário; confronto com `commission_snapshot` | **Manter `nativeSplit='unknown'`** se não houver prova real, inclusive se o sandbox não suportar o cenário |
| **H6 — Liquidação e relatórios** | `fee_details`, `money_release_status`, `money_release_date`, `net_received_amount`; Release Report oficial (tarefa/download CSV), linhas, `SOURCE_ID`/`EXTERNAL_REFERENCE`, deduplicação e quarentena | Amostra sanitizada do layout, IDs de tarefa, mapeamento por cobrança, valores brutos/taxas/líquidos/estornos e timestamps | Não inventar tarifa/líquido quando `NULL`; não promover CSV manual a prova autoritativa |

A ordem H1→H6 é sugerida, mas a execução deve ser dividida em mudanças pequenas e reversíveis. Se o sandbox não permitir Pix liquidado ou split real, registrar **não homologado** e definir teste controlado posterior, sem falsificar evidências.

## 4. Gates de segurança e integridade

- **Multi-tenant:** cada leitura/escrita usa `tenant_id` e `store_id` do contexto autenticado, sem dados de outra unidade; RBAC e entitlement preservados.
- **Idempotência:** a mesma tentativa financeira mantém a chave original; timeout ou `unknown` não autoriza nova chave nem cobrança/estorno compensatório.
- **Ledger:** não há dupla comissão, dupla confirmação, liquidação com prova de origem não verificada nem regressão de saldo; divergências ficam em quarentena.
- **Procedência:** upload HTTP de CSV permanece `manual_upload_fixture` em quarentena, nunca prova de liquidação; evidência do provedor exige validação de conta, identidade e integridade.
- **Credenciais:** somente backend/cofre; `NEXT_PUBLIC_*` não pode conter segredos. OAuth e webhooks reais exigem segregação de ambientes e aprovação.
- **Recuperação:** testar reprocessamento finito e reversível em ambiente isolado; não agendar `pix-webhook-recovery.runner.ts` nem ativar polling em produção por inferência.
- **Isolamento de escopo:** PR #20 iFood permanece Draft; nenhuma alteração em Vercel, Dokploy, Supabase self-hosted, migrations ou feature flags sem autorização.

## 5. Relatório final esperado

Para cada gate, registrar: ambiente/contas de teste (sem segredos), versão do código, data, casos executados, resultados e falhas, evidência externa redigida, diferenças banco/provedor, risco residual e **GO/NO-GO individual**.

A aprovação de H0–H6 **não ativa automaticamente Pix/split**. Ativação operacional futura requer plano de rollout por tenant/loja, observabilidade, limites, rollback e autorização específica; MVP-13D (planos/assinaturas) permanece independente e não iniciado.

## 6. Configuração do Piloto H2–H6 (Kigula Delivery) e Rollback Imediato

Para executar a homologação controlada **H2–H6** exclusivamente na Kigula Delivery (após merge, deploy e autorização explícita de flags no Dokploy):

1. **Variáveis de ambiente na API (Dokploy):**
   - `ONLINE_PIX_ENVIRONMENT=production` (explícito para a conta real da Kigula)
   - `ONLINE_PIX_CHECKOUT_ALLOWED_TENANT_IDS=bcef8278-6f97-4771-9aca-eca443e956c7`
   - `ONLINE_PIX_CHECKOUT_ALLOWED_STORE_IDS=0fb3ab67-2203-46b8-96d6-4b066506bfcc`
   - `ONLINE_PIX_CHECKOUT_ENABLED=true` (somente durante a janela de homologação)
   - `FINANCE_LEDGER_POSTING_ENABLED=false` (modo sombra preservado)
2. **Habilitação controlada da conta:**
   - Super Admin executa `POST /api/platform/finance/mercadopago/accounts/:accountId/pilot-activation` com `{ "providerEnabled": true, "tenantEnabled": true, "reason": "Piloto H2-H6 Kigula" }`.
   - O lojista habilita Pix em `POST /api/payments/online/providers/mercado_pago/configure` com `{ "environment": "production", "pixEnabled": true }`. A modalidade Pix também precisa estar habilitada nas configurações de pedidos da loja.
   - Durante H2/H3, verificar `nativeSplit=unknown`, `split_enabled=false`, `allow_ledger_receivable=false` e `FINANCE_LEDGER_POSTING_ENABLED=false`. As cobranças do teste devem registrar `split_strategy = 'none'` e `commission_cents = 0`.
3. **Pausa e acompanhamento de cobranças existentes**
   - O Super Admin chama `POST /api/platform/finance/mercadopago/accounts/:accountId/pilot-activation` com `{ "providerEnabled": false, "tenantEnabled": false, "reason": "Pausa do piloto Kigula" }`. A operação zera as três flags da conta na mesma atualização. Funciona com a chave global desligada enquanto as listas e o ambiente identificarem a conta do piloto. O campo `auditRecorded` indica a gravação do resultado da operação.
   - Para suspender a criação em toda a API, definir `ONLINE_PIX_CHECKOUT_ENABLED=false` no Dokploy e reiniciar as instâncias. Uma lista vazia também impede novas cobranças. O bloqueio emergencial da conta continua disponível pelo endpoint dedicado.
   - Conferir que `onlinePixEnabled` volta a `false`, que novas cobranças são rejeitadas e que pedidos com cobrança já registrada continuam consultáveis pelo token público. Acompanhar no provedor as requisições que já tinham sido enviadas no instante da pausa.
