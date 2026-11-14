-- ============================================================================
-- Migration 20261115120000: MVP-10 Hub de Integrações Externas (Prioridade 99Food)
-- Módulo: integrations (dependente de orders)
-- Entregáveis:
--   1. Evolução aditiva de public.orders, public.order_items e public.order_item_modifiers
--   2. Tabelas: integration_connections, integration_product_mappings,
--      integration_external_orders, integration_events, integration_sync_jobs,
--      integration_audit_logs
--   3. RLS + REVOKE ALL FROM PUBLIC, anon, authenticated
--   4. RPC SECURITY DEFINER import_external_marketplace_order (idempotente e atômica)
-- ============================================================================

BEGIN;

-- 1. Evolução segura de public.orders para suportar origem '99food' e metadados externos
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT conname INTO v_constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.orders'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%source%'
  LIMIT 1;

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_source_check CHECK (source IN ('storefront', 'pos', '99food'));

-- Relaxa constraint de delivery_zone_id/delivery_area_id apenas para pedidos de marketplace ('99food')
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  FOR v_constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.orders'::regclass
      AND c.contype = 'c'
      AND (pg_get_constraintdef(c.oid) LIKE '%delivery_zone_id%' OR pg_get_constraintdef(c.oid) LIKE '%fulfillment_type%')
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END LOOP;
END $$;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_fulfillment_check CHECK (fulfillment_type IN ('delivery', 'pickup'));

ALTER TABLE public.orders
  ADD CONSTRAINT orders_fulfillment_delivery_check CHECK (
    source = '99food'
    OR (fulfillment_type = 'pickup' AND delivery_zone_id IS NULL AND delivery_area_id IS NULL AND delivery_address IS NULL AND delivery_fee_cents = 0)
    OR (fulfillment_type = 'delivery' AND (delivery_zone_id IS NOT NULL OR delivery_area_id IS NOT NULL) AND delivery_address IS NOT NULL AND delivery_zone_name IS NOT NULL)
  );

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS external_provider text NULL CHECK (external_provider IS NULL OR external_provider IN ('99food', 'ifood')),
  ADD COLUMN IF NOT EXISTS external_order_id text NULL,
  ADD COLUMN IF NOT EXISTS external_display_id text NULL,
  ADD COLUMN IF NOT EXISTS external_payment_type text NULL CHECK (external_payment_type IS NULL OR external_payment_type IN ('platform_online', 'store_cash', 'store_pos_card')),
  ADD COLUMN IF NOT EXISTS platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_net_cents integer NULL CHECK (platform_net_cents IS NULL OR platform_net_cents >= 0),
  ADD COLUMN IF NOT EXISTS has_unmapped_items boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS orders_external_provider_order_idx
  ON public.orders (tenant_id, store_id, external_provider, external_order_id)
  WHERE external_provider IS NOT NULL AND external_order_id IS NOT NULL;

-- Permitir itens e complementos externos ainda não mapeados sem substituir por produtos errados
ALTER TABLE public.order_items
  ALTER COLUMN product_id DROP NOT NULL,
  ALTER COLUMN variant_id DROP NOT NULL;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS external_item_id text NULL,
  ADD COLUMN IF NOT EXISTS is_unmapped boolean NOT NULL DEFAULT false;

ALTER TABLE public.order_item_modifiers
  ALTER COLUMN group_id DROP NOT NULL,
  ALTER COLUMN option_id DROP NOT NULL;

ALTER TABLE public.order_item_modifiers
  ADD COLUMN IF NOT EXISTS external_modifier_id text NULL,
  ADD COLUMN IF NOT EXISTS is_unmapped boolean NOT NULL DEFAULT false;

-- 2. Conexões do Hub de Integrações por loja e provedor
CREATE TABLE IF NOT EXISTS public.integration_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood', 'pix_gateway', 'escpos_printer')),
  status text NOT NULL DEFAULT 'not_configured' CHECK (status IN ('not_configured', 'awaiting_authorization', 'connected', 'error', 'disconnected')),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  mode text NOT NULL DEFAULT 'sandbox_simulation' CHECK (mode IN ('sandbox_simulation', 'live_api')),
  enabled boolean NOT NULL DEFAULT false,
  external_store_id text NULL,
  external_store_name text NULL,
  client_id text NULL,
  client_secret_enc text NULL,
  webhook_secret_enc text NULL,
  oauth_access_token_enc text NULL,
  oauth_refresh_token_enc text NULL,
  oauth_token_expires_at timestamptz NULL,
  auto_accept_orders boolean NOT NULL DEFAULT false,
  polling_enabled boolean NOT NULL DEFAULT true,
  sync_menu_availability boolean NOT NULL DEFAULT true,
  default_delivery_fee_cents integer NOT NULL DEFAULT 0 CHECK (default_delivery_fee_cents >= 0),
  provider_fee_rate_bps integer NOT NULL DEFAULT 1200 CHECK (provider_fee_rate_bps BETWEEN 0 AND 5000),
  last_sync_at timestamptz NULL,
  last_error text NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, provider)
);

