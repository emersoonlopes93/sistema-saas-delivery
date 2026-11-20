# MVP-13B — Fundação Transacional Pix e Integração Mercado Pago

**Status:** Implementado localmente na branch `feat/mvp13b-mercadopago-pix-foundation` (aguardando revisão, homologação controlada com credenciais de teste e autorização para commit/PR/migration).
**Provedor inicial:** `mercado_pago` (`PREFERRED_PAYMENT_PROVIDER_CODE = 'mercado_pago'`)
**Ativação em produção:** **Desativada por padrão** (todas as flags operacionais `false` — fail-closed).

---

## 1. Arquitetura Multi-Gateway e Componentes Implementados

A implementação segue o contrato de domínio definido no MVP-13A (`packages/contracts/src/payment-provider.ts` e `packages/contracts/src/pix-split.ts`), sem acoplar o domínio ao SDK ou formato HTTP do Mercado Pago:

- **Registro de provedores (`apps/api/src/modules/payments/payment-provider.registry.ts`):** resolve o provedor pelo `provider_code` gravado na cobrança (`resolveChargeProviderCode`) ou usa `mercado_pago` como preferencial. Provedores desconhecidos ou desativados retornam `createDisabledPixProvider`.
- **Adapter Mercado Pago (`apps/api/src/modules/payments/mercado-pago.pix.provider.ts`):** implementa `PixPaymentProvider`:
  - `createPixCharge` / `createPixChargeDetailed`: `POST /v1/payments` com `payment_method_id: "pix"`, `X-Idempotency-Key`, conversão segura de centavos inteiros para decimal BRL, `date_of_expiration`, extração de `point_of_interaction.transaction_data` (`qr_code`, `qr_code_base64`, `ticket_url`) e normalização de erros HTTP/429/timeout.
  - `getPixCharge` / `getPixChargeDetailed`: `GET /v1/payments/{id}` usado como fonte da verdade após webhooks.
  - `refundPixCharge`: `POST /v1/payments/{id}/refunds` com `X-Idempotency-Key` e `X-Render-In-Process-Refunds: true` (suporte a estorno total `{}` e parcial `{ amount }`).
  - `verifyWebhookSignature` / `parseWebhook`: validação HMAC-SHA256 sobre `x-signature` (`ts=...,v1=...`), `x-request-id` e `data.id` (com normalização lowercase para IDs alfanuméricos, `timingSafeEqual` e janela de expiração `ts`).
  - OAuth 2.0: `buildAuthorizationUrl` (com `state` + PKCE `S256`), `exchangeAuthorizationCode` e `refreshAccessToken` (com rotação de `refresh_token`).
- **Criptografia de credenciais (`apps/api/src/modules/payments/payment-secrets.crypto.ts`):** AES-256-GCM com AAD (`tenantId:storeId:providerCode:field`) e suporte a rotação via `PAYMENTS_ENCRYPTION_KEY` / `PAYMENTS_ENCRYPTION_PREVIOUS_KEYS` (fallback controlado para `INTEGRATIONS_ENCRYPTION_KEY`). Bloqueia fail-closed se não houver chave configurada.
- **Serviço transacional (`apps/api/src/modules/payments/pix-payments.service.ts`):** orquestra OAuth, resolução de regras de comissão, criação idempotente de cobranças Pix, ingestão segura de webhooks (deduplicação, detecção de duplicidade conflitante, resolução de identidade no backend, consulta ao provedor, quarentena em divergência de valor/estado) e estornos.
- **Controllers (`apps/api/src/modules/payments/pix-payments.controller.ts` e `payment-webhooks.controller.ts`):**
  - `POST /api/public/payments/webhooks/mercado-pago`: endpoint público com extração de `rawBody` e validação estrita `x-signature`.
  - `/api/payments/online/...`: rotas protegidas por `AuthGuard`, `TenantGuard`, `StoreGuard`, `PermissionsGuard`, `EntitlementsGuard` (`INTEGRATIONS_VIEW` / `INTEGRATIONS_MANAGE` para OAuth e `FINANCE_MANAGE` para cobranças/estornos internos).

