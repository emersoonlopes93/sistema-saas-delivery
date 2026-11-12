# 03C.5A & 03C.5B — Fundação do Checkout Geográfico e Integração Geoapify

## 1. Componentes Reutilizados

A fundação do checkout geográfico reutiliza integralmente os blocos implementados em `03A` e `03C.4`, sem reescrever migrations anteriores:

- **`public.delivery_areas` e índices GiST (`03C.4`):** geometrias WGS84 (`SRID 4326`), raios e faixas de distância (`geography`), prioridade (`priority DESC`), desempate determinístico (`fee_cents ASC, created_at ASC, id ASC`), precedência absoluta de exclusões (`effect = 'exclude'`) e controle de versão (`version`).
- **`public.delivery_area_modes` (`03C.4`):** modos por unidade (`LEGACY` padrão e `SHADOW` comparativo; `GEOGRAPHIC` permanece bloqueado para ativação comercial até homologação final).
- **`public.store_order_settings` e `public.delivery_zones` (`03A`):** habilitação de entrega/retirada, meios de pagamento e zonas nominais para o modo `LEGACY`.
- **`public.create_public_order` (`03A`):** idempotência por `(tenant_id, store_id, idempotency_key)` + `request_hash` SHA-256, cálculo de itens/complementos, numeração sequencial por loja e criação atômica de `orders`, `order_items`, `order_status_history` e `payment_records`.
- **`PublicRateGuard` e `checkoutInputSchema` (`@saas/contracts`, `@saas/api`):** proteção de rotas públicas e validação estrita de payload.

---

## 2. Arquitetura Entregue na 03C.5A (Fundação e Revalidação Transacional)

### 2.1. Contratos (`@saas/contracts`)
- `brazilianCepSchema` e `structuredDeliveryAddressSchema`: exigem CEP brasileiro válido (`^\d{5}-?\d{3}$`), logradouro textual válido (rejeitando CEP/números isolados como rua), número, bairro, cidade e UF opcional.
- `deliveryQuoteInputSchema` (`.strict()`): aceita exclusivamente `{ address }`, rejeitando qualquer tentativa do cliente de enviar coordenadas, `feeCents`, `areaId` ou `ruleVersion`.
- `deliveryQuoteResponseSchema`: união discriminada (`allowed`, `excluded`, `outside`) contendo `quoteId`, `mode`, `confirmedCoordinates`, `addressHash`, `expiresAt` e, quando coberto, `areaId`, `areaName`, `ruleKind`, `ruleVersion`, `priority` e `feeCents`.
- `checkoutInputSchema`: preserva 100% os pedidos `LEGACY`, `SHADOW` e `pickup`, e adiciona suporte opcional a `deliveryQuoteId` e `expectedDeliveryFeeCents`.

### 2.2. Banco de Dados e RPCs (`20261112120000_geographic_checkout_foundation.sql`)
- Tabela `public.delivery_quotes` com RLS habilitado e acesso exclusivo via `service_role`.
- Colunas de auditoria em `public.orders`: `delivery_area_id`, `delivery_quote_id` e `delivery_coverage_snapshot` (`jsonb`).
- `public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, p_longitude, p_latitude)`: resolvedor determinístico PostGIS compartilhado.
- `public.create_delivery_quote(...)`: grava a cotação vinculada ao `address_hash` normalizado e às coordenadas confirmadas pelo provedor de geocodificação do servidor.
- `public.create_public_order(...)`:
  - **`LEGACY`:** utiliza exclusivamente `delivery_zones` e bloqueia confirmação sem `deliveryZoneId`.
  - **`SHADOW` (com `deliveryZoneId`):** mantém a autoridade de preço na zona nominal (`LEGACY_ZONE`) sem alterar o valor cobrado e grava a comparação PostGIS em `orders.delivery_coverage_snapshot`.
  - **Confirmação Geográfica Transacional:** revalida dentro da mesma transação PostgreSQL a cobertura PostGIS, o `address_hash`, a validade temporal da cotação (`expires_at`), a versão da regra (`rule_version`) e a taxa (`fee_cents`), rejeitando com `409 Conflict` qualquer alteração de preço/regra entre cotação e pedido e com `422 Unprocessable Entity` endereços sem cobertura ou em área de exclusão.