CREATE INDEX IF NOT EXISTS integration_connections_provider_ext_store_idx
  ON public.integration_connections (provider, external_store_id)
  WHERE external_store_id IS NOT NULL;

CREATE OR REPLACE TRIGGER trigger_integration_connections_updated_at
  BEFORE UPDATE ON public.integration_connections
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3. Mapeamento explícito entre produtos/variações/complementos internos e códigos externos
CREATE TABLE IF NOT EXISTS public.integration_product_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  external_product_id text NOT NULL,
  external_product_name text NOT NULL,
  external_variant_id text NULL,
  external_variant_name text NULL,
  external_modifier_option_id text NULL,
  external_modifier_name text NULL,
  product_id uuid NOT NULL REFERENCES public.catalog_products(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES public.catalog_variants(id) ON DELETE CASCADE,
  modifier_option_id uuid NULL REFERENCES public.catalog_modifier_options(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS integration_product_mappings_unique_idx
  ON public.integration_product_mappings (
    tenant_id,
    store_id,
    provider,
    external_product_id,
    COALESCE(external_variant_id, ''),
    COALESCE(external_modifier_option_id, '')
  );

CREATE INDEX IF NOT EXISTS integration_product_mappings_store_provider_idx
  ON public.integration_product_mappings (tenant_id, store_id, provider, active);

CREATE OR REPLACE TRIGGER trigger_integration_product_mappings_updated_at
  BEFORE UPDATE ON public.integration_product_mappings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 4. Vínculo 1:1 de pedidos importados e dados financeiros da plataforma
CREATE TABLE IF NOT EXISTS public.integration_external_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  external_order_id text NOT NULL,
  external_display_id text NULL,
  external_status text NOT NULL DEFAULT 'PLACED',
  external_payment_type text NOT NULL DEFAULT 'platform_online' CHECK (external_payment_type IN ('platform_online', 'store_cash', 'store_pos_card')),
  gross_total_cents integer NOT NULL CHECK (gross_total_cents >= 0),
  platform_fee_cents integer NOT NULL DEFAULT 0 CHECK (platform_fee_cents >= 0),
  platform_discount_cents integer NOT NULL DEFAULT 0 CHECK (platform_discount_cents >= 0),
  net_transfer_cents integer NOT NULL DEFAULT 0 CHECK (net_transfer_cents >= 0),
  has_unmapped_items boolean NOT NULL DEFAULT false,
  last_event_occurred_at timestamptz NOT NULL DEFAULT now(),
  raw_payload_sanitized jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, connection_id) REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, provider, external_order_id),
  UNIQUE (tenant_id, order_id)
);

CREATE INDEX IF NOT EXISTS integration_external_orders_lookup_idx
  ON public.integration_external_orders (tenant_id, store_id, provider, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_integration_external_orders_updated_at
  BEFORE UPDATE ON public.integration_external_orders
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 5. Inbox idempotente de eventos externos (Webhook Push + Polling Open Delivery)
CREATE TABLE IF NOT EXISTS public.integration_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  external_event_id text NOT NULL,
  external_order_id text NULL,
  event_type text NOT NULL,
  source_channel text NOT NULL CHECK (source_channel IN ('webhook', 'polling', 'simulation')),
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'duplicate_ignored', 'out_of_order_ignored', 'unmapped_pending', 'failed')),
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  error_message text NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz NULL,
  payload_sanitized jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, connection_id) REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, provider, external_event_id)
);

CREATE INDEX IF NOT EXISTS integration_events_store_created_idx
  ON public.integration_events (tenant_id, store_id, provider, created_at DESC);