---

## 2. Achados Oficiais da Documentação Mercado Pago

1. **Payments API Pix (`POST /v1/payments`):** cria cobranças Pix com `transaction_amount`, `payment_method_id: "pix"`, `date_of_expiration` (padrão 24h, configurável entre 30 min e 30 dias) e header `X-Idempotency-Key`. Retorna `point_of_interaction.transaction_data` (`qr_code`, `qr_code_base64`, `ticket_url`).
2. **Split 1:1 (`application_fee`):** documentado para `/v1/payments` usando o `access_token` do vendedor obtido via OAuth; a tarifa do Mercado Pago incide primeiro e `application_fee` é deduzida do restante do vendedor. **Importante:** como ainda não foi executada homologação real em conta de teste Pix do projeto, `MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit` permanece `'unknown'` e `application_fee` só é enviado se `nativeSplit === 'verified'`.
3. **OAuth 2.0 + PKCE + `state`:** autorização em `https://auth.mercadopago.com.br/authorization` (`code` válido por 10 min, uso único) e troca/renovação em `POST /oauth/token`. O `oauth_state_hash` é consumido atomicamente antes da troca do código (prevenindo replay concorrente), e a renovação via `refresh_token` (validade ~180 dias) usa lock *single-flight* + recarga otimista no banco para evitar perda de rotação entre lojas/instâncias.
4. **Webhooks `x-signature`:** header `x-signature: ts=<unix>,v1=<hmac_sha256>` calculado sobre o manifesto `id:{data.id};request-id:{x-request-id};ts:{ts};` usando a Secret Key de webhooks da **Aplicação Mercado Pago** (`MERCADO_PAGO_WEBHOOK_SECRET`, escopo plataforma/aplicação — distinta das credenciais OAuth de cada vendedor). Falhas transitórias na consulta autoritativa retornam erro HTTP (503) para preservar reentrega, e eventos `failed` são elegíveis para reprocessamento idempotente.
5. **Reembolsos (`POST /v1/payments/{id}/refunds`):** aceita body vazio `{}` (total) ou `{ "amount": ... }` (parcial), com header `X-Render-In-Process-Refunds: true` para tratar contingências assíncronas do Pix.

---

## 3. Banco de Dados Local (Migration `20261119120000`)

Arquivo: `supabase/migrations/20261119120000_mvp13b_pix_payments_and_mercadopago_foundation.sql` (não aplicada em ambiente remoto).

- `payment_provider_accounts`: contas OAuth por tenant/loja/ambiente, tokens criptografados, `oauth_state_hash`, `oauth_code_verifier_enc`, `verified_capabilities` e 7 flags de ativação (todas `false` por padrão).
- `payment_charges`: tentativas de cobrança Pix com `commission_snapshot` imutável, `split_strategy`, `commission_cents`, `merchant_net_cents` (líquido **estimado** antes da tarifa do gateway), `gateway_fee_cents` (`NULL` até evidência), `settled_merchant_net_cents` (`NULL` até liquidação real), `receiving_account_id` e índices parciais únicos que permitem múltiplas tentativas históricas por `payment_record_id`, mas **impedem duas confirmações financeiras válidas** para o mesmo pedido ou registro de pagamento.
- `payment_provider_events`: registro separado de `payment_events` (MVP-05), com `UNIQUE (provider_code, provider_event_id)`, `content_hash` SHA-256, `signature_verified`, `processing_status` (`received`, `processed`, `ignored_duplicate`, `conflicting_duplicate`, `quarantined`, `failed`) e `quarantine_reason`.
- `platform_commission_rules` / `platform_commission_rule_versions`: versionamento de regras configuráveis, com seed inicial `pix_default_fixed` v1 = **20 centavos (`BRL`)**.
- `platform_commission_entries`: ledger idempotente (`accrued`, `processed`, `settled`, `reversed`, `credit_due`, `gateway_fee`).
- **RLS + RPCs `SECURITY DEFINER` (`SET search_path = ''`):** `REVOKE ALL` de `PUBLIC, anon, authenticated` e RPCs atômicas `confirm_online_pix_charge` (exige `p_allow_late_confirmation = true` para cobranças expiradas, bloqueia `canceled`, bloqueia pedidos de marketplace e rejeita `'settled'` na confirmação) e `refund_online_pix_charge` (atualizando `payment_charges`, `payment_records`, `orders`, `payment_events` e `platform_commission_entries` sob `FOR UPDATE`).

