# 03C.5A — Fundação do Checkout Geográfico e Requisitos para 03C.5B

## 1. Componentes Reutilizados (Etapa 2)

A fundação do checkout geográfico reutiliza integralmente os blocos implementados em `03A` e `03C.4`, sem reescrever migrations anteriores:

- **`public.delivery_areas` e índices GiST (`03C.4`):** geometrias WGS84 (`SRID 4326`), raios e faixas de distância (`geography`), prioridade (`priority DESC`), desempate determinístico (`fee_cents ASC, created_at ASC, id ASC`), precedência absoluta de exclusões (`effect = 'exclude'`) e controle de versão (`version`).
- **`public.delivery_area_modes` (`03C.4`):** modos por unidade (`LEGACY` padrão e `SHADOW` comparativo).
- **`public.store_order_settings` e `public.delivery_zones` (`03A`):** habilitação de entrega/retirada, meios de pagamento e zonas nominais para o modo `LEGACY`.
- **`public.create_public_order` (`03A`):** idempotência por `(tenant_id, store_id, idempotency_key)` + `request_hash` SHA-256, cálculo de itens/complementos, numeração sequencial por loja e criação atômica de `orders`, `order_items`, `order_status_history` e `payment_records`.
- **`PublicRateGuard` e `checkoutInputSchema` (`@saas/contracts`, `@saas/api`):** proteção de rotas públicas e validação estrita de payload.

---

## 2. Arquitetura Entregue na 03C.5A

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

### 2.3. Abstração de Geocodificação (`apps/api/src/modules/orders/geocoding.provider.ts`)
- Interface `GeocodingProvider` injetável via token `GEOCODING_PROVIDER`.
- `UnconfiguredGeocodingProvider` (padrão comercial): retorna indisponibilidade segura (`503 ServiceUnavailableException`), impedindo aprovação artificial de endereços ou uso de CEP isolado como coordenada.
- `DeterministicHarnessGeocodingProvider`: ativo exclusivamente em ambiente de teste local descartável (`NODE_ENV !== 'production'` e `GEO_HARNESS_DETERMINISTIC_GEOCODER=1`), sem chamadas externas e sem uso de Nominatim/OSM.

---

## 3. Requisitos para a Etapa 03C.5B (Homologação de Geocoder Comercial)

Para habilitar o modo `GEOGRAPHIC` comercialmente na etapa **03C.5B**, deverão ser definidos e aprovados:

1. **Fornecedor e SLA:** seleção contratual de provedor comercial com cobertura nacional no Brasil (ex.: Google Maps Geocoding API, Mapbox Temporary/Permanent Geocoding ou HERE Geocoding), com termos de licença compatíveis com persistência de coordenadas de entrega.
2. **Precisão Mínima (`GeocodePrecision`):** aceitar apenas `rooftop` ou `range_interpolated` para confirmação automática; resultados `postal_code_only` ou `locality` não podem aprovar cobertura sem confirmação adicional.
3. **Limites de Taxa e Custo:**
   - Rate limiting por IP, por sessão/carrinho e por tenant/loja.
   - Cache de curta duração indexado por `(tenant_id, store_id, address_hash)` em `public.delivery_quotes` para evitar chamadas duplicadas no mesmo checkout.
   - Orçamento mensal e *circuit breaker* por tenant/plataforma.
4. **Privacidade e LGPD:**
   - Enviar ao provedor externo exclusivamente os campos de endereço (`street`, `number`, `neighborhood`, `city`, `state`, `zipCode`), **nunca** enviando nome, telefone, CPF ou identificadores do cliente.
   - Não registrar endereços completos ou coordenadas em logs de aplicação.
5. **Política de Retenção:**
   - Expiração operacional de cotações em `15 minutos` (`expires_at`).
   - Expurgo periódico de cotações expiradas não vinculadas a pedidos (`delivery_quotes` onde `id NOT IN (SELECT delivery_quote_id FROM orders)` após janela de auditoria de 7 a 30 dias).

