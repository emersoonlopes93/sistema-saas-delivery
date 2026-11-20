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