---

## 4. O Que Permanece Desativado e Próximos Passos

- **Checkout público Pix online**, **split automático em produção**, **cobrança de comissões acumuladas (`ledger_receivable`)**, **SaaS Admin UI** e **cartão online** permanecem **desativados**.
- Fluxos manuais MVP-05 (Pix manual, dinheiro, cartão na entrega) e integrações de marketplaces (99Food / iFood) permanecem intocados.
- **Próximo passo após revisão:** homologação controlada com credenciais de teste Mercado Pago (sandbox / test users) para validar empiricamente `nativeSplit` com Pix + `application_fee` antes de qualquer ativação.

## Auditoria corretiva local — 20/11/2026

Base preservada: `c543f1e8daf2b880bf8f18bf53390bd6161b8205`, branch `feat/mvp13b-mercadopago-pix-foundation`. Nenhum commit, push, alteração do PR, deploy ou escrita em Supabase remoto nesta rodada. Flags continuam desligadas. Este checkpoint supera as afirmações anteriores de segurança distribuída apenas onde há evidência nova.

Alterações locais:

- `pix-payments.service.ts`: eventos received/failed/processing podem ser retomados; lease atômico com prazo e token, 503 em disputa e falha de conclusão; erro financeiro não recebe ACK de sucesso. Cobrança usa estado unknown, payload original persistido e lease de criação; mesma chave retenta, índice mantém exclusão de tentativa desconhecida. OAuth usa lease/CAS e verifica persistência; falha de renovação não retorna token expirado. Tarifas falham sem regra persistida vigente, rejeitam tipos não suportados e preservam snapshot existente.
- `mercado-pago.pix.provider.ts`: e-mail fictício removido; OAuth exige live_mode explícito; normalização conserva moeda, meio, referência e ambiente; reembolso pendente não é confirmado localmente. Serviço compara identidade, valor, BRL, Pix, pedido, recebedor e ambiente antes de confirmar.
- Migration #35: leases, estado unknown e payload original; total de reembolso monotônico; RPC financeira documentada como total acumulado; nova tabela de operações com chave/ID externo e RPC de conclusão sob lock; comissão fixa só reverte em estorno total. Migrations históricas intocadas.
- `mvp13b-pix-mercadopago.test.ts`: regressão de recebimento persistido após crash, lease ocupado, regras ausentes/vencidas/incompatíveis, resposta pendente de reembolso e fixtures de identidade completas.
- `scripts/mvp13b-audit-isolated.cjs` e `scripts/mvp13b-refund-audit.sql`: 35 migrations do zero em PostgreSQL 17.11, segurança de grants/RLS, reembolsos 200→500→1000, replay, regressão rejeitada, isolamento tenant, comissão única e concorrência de leases.

Limitações bloqueantes ainda abertas (não declarar a implementação concluída):

1. Cobertura de falhas em cada fronteira externa/persistência de criação ainda precisa demonstrar timeout antes/depois da aceitação e resposta perdida com o mesmo payload.
2. Reconciliação entre webhook de reembolso e operação local pendente precisa de total autoritativo e correlação por ID externo; o webhook ainda infere total pelo status refunded. Uma operação externa confirmada com persistência local perdida não pode receber GO sem esse teste.
3. Lease expirado exige comprovação de fencing nas mutações intermediárias do webhook; a proteção atual da conclusão não prova proteção de todas as escritas tardias.
4. OAuth rotacionado externamente com resposta perdida exige procedimento explícito de recuperação/reautorização e testes de duas réplicas do serviço, além da corrida SQL do lease.
5. Verificação de sandbox está baseada no live_mode recebido via OAuth, mantido com CAS; falta comprovar a identidade real da conta em consulta autoritativa independente e testar divergência token/conta.
6. Faltam testes completos de isenção por tenant/reajuste e todas as falhas de persistência solicitadas. Não houve homologação real Mercado Pago.