---

## 3. Integração Geoapify Entregue na 03C.5B

### 3.1. Adaptador `GeoapifyGeocodingProvider` (`apps/api/src/modules/orders/geocoding.provider.ts`)
- Implementa `GeocodingProvider` consumindo a API oficial do Geoapify (`/v1/geocode/autocomplete` e `/v1/geocode/search`) com `filter=countrycode:br`, `lang=pt` e `format=json`.
- **Critérios de precisão de imóvel (`isConfirmableBuildingLevel`):**
  - Exige `result_type` em `('building', 'amenity')`, `street` e `housenumber` compatíveis com o número informado pelo cliente e confiança mínima (`confidence >= 0.65` e `confidence_building_level >= 0.6`).
  - Rejeita automaticamente coordenadas aproximadas de CEP (`postcode` / `match_by_postcode`), rua sem número (`street` / `match_by_street`), bairro ou cidade (`422 Unprocessable Entity`), nunca aprovando ponto aproximado como imóvel confirmado.
  - Detecta resultados ambíguos (dois ou mais imóveis distintos com confiança próxima a mais de `150m` de distância ou CEPs divergentes) e solicita refinamento (`422 Unprocessable Entity`).
- **Segurança, resiliência e privacidade:**
  - `AbortController` com timeout configurável (`GEOAPIFY_TIMEOUT_MS`, padrão `3500ms`).
  - Política *fail-closed* (`503 ServiceUnavailableException`) em timeout, HTTP `429`, falhas `5xx` ou ausência de `GEOAPIFY_API_KEY`, sem fallback silencioso para `LEGACY` em fluxos geográficos e sem impactar lojas que operam em `LEGACY`.
  - Limite de consumo por unidade (`tenantId:storeId`, `GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE`, padrão `60` req/min por loja) além do `PublicRateGuard` por IP.
  - Cache em memória de curta duração (`GEOAPIFY_CACHE_TTL_MS`, padrão `300000ms` / 5 min, máx. `200` entradas) indexado exclusivamente por hash `SHA-256` (sem armazenar texto de endereço em chaves de cache).
  - Logs sanitizados (registram apenas `event`, `provider`, `tenantId`, `storeId`, `httpStatus` e `durationMs`, sem expor `GEOAPIFY_API_KEY` nem dados de endereço do cliente).
  - Atribuição obrigatória exibida na API e no checkout: `Powered by Geoapify · © OpenStreetMap contributors`.

### 3.2. Variáveis de Ambiente do Backend (`apps/api/.env.example`)
```dotenv
# Geoapify Geocoding API (03C.5B - opcional em LEGACY; obrigatório para cotação geográfica externa)
GEOAPIFY_API_KEY=
GEOAPIFY_BASE_URL=https://api.geoapify.com
GEOAPIFY_TIMEOUT_MS=3500
GEOAPIFY_CACHE_TTL_MS=300000
GEOAPIFY_STORE_RATE_LIMIT_PER_MINUTE=60
```

### 3.3. Estado de Homologação (Gate Separado)
- **A etapa `03C.5B` está implementada e validada localmente** (com testes unitários e E2E integrados sobre respostas HTTP simuladas do Geoapify).
- **O teste conectado com chave real do Geoapify e a ativação comercial do modo `GEOGRAPHIC` permanecem como gates separados e NÃO foram declarados aprovados nesta entrega:**
  1. Provisionamento de chave real `GEOAPIFY_API_KEY` em segredo exclusivo do backend e bateria de precisão com endereços reais brasileiros.
  2. Autorização explícita, backup e aplicação controlada da migration `20261112120000_geographic_checkout_foundation.sql` no Supabase DEV.
  3. Validação operacional em modo `SHADOW` antes de qualquer liberação futura do modo `GEOGRAPHIC`.