-- 6. Fila transacional de saída (Outbox) para sincronização de status e disponibilidade
CREATE TABLE IF NOT EXISTS public.integration_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  order_id uuid NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  external_order_id text NULL,
  job_type text NOT NULL CHECK (job_type IN ('status_sync', 'store_availability', 'event_ack')),
  target_external_status text NULL,
  internal_status text NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter', 'skipped')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  last_error text NULL,
  next_retry_at timestamptz NULL,
  completed_at timestamptz NULL,
  payload_json jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id, connection_id) REFERENCES public.integration_connections(tenant_id, store_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, store_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS integration_sync_jobs_queue_idx
  ON public.integration_sync_jobs (tenant_id, store_id, provider, status, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_integration_sync_jobs_updated_at
  BEFORE UPDATE ON public.integration_sync_jobs
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 7. Auditoria administrativa do módulo de integrações
CREATE TABLE IF NOT EXISTS public.integration_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood', 'pix_gateway', 'escpos_printer')),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL,
  details jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS integration_audit_logs_store_idx
  ON public.integration_audit_logs (tenant_id, store_id, created_at DESC);

-- 8. RLS + REVOKE ALL (acesso exclusivo via backend service_role)
ALTER TABLE public.integration_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_product_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_external_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.integration_connections,
  public.integration_product_mappings,
  public.integration_external_orders,
  public.integration_events,
  public.integration_sync_jobs,
  public.integration_audit_logs
FROM PUBLIC, anon, authenticated;

-- 9. RPC atômica & idempotente: import_external_marketplace_order
CREATE OR REPLACE FUNCTION public.import_external_marketplace_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid,
  p_provider text,
  p_external_order_id text,
  p_external_event_id text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing_ext public.integration_external_orders%ROWTYPE;
  v_existing_order public.orders%ROWTYPE;
  v_order_id uuid;
  v_item_id uuid;
  v_number integer;
  v_item jsonb;
  v_mod jsonb;
  v_subtotal integer := GREATEST(COALESCE((p_payload->>'subtotalCents')::integer, 0), 0);
  v_delivery_fee integer := GREATEST(COALESCE((p_payload->>'deliveryFeeCents')::integer, 0), 0);
  v_discount integer := GREATEST(COALESCE((p_payload->>'discountCents')::integer, 0), 0);
  v_total integer;
  v_platform_fee integer := GREATEST(COALESCE((p_payload->>'platformFeeCents')::integer, 0), 0);
  v_platform_net integer;
  v_fulfillment text := COALESCE(NULLIF(trim(p_payload->>'fulfillmentType'), ''), 'delivery');
  v_payment_type text := COALESCE(NULLIF(trim(p_payload->>'paymentType'), ''), 'platform_online');
  v_payment_method text := COALESCE(NULLIF(trim(p_payload->>'paymentMethod'), ''), 'pix');
  v_payment_status text;
  v_auto_accept boolean := COALESCE((p_payload->>'autoAccept')::boolean, false);
  v_initial_status text;
  v_customer_name text := COALESCE(NULLIF(trim(p_payload->>'customerName'), ''), 'Cliente 99Food');
  v_customer_phone text := NULLIF(trim(p_payload->>'customerPhone'), '');
  v_display_id text := NULLIF(trim(p_payload->>'displayId'), '');
  v_notes text := NULLIF(trim(p_payload->>'notes'), '');
  v_address_text text := NULLIF(trim(p_payload->>'deliveryAddressText'), '');
  v_delivery_address jsonb := NULL;
  v_has_unmapped boolean := COALESCE((p_payload->>'hasUnmappedItems')::boolean, false);
  v_idem_key uuid;
  v_req_hash text;
  v_product_id uuid;
  v_variant_id uuid;
  v_option_id uuid;
  v_item_unmapped boolean;
  v_item_qty integer;
  v_item_unit integer;
  v_item_total integer;
  v_mod_qty integer;
  v_mod_unit integer;
  v_mod_total integer;
  v_actor_id uuid := NULL;
  v_actor_raw text := NULLIF(trim(p_payload->>'actorUserId'), '');
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_connection_id IS NULL
     OR p_provider NOT IN ('99food', 'ifood')
     OR NULLIF(trim(p_external_order_id), '') IS NULL THEN
    RAISE EXCEPTION 'invalid_external_order_context' USING ERRCODE = 'P0001';
  END IF;

  IF jsonb_typeof(p_payload) <> 'object'
     OR jsonb_typeof(p_payload->'items') <> 'array'
     OR jsonb_array_length(p_payload->'items') = 0 THEN
    RAISE EXCEPTION 'invalid_external_order_payload' USING ERRCODE = 'P0001';
  END IF;

  IF v_actor_raw ~ '^[0-9a-fA-F-]{36}$' THEN
    v_actor_id := v_actor_raw::uuid;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('ext_order:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_external_order_id)
  );

  SELECT * INTO v_existing_ext
  FROM public.integration_external_orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND external_order_id = p_external_order_id;

  IF FOUND THEN
    SELECT * INTO v_existing_order
    FROM public.orders
    WHERE id = v_existing_ext.order_id;

    RETURN jsonb_build_object(
      'orderId', v_existing_order.id,
      'orderNumber', v_existing_order.order_number,
      'operationalStatus', v_existing_order.operational_status,
      'paymentStatus', v_existing_order.payment_status,
      'hasUnmappedItems', v_existing_ext.has_unmapped_items,
      'idempotentHit', true
    );
  END IF;

  IF v_fulfillment NOT IN ('delivery', 'pickup') THEN
    v_fulfillment := 'delivery';
  END IF;
  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    v_payment_method := 'pix';
  END IF;
  IF v_payment_type NOT IN ('platform_online', 'store_cash', 'store_pos_card') THEN
    v_payment_type := 'platform_online';
  END IF;

  v_discount := LEAST(v_discount, v_subtotal + v_delivery_fee);
  v_total := v_subtotal + v_delivery_fee - v_discount;
  v_platform_net := GREATEST(v_total - v_platform_fee, 0);
  v_payment_status := CASE WHEN v_payment_type = 'platform_online' THEN 'paid' ELSE 'pending' END;
  v_initial_status := CASE WHEN v_auto_accept THEN 'accepted' ELSE 'pending' END;

  IF v_fulfillment = 'delivery' AND v_address_text IS NOT NULL THEN
    v_delivery_address := jsonb_build_object('formatted', v_address_text, 'source', p_provider);
  END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 0)
  ON CONFLICT (tenant_id, store_id) DO NOTHING;

  UPDATE public.store_order_counters
  SET next_number = next_number + 1
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  RETURNING next_number INTO v_number;

  v_idem_key := gen_random_uuid();
  v_req_hash := md5(p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_external_order_id) ||
                md5(COALESCE(p_external_event_id, p_external_order_id));

  INSERT INTO public.orders (
    tenant_id,
    store_id,
    customer_id,
    order_number,
    idempotency_key,
    request_hash,
    source,
    fulfillment_type,
    delivery_zone_id,
    delivery_zone_name,
    delivery_address,
    customer_name,
    customer_phone,
    subtotal_cents,
    delivery_fee_cents,
    discount_cents,
    total_cents,
    payment_method,
    payment_status,
    operational_status,
    notes,
    external_provider,
    external_order_id,
    external_display_id,
    external_payment_type,
    platform_fee_cents,
    platform_net_cents,
    has_unmapped_items
  ) VALUES (
    p_tenant_id,
    p_store_id,
    NULL,
    v_number,
    v_idem_key,
    v_req_hash,
    p_provider,
    v_fulfillment,
    NULL,
    CASE WHEN v_fulfillment = 'delivery' THEN 'Entrega 99Food' ELSE NULL END,
    v_delivery_address,
    v_customer_name,
    v_customer_phone,
    v_subtotal,
    v_delivery_fee,
    v_discount,
    v_total,
    v_payment_method,
    v_payment_status,
    v_initial_status,
    v_notes,
    p_provider,
    p_external_order_id,
    COALESCE(v_display_id, v_number::text),
    v_payment_type,
    v_platform_fee,
    v_platform_net,
    v_has_unmapped
  )
  RETURNING id INTO v_order_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_payload->'items')
  LOOP
    v_product_id := NULL;
    v_variant_id := NULL;
    IF NULLIF(v_item->>'productId', '') ~ '^[0-9a-fA-F-]{36}$' THEN
      v_product_id := (v_item->>'productId')::uuid;
    END IF;
    IF NULLIF(v_item->>'variantId', '') ~ '^[0-9a-fA-F-]{36}$' THEN
      v_variant_id := (v_item->>'variantId')::uuid;
    END IF;

    v_item_unmapped := COALESCE((v_item->>'isUnmapped')::boolean, v_product_id IS NULL OR v_variant_id IS NULL);
    IF v_item_unmapped THEN
      v_has_unmapped := true;
    END IF;

    v_item_qty := LEAST(GREATEST(COALESCE((v_item->>'quantity')::integer, 1), 1), 50);
    v_item_unit := GREATEST(COALESCE((v_item->>'unitPriceCents')::integer, 0), 0);
    v_item_total := GREATEST(COALESCE((v_item->>'totalCents')::integer, v_item_qty * v_item_unit), 0);

    INSERT INTO public.order_items (
      tenant_id,
      order_id,
      product_id,
      product_name,
      variant_id,
      variant_name,
      quantity,
      unit_price_cents,
      extras_cents,
      total_cents,
      notes,
      external_item_id,
      is_unmapped
    ) VALUES (
      p_tenant_id,
      v_order_id,
      v_product_id,
      COALESCE(NULLIF(trim(v_item->>'productName'), ''), 'Item externo'),
      v_variant_id,
      COALESCE(NULLIF(trim(v_item->>'variantName'), ''), 'Padrão'),
      v_item_qty,
      v_item_unit,
      GREATEST((v_item_total / v_item_qty) - v_item_unit, 0),
      v_item_qty * GREATEST(v_item_unit + GREATEST((v_item_total / v_item_qty) - v_item_unit, 0), 0),
      NULLIF(trim(v_item->>'notes'), ''),
      NULLIF(trim(v_item->>'externalProductId'), ''),
      v_item_unmapped
    )
    RETURNING id INTO v_item_id;

    IF jsonb_typeof(v_item->'modifiers') = 'array' THEN
      FOR v_mod IN SELECT value FROM jsonb_array_elements(v_item->'modifiers')
      LOOP
        v_option_id := NULL;
        IF NULLIF(v_mod->>'optionId', '') ~ '^[0-9a-fA-F-]{36}$' THEN
          v_option_id := (v_mod->>'optionId')::uuid;
        END IF;
        v_mod_qty := LEAST(GREATEST(COALESCE((v_mod->>'quantity')::integer, 1), 1), 100);
        v_mod_unit := GREATEST(COALESCE((v_mod->>'unitPriceCents')::integer, 0), 0);
        v_mod_total := v_mod_qty * v_mod_unit;

        INSERT INTO public.order_item_modifiers (
          tenant_id,
          order_item_id,
          group_id,
          group_name,
          option_id,
          option_name,
          quantity,
          unit_price_cents,
          total_cents,
          external_modifier_id,
          is_unmapped
        ) VALUES (
          p_tenant_id,
          v_item_id,
          NULL,
          'Adicionais',
          v_option_id,
          COALESCE(NULLIF(trim(v_mod->>'name'), ''), 'Opcional'),
          v_mod_qty,
          v_mod_unit,
          v_mod_total,
          NULLIF(trim(v_mod->>'externalModifierOptionId'), ''),
          (v_option_id IS NULL)
        );
      END LOOP;
    END IF;
  END LOOP;

  IF v_has_unmapped THEN
    UPDATE public.orders SET has_unmapped_items = true WHERE id = v_order_id;
  END IF;

  INSERT INTO public.payment_records (
    tenant_id,
    order_id,
    method,
    status,
    amount_cents
  ) VALUES (
    p_tenant_id,
    v_order_id,
    v_payment_method,
    v_payment_status,
    v_total
  );

  INSERT INTO public.order_status_history (
    tenant_id,
    order_id,
    previous_status,
    new_status,
    changed_by_user_id,
    source,
    reason
  ) VALUES (
    p_tenant_id,
    v_order_id,
    NULL,
    'pending',
    v_actor_id,
    'system',
    'Pedido importado via Hub de Integrações (' || p_provider || ')'
  );

  IF v_auto_accept THEN
    PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order_id, v_actor_id);

    INSERT INTO public.order_status_history (
      tenant_id,
      order_id,
      previous_status,
      new_status,
      changed_by_user_id,
      source,
      reason
    ) VALUES (
      p_tenant_id,
      v_order_id,
      'pending',
      'accepted',
      v_actor_id,
      'system',
      'Aceite automático configurado na integração ' || p_provider
    );
  END IF;

  INSERT INTO public.integration_external_orders (
    tenant_id,
    store_id,
    connection_id,
    order_id,
    provider,
    external_order_id,
    external_display_id,
    external_status,
    external_payment_type,
    gross_total_cents,
    platform_fee_cents,
    platform_discount_cents,
    net_transfer_cents,
    has_unmapped_items,
    raw_payload_sanitized
  ) VALUES (
    p_tenant_id,
    p_store_id,
    p_connection_id,
    v_order_id,
    p_provider,
    p_external_order_id,
    COALESCE(v_display_id, v_number::text),
    CASE WHEN v_auto_accept THEN 'CONFIRMED' ELSE 'PLACED' END,
    v_payment_type,
    v_total,
    v_platform_fee,
    v_discount,
    v_platform_net,
    v_has_unmapped,
    jsonb_build_object(
      'eventId', p_external_event_id,
      'fulfillmentType', v_fulfillment,
      'paymentType', v_payment_type,
      'paymentMethod', v_payment_method
    )
  );

  RETURN jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_number,
    'operationalStatus', v_initial_status,
    'paymentStatus', v_payment_status,
    'hasUnmappedItems', v_has_unmapped,
    'idempotentHit', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb) TO service_role;

COMMIT;