Decisões: **NO-GO para commit/atualização do PR #26** e **NO-GO separado para migration #35 no DEV**, até resolver e comprovar os itens acima. Trabalho local preservado para continuidade; nenhuma autorização de publicação ou ativação foi inferida.

Resultados efetivamente executados nesta rodada:

- Build completo monorepo: exit 0. API recompilada depois com `tsc --incremental false`, exit 0, para eliminar artefatos incompletos deixados por builds sobrepostos.
- Execução final `pnpm test`: exit 0; API 217/217, contracts 67/67, permissions 11/11, utils 5/5 e migration gate 7/7 (307 testes no total). As tentativas anteriores com `dist` incompleto falharam e não são contadas como aprovação.
- PostgreSQL 17.11.0.011 descartável: 35 migrations do zero, exit 0; markers `MVP13B_SCHEMA_SECURITY_PASS`, `MVP13B_REFUND_ADVERSARIAL_PASS` e `MVP13B_CONCURRENCY_PASS=event_lease,crash_reclaim,oauth_lease`. Container removido ao terminar. Isso comprova os cenários locais descritos, sem equivaler a homologação do fornecedor.
- `git diff --check`: exit 0. Inspeção dos arquivos alterados sem `.env`/chaves privadas; varredura de padrões de tokens sem ocorrência. Nenhuma migration histórica modificada.
- SHA-256 da migration #35 revisada: `9D01B9D18F34FFEF3C479076622B5982C092AD67E297057583A39DFB60B2C77D`.

## Fechamento dos quatro bloqueios — 20/11/2026

Este checkpoint preserva a auditoria anterior como histórico. A base Git continua `c543f1e8daf2b880bf8f18bf53390bd6161b8205`; as alterações permanecem exclusivamente locais.

### 1. Reembolso e webhook convergentes

`payment_refund_receipts` registra cada devolução autoritativa por `(provider_code, provider_refund_id)`, com FK tenant/cobrança e valor individual imutável. `reconcile_online_pix_refunds` valida o ID do pagamento, serializa pelo lock da cobrança e calcula o acumulado a partir dos recibos. Um recibo já observado por webhook não é somado novamente quando chega a resposta administrativa. Totais menores de notificações antigas não removem recibos nem fazem o acumulado regredir; totais acima do bruto e identidades conflitantes abortam toda a transação.

`getPixChargeDetailed` consulta também `GET /v1/payments/{id}/refunds`; somente registros `approved` são financeiros. Lista inconsistente com o total devolvido ou com um pagamento totalmente reembolsado causa falha recuperável. A resposta administrativa exige status aprovado, ID externo, `payment_id` correspondente e valor explícito. `complete_online_pix_refund` vincula a operação ao mesmo recibo sob lock, valida o delta solicitado e o fencing token. Não há inferência do total por `status=refunded` nem soma independente sobre um saldo atualizado pelo webhook.

Operações `pending`, `unknown`, `failed` e `confirmed` são preservadas. Se um timeout impedir correlacionar a operação ao ID externo, o webhook pode reconhecer o recibo e atualizar o livro, mas a operação continua incerta e bloqueia nova chave. A recuperação repete a chave original; não associa recibos só porque os valores coincidem. Se o provedor não permitir recuperar a operação, mantém-se o bloqueio para revisão operacional com evidência externa. Nenhuma nova cobrança/estorno é criada como compensação automática. Comissão fixa continua intacta nos parciais e reverte uma única vez no total.

### 2. Fencing em todas as escritas de tentativa

`apply_online_pix_event` valida token, estado e prazo com `clock_timestamp()` sob lock do evento antes de alterar cobrança, recibos, comissão ou status do evento; aplica as mudanças financeiras e a conclusão na mesma transação. Quarentena e falha usam a mesma RPC. Duplicidade conflitante gera um registro separado, preservando o evento original e a tentativa de outro worker.

`finish_online_pix_creation`, `complete_online_pix_refund`, `fail_online_pix_refund` e `payment_oauth_attempt` fazem a mesma verificação no banco antes de concluir ou falhar. Uma resposta tardia não passa somente porque o cliente comparou datas antes de esperar um lock. As aquisições usam tokens aleatórios novos e exclusão atômica; não há transação aberta durante HTTP. O payload original, a chave externa e o snapshot da cobrança são preservados na recuperação.

### 3. OAuth incerto exige reautorização

`refresh_state` diferencia idle, refreshing e reauthorization_required. A RPC de claim bloqueia duas renovações. Ao recuperar uma renovação expirada, muda o token de tentativa e exige reautorização, sem reenviar o refresh token antigo. Access token, refresh token e expiração são gravados atomicamente, com identidade do vendedor e prazo validados. Respostas antigas e falhas tardias são rejeitadas. As credenciais anteriores permanecem preservadas até sucesso da nova gravação.

A [documentação oficial de renovação](https://www.mercadopago.com.br/developers/pt/docs/security/oauth/renewal) descreve a rotação do refresh token, sem garantir replay da resposta perdida. Portanto não se presume reutilização segura: timeout, falha definitiva ou persistência perdida levam a reautorização imediata ou após expiração do lease. O próximo acesso retorna erro; não usa token expirado nem faz retry indefinido. Nova autorização explícita invalida o lease anterior e restabelece o estado idle.

### 4. Identidade sandbox e pontos de falha

O adapter solicita `test_token=true`, conforme a [documentação OAuth do Split 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/additional-content/security/oauth/creation). Exige `live_mode=false` explícito e consulta autenticada `/users/me` com ID igual ao vendedor autorizado e marca de conta de teste `test_user`. A marca é tratada como requisito conservador: resposta ausente, formato diferente, conta real, outro vendedor, timeout ou ambiente incompatível bloqueiam a operação. O nome sandbox, a URL e o prefixo do token não concedem autorização. O integrador é o client_id configurado no servidor, validado pelo grant OAuth com PKCE/state; o recebedor deve corresponder à conta persistida e à cobrança, dentro do tenant/store autorizados.

Conta de teste e credencial de teste são conceitos distintos, conforme [credenciais Split 1:1](https://www.mercadopago.com.br/developers/pt/docs/split-payments/split-1-1/additional-content/your-integrations/credentials). O formato empírico da resposta de identificação e os fluxos de sandbox permanecem sujeitos à homologação oficial, com bloqueio em caso de incerteza. Isso não autoriza usar credenciais reais para testar.

### Evidências e limites

- HTTP simulado: timeout antes da aceitação, resposta perdida após aceitação e perda da persistência do ID externo. Retentativa conserva payload/chave; nova chave é rejeitada durante unknown; uma única cobrança externa simulada é criada.
- HTTP simulado: conta de teste válida, conta sem marca de teste, vendedor diferente e identificação indisponível; nenhuma chamada financeira real.
- OAuth simulado: renovação normal, resposta perdida, falha de persistência e reinício; nenhuma segunda renovação externa na recuperação incerta.
- PostgreSQL 17.11 real descartável: 35 migrations do zero, comparação de pedidos/pagamentos manuais existentes antes/depois da #35, RLS/grants, recibos cumulativos, webhook antes da resposta, replay, total após parciais e isolamento.
- Processos `psql` independentes: corrida de leases e quatro recursos com tentativa antiga rejeitada (webhook, cobrança, reembolso, OAuth). Em OAuth, o resultado correto da recuperação é reautorização, não uma segunda chamada ao provedor.

Os testes locais não homologam Mercado Pago real, capacidade de split, liquidação, prazos externos de idempotência ou formato de conta em produção. As flags continuam desligadas. Nenhum commit, push, atualização de PR, merge, deploy, migration remota ou alteração no PR #20 foi executado.

### Resultado final deste checkpoint

### Recuperação durável de webhook (P0.1/P0.2 local)

A migration #35 agora mantém evidência imutável por hash, conflitos lógicos duráveis e uma claim finita (`claim_online_pix_event_recovery`) para eventos Pix já identificados. A claim usa `FOR UPDATE SKIP LOCKED`, token de fencing, lease de dois minutos, contador de tentativas e backoff limitado. A conclusão continua exclusivamente em `apply_online_pix_event`, que consulta o conflito sob o mesmo advisory lock antes de produzir efeitos financeiros.

O executor futuro deve chamar essa claim por um supervisor de backend e concluir cada item após consultar o provedor; nenhum cron remoto foi criado nesta rodada. Portanto o mecanismo de recuperação foi validado localmente no PostgreSQL, mas seu agendamento operacional permanece pendente de autorização e infraestrutura.

O executor finito é `apps/api/src/pix-webhook-recovery.runner.ts`. Após build, um supervisor pode invocá-lo uma vez com `PIX_WEBHOOK_RECOVERY_LIMIT=25 node apps/api/dist/pix-webhook-recovery.runner.js`; ele não inicia listener HTTP, não usa `setInterval` e encerra após o lote. A implantação, agendamento e monitoramento desse comando continuam explicitamente pendentes.

| Verificação | Resultado comprovado |
| --- | --- |
| Build monorepo em série (`pnpm -r --workspace-concurrency=1 run build`) | Exit 0 |
| Compilação final da API sem cache incremental | Exit 0 |
| `pnpm test` final | Exit 0: API 232/232, contratos 67/67, permissões 11/11, utils 5/5, migration gate 7/7 — **322/322** |
| PostgreSQL descartável 17.11.0.011 | Exit 0: instalação completa das 35 migrations e preservação dos registros manuais pré-#35 |
| Concorrência real | Leases de evento/OAuth com duas conexões independentes; fencing de webhook, cobrança, estorno e OAuth **4/4** |
| Reembolso | Recibos individuais, webhook antes da resposta, parciais 200→500, total 1000, replay, regressão e isolamento validados no PostgreSQL |
| Auditoria local | `git diff --check` exit 0; oito arquivos no escopo, sem `.env`/credenciais reais detectados; somente migration #35 alterada |

Uma tentativa de build concorrente foi cancelada por contenção local e substituída pela execução em série aprovada. Uma tentativa de bootstrap PostgreSQL encontrou o servidor temporário em desligamento; o harness passou a exigir prontidão TCP do servidor definitivo. Essas tentativas não são contadas como aprovação. O container de auditoria foi removido ao final; nenhum container pré-existente foi removido.

SHA-256 definitivo da migration #35 neste checkpoint: `D9A43441BD67B78C0B8E76F412D137193817CE356EF33D3260336B761E79EE90`.

**GO técnico local para submeter o diff a commit e atualização do PR Draft #26 em rodada autorizada.** Os quatro bloqueios foram tratados no runtime e nas fronteiras transacionais descritas, com comportamento conservador para limites externos. Isso não concede autorização para publicar nesta rodada.

**NO-GO para aplicação da #35 no Supabase DEV nesta rodada.** A aplicação depende da auditoria independente do diff final e do gate próprio de migration/backup e autorização específica. Homologação de OAuth/test accounts/Payments API e de split continua externa e separada; nenhuma flag deve ser ativada para tentar contornar identificação indisponível ou reautorização exigida.

Procedimentos operacionais de recuperação: aguardar o lease e repetir a mesma chave nas tentativas financeiras incertas; jamais gerar nova chave para liberar uma operação unknown. OAuth incerto requer novo fluxo explícito de autorização. Reembolsos sem correlação externa comprovada permanecem bloqueados para nova operação, embora recibos autoritativos possam reconciliar o livro. Evidência contraditória deve permanecer em quarentena para revisão, sem editar saldos manualmente como compensação.
