-- MVP-10.2 (Revisão Final):
-- 1. Segurança transacional obrigatória na reconciliação externa (sem fallback não atômico)
-- 2. Posse da entrega por pedido (merchant | marketplace | unknown), pronta para multi-marketplace (99Food / iFood)
-- 3. Separação financeira rigorosa sem inventar comissão (12%), repasse líquido ou pagamento confirmado

BEGIN;

-- ============================================================================
-- 1. Evolução aditiva e não destrutiva da tabela public.orders
--    (Preserva integralmente os pedidos históricos já gravados.)
-- ============================================================================

ALTER TABLE public.orders
  ALTER COLUMN platform_fee_cents DROP NOT NULL,
  ALTER COLUMN platform_fee_cents DROP DEFAULT;

-- Remoção explícita e direcionada das constraints-alvo de pedidos e pagamentos externos
-- (preserva integralmente `orders_fulfillment_check` e demais constraints do schema).
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_source_check,
  DROP CONSTRAINT IF EXISTS orders_fulfillment_delivery_check,
  DROP CONSTRAINT IF EXISTS orders_fulfillment_coverage_chk,
  DROP CONSTRAINT IF EXISTS orders_external_payment_type_check;

ALTER TABLE public.integration_external_orders
  DROP CONSTRAINT IF EXISTS integration_external_orders_external_payment_type_check,
  DROP CONSTRAINT IF EXISTS integration_external_orders_payment_type_check;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_source_check
  CHECK (source IN ('storefront', 'pos', '99food', 'ifood'));

ALTER TABLE public.orders
  ADD CONSTRAINT orders_fulfillment_delivery_check
  CHECK (
    (
      source IN ('storefront', 'pos')
      AND (
        (
          fulfillment_type = 'pickup'
          AND delivery_zone_id IS NULL
          AND delivery_area_id IS NULL
          AND delivery_address IS NULL
          AND delivery_fee_cents = 0
        )
        OR (
          fulfillment_type = 'delivery'
          AND (delivery_zone_id IS NOT NULL OR delivery_area_id IS NOT NULL)
          AND (delivery_zone_id IS NULL OR delivery_zone_name IS NOT NULL)
          AND delivery_address IS NOT NULL
          AND delivery_fee_cents >= 0
        )
      )
    )
    OR (
      source IN ('99food', 'ifood')
      AND (
        (
          fulfillment_type = 'pickup'
          AND delivery_zone_id IS NULL
          AND delivery_area_id IS NULL
          AND delivery_address IS NULL
          AND delivery_fee_cents = 0
        )
        OR (
          fulfillment_type = 'delivery'
          AND delivery_fee_cents >= 0
        )
      )
    )
  );

ALTER TABLE public.orders
  ADD CONSTRAINT orders_external_payment_type_check
  CHECK (
    external_payment_type IS NULL
    OR external_payment_type IN ('platform_online', 'store_cash', 'store_pos_card', 'unknown')
  );

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_ownership text NULL
    CHECK (delivery_ownership IS NULL OR delivery_ownership IN ('merchant', 'marketplace', 'unknown')),
  ADD COLUMN IF NOT EXISTS delivery_ownership_source text NULL
    CHECK (
      delivery_ownership_source IS NULL
      OR delivery_ownership_source IN ('official_api', 'webhook_event', 'operator_manual', 'legacy_inferred', 'unavailable')
    ),
  ADD COLUMN IF NOT EXISTS delivery_ownership_evidence jsonb NULL,
  ADD COLUMN IF NOT EXISTS delivery_ownership_updated_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS delivery_ownership_updated_by uuid NULL,
  ADD COLUMN IF NOT EXISTS service_fee_cents integer NULL
    CHECK (service_fee_cents IS NULL OR service_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_commission_cents integer NULL
    CHECK (platform_commission_cents IS NULL OR platform_commission_cents >= 0),
  ADD COLUMN IF NOT EXISTS expected_payout_cents integer NULL
    CHECK (expected_payout_cents IS NULL OR expected_payout_cents >= 0),
  ADD COLUMN IF NOT EXISTS confirmed_payout_cents integer NULL
    CHECK (confirmed_payout_cents IS NULL OR confirmed_payout_cents >= 0),
  ADD COLUMN IF NOT EXISTS customer_paid_cents integer NULL
    CHECK (customer_paid_cents IS NULL OR customer_paid_cents >= 0),
  ADD COLUMN IF NOT EXISTS amount_to_collect_cents integer NULL
    CHECK (amount_to_collect_cents IS NULL OR amount_to_collect_cents >= 0),
  ADD COLUMN IF NOT EXISTS merchant_funded_discount_cents integer NULL
    CHECK (merchant_funded_discount_cents IS NULL OR merchant_funded_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_funded_discount_cents integer NULL
    CHECK (platform_funded_discount_cents IS NULL OR platform_funded_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS collection_responsibility text NULL
    CHECK (
      collection_responsibility IS NULL
      OR collection_responsibility IN ('marketplace', 'merchant', 'unknown')
    ),
  ADD COLUMN IF NOT EXISTS external_payment_status text NULL
    CHECK (
      external_payment_status IS NULL
      OR external_payment_status IN ('paid', 'pending', 'unknown', 'refund_pending', 'refunded', 'canceled')
    ),
  ADD COLUMN IF NOT EXISTS financial_reconciliation_status text NULL
    CHECK (
      financial_reconciliation_status IS NULL
      OR financial_reconciliation_status IN (
        'pending_settlement',
        'estimated',
        'settled',
        'not_applicable',
        'refund_pending',
        'refunded',
        'canceled',
        'unknown'
      )
    ),
  ADD COLUMN IF NOT EXISTS external_financial_snapshot jsonb NULL;

ALTER TABLE public.integration_external_orders
  ALTER COLUMN platform_fee_cents DROP NOT NULL,
  ALTER COLUMN platform_fee_cents DROP DEFAULT,
  ALTER COLUMN platform_discount_cents DROP NOT NULL,
  ALTER COLUMN platform_discount_cents DROP DEFAULT,
  ALTER COLUMN net_transfer_cents DROP NOT NULL,
  ALTER COLUMN net_transfer_cents DROP DEFAULT;

ALTER TABLE public.integration_external_orders
  ADD CONSTRAINT integration_external_orders_payment_type_check
  CHECK (external_payment_type IN ('platform_online', 'store_cash', 'store_pos_card', 'unknown'));

ALTER TABLE public.integration_external_orders
  ADD COLUMN IF NOT EXISTS delivery_ownership text NULL
    CHECK (delivery_ownership IS NULL OR delivery_ownership IN ('merchant', 'marketplace', 'unknown')),
  ADD COLUMN IF NOT EXISTS service_fee_cents integer NULL
    CHECK (service_fee_cents IS NULL OR service_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS expected_payout_cents integer NULL
    CHECK (expected_payout_cents IS NULL OR expected_payout_cents >= 0),
  ADD COLUMN IF NOT EXISTS external_payment_status text NULL
    CHECK (
      external_payment_status IS NULL
      OR external_payment_status IN ('paid', 'pending', 'unknown', 'refund_pending', 'refunded', 'canceled')
    ),
  ADD COLUMN IF NOT EXISTS financial_snapshot jsonb NULL;

-- ============================================================================
-- 2. RPC: import_external_marketplace_order (atualizada sem fallback 12% e com posse por pedido)
-- ============================================================================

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
  v_service_fee integer := CASE WHEN NULLIF(p_payload->>'serviceFeeCents', '') IS NOT NULL THEN GREATEST((p_payload->>'serviceFeeCents')::integer, 0) ELSE NULL END;
  v_platform_commission integer := CASE WHEN NULLIF(p_payload->>'platformCommissionCents', '') IS NOT NULL THEN GREATEST((p_payload->>'platformCommissionCents')::integer, 0) ELSE NULL END;
  v_platform_fee integer := CASE WHEN NULLIF(p_payload->>'platformFeeCents', '') IS NOT NULL THEN GREATEST((p_payload->>'platformFeeCents')::integer, 0) ELSE NULL END;
  v_expected_payout integer := CASE WHEN NULLIF(p_payload->>'expectedPayoutCents', '') IS NOT NULL THEN GREATEST((p_payload->>'expectedPayoutCents')::integer, 0) ELSE NULL END;
  v_confirmed_payout integer := CASE WHEN NULLIF(p_payload->>'confirmedPayoutCents', '') IS NOT NULL THEN GREATEST((p_payload->>'confirmedPayoutCents')::integer, 0) ELSE NULL END;
  v_customer_paid integer := CASE WHEN NULLIF(p_payload->>'customerPaidCents', '') IS NOT NULL THEN GREATEST((p_payload->>'customerPaidCents')::integer, 0) ELSE NULL END;
  v_amount_to_collect integer := CASE WHEN NULLIF(p_payload->>'amountToCollectCents', '') IS NOT NULL THEN GREATEST((p_payload->>'amountToCollectCents')::integer, 0) ELSE NULL END;
  v_merchant_discount integer := CASE WHEN NULLIF(p_payload->>'merchantFundedDiscountCents', '') IS NOT NULL THEN GREATEST((p_payload->>'merchantFundedDiscountCents')::integer, 0) ELSE NULL END;
  v_platform_discount integer := CASE WHEN NULLIF(p_payload->>'platformFundedDiscountCents', '') IS NOT NULL THEN GREATEST((p_payload->>'platformFundedDiscountCents')::integer, 0) ELSE NULL END;
  v_platform_net integer;
  v_fulfillment text := COALESCE(NULLIF(trim(p_payload->>'fulfillmentType'), ''), 'delivery');
  v_raw_ownership text := lower(COALESCE(NULLIF(trim(p_payload->>'deliveryOwnership'), ''), 'unknown'));
  v_delivery_ownership text;
  v_delivery_ownership_source text;
  v_delivery_ownership_evidence jsonb := CASE WHEN jsonb_typeof(p_payload->'deliveryOwnershipEvidence') = 'object' THEN p_payload->'deliveryOwnershipEvidence' ELSE NULL END;
  v_payment_type text := COALESCE(NULLIF(trim(p_payload->>'paymentType'), ''), 'unknown');
  v_payment_method text := COALESCE(NULLIF(trim(p_payload->>'paymentMethod'), ''), 'pix');
  v_ext_payment_status text := COALESCE(NULLIF(trim(p_payload->>'externalPaymentStatus'), ''), '');
  v_collection_resp text := COALESCE(NULLIF(trim(p_payload->>'collectionResponsibility'), ''), '');
  v_fin_status text := COALESCE(NULLIF(trim(p_payload->>'financialReconciliationStatus'), ''), '');
  v_financial_snapshot jsonb := CASE WHEN jsonb_typeof(p_payload->'financialSnapshot') = 'object' THEN p_payload->'financialSnapshot' ELSE NULL END;
  v_payment_status text;
  v_payrec_amount integer;
  v_auto_accept boolean := COALESCE((p_payload->>'autoAccept')::boolean, false);
  v_initial_status text;
  v_customer_name text := COALESCE(NULLIF(trim(p_payload->>'customerName'), ''), 'Cliente Marketplace');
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
      'deliveryOwnership', v_existing_order.delivery_ownership,
      'hasUnmappedItems', v_existing_ext.has_unmapped_items,
      'idempotentHit', true
    );
  END IF;

  IF v_fulfillment NOT IN ('delivery', 'pickup') THEN
    v_fulfillment := 'delivery';
  END IF;

  IF v_fulfillment = 'pickup' THEN
    v_delivery_fee := 0;
    v_delivery_ownership := NULL;
    v_delivery_ownership_source := NULL;
  ELSE
    v_delivery_ownership := CASE
      WHEN v_raw_ownership IN ('marketplace', 'platform') THEN 'marketplace'
      WHEN v_raw_ownership = 'merchant' THEN 'merchant'
      ELSE 'unknown'
    END;
    v_delivery_ownership_source := COALESCE(
      NULLIF(trim(p_payload->>'deliveryOwnershipSource'), ''),
      CASE WHEN v_delivery_ownership = 'unknown' THEN 'unavailable' ELSE 'official_api' END
    );
    IF v_delivery_ownership_source NOT IN ('official_api', 'webhook_event', 'operator_manual', 'legacy_inferred', 'unavailable') THEN
      v_delivery_ownership_source := CASE WHEN v_delivery_ownership = 'unknown' THEN 'unavailable' ELSE 'official_api' END;
    END IF;
  END IF;

  IF v_payment_method NOT IN ('cash', 'card', 'pix') THEN
    v_payment_method := 'pix';
  END IF;

  IF v_payment_type NOT IN ('platform_online', 'store_cash', 'store_pos_card', 'unknown') THEN
    v_payment_type := 'unknown';
  END IF;

  IF v_ext_payment_status NOT IN ('paid', 'pending', 'unknown', 'refund_pending', 'refunded', 'canceled') THEN
    v_ext_payment_status := CASE
      WHEN v_payment_type = 'platform_online' THEN 'paid'
      WHEN v_payment_type IN ('store_cash', 'store_pos_card') THEN 'pending'
      ELSE 'unknown'
    END;
  END IF;

  IF v_collection_resp NOT IN ('marketplace', 'merchant', 'unknown') THEN
    v_collection_resp := CASE
      WHEN v_payment_type = 'platform_online' THEN 'marketplace'
      WHEN v_payment_type IN ('store_cash', 'store_pos_card') THEN 'merchant'
      ELSE 'unknown'
    END;
  END IF;

  IF v_fin_status NOT IN (
    'pending_settlement',
    'estimated',
    'settled',
    'not_applicable',
    'refund_pending',
    'refunded',
    'canceled',
    'unknown'
  ) THEN
    v_fin_status := CASE
      WHEN v_confirmed_payout IS NOT NULL THEN 'settled'
      WHEN v_expected_payout IS NOT NULL THEN 'estimated'
      WHEN v_collection_resp = 'marketplace' THEN 'pending_settlement'
      WHEN v_collection_resp = 'merchant' THEN 'not_applicable'
      ELSE 'unknown'
    END;
  END IF;

  -- Preserva `discountCents` e `totalCents` oficiais sem recalcular taxas inventadas
  v_discount := LEAST(v_discount, v_subtotal + v_delivery_fee);
  v_total := CASE
    WHEN NULLIF(p_payload->>'totalCents', '') IS NOT NULL
      THEN GREATEST((p_payload->>'totalCents')::integer, 0)
    ELSE GREATEST(v_subtotal + v_delivery_fee - v_discount, 0)
  END;

  -- `platform_fee_cents` e `platform_net_cents` NUNCA são chutados por 12% ou `service_price`
  v_platform_fee := COALESCE(v_platform_fee, v_platform_commission);
  v_platform_net := COALESCE(v_confirmed_payout, v_expected_payout);

  -- `orders.payment_status` só vira `'paid'` com comprovação explícita; `'unknown'` fica `'pending'` para não inflar pago/DRE
  v_payment_status := CASE WHEN v_ext_payment_status = 'paid' THEN 'paid' ELSE 'pending' END;
  v_payrec_amount := COALESCE(v_amount_to_collect, v_customer_paid, v_total);
  v_initial_status := CASE WHEN v_auto_accept THEN 'accepted' ELSE 'pending' END;

  IF v_fulfillment = 'delivery' THEN
    IF jsonb_typeof(p_payload->'deliveryAddressStructured') = 'object' THEN
      v_delivery_address := p_payload->'deliveryAddressStructured';
    ELSIF v_address_text IS NOT NULL THEN
      v_delivery_address := jsonb_build_object('formatted', v_address_text, 'source', p_provider);
    END IF;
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
    delivery_ownership,
    delivery_ownership_source,
    delivery_ownership_evidence,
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
    service_fee_cents,
    platform_commission_cents,
    expected_payout_cents,
    confirmed_payout_cents,
    customer_paid_cents,
    amount_to_collect_cents,
    merchant_funded_discount_cents,
    platform_funded_discount_cents,
    collection_responsibility,
    external_payment_status,
    financial_reconciliation_status,
    external_financial_snapshot,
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
    CASE
      WHEN v_fulfillment <> 'delivery' THEN NULL
      WHEN v_delivery_ownership = 'merchant' THEN 'Entrega própria (' || p_provider || ')'
      WHEN v_delivery_ownership = 'marketplace' THEN 'Entrega parceira (' || p_provider || ')'
      ELSE NULL
    END,
    v_delivery_address,
    v_delivery_ownership,
    v_delivery_ownership_source,
    v_delivery_ownership_evidence,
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
    v_service_fee,
    v_platform_commission,
    v_expected_payout,
    v_confirmed_payout,
    v_customer_paid,
    v_amount_to_collect,
    v_merchant_discount,
    v_platform_discount,
    v_collection_resp,
    v_ext_payment_status,
    v_fin_status,
    v_financial_snapshot,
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
    v_payrec_amount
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
    delivery_ownership,
    service_fee_cents,
    expected_payout_cents,
    external_payment_status,
    financial_snapshot,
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
    v_subtotal,
    v_platform_fee,
    v_platform_discount,
    v_platform_net,
    v_delivery_ownership,
    v_service_fee,
    v_expected_payout,
    v_ext_payment_status,
    v_financial_snapshot,
    v_has_unmapped,
    jsonb_build_object(
      'eventId', p_external_event_id,
      'fulfillmentType', v_fulfillment,
      'deliveryOwnership', v_delivery_ownership,
      'paymentType', v_payment_type,
      'paymentMethod', v_payment_method,
      'externalPaymentStatus', v_ext_payment_status,
      'collectionResponsibility', v_collection_resp
    )
  );

  RETURN jsonb_build_object(
    'orderId', v_order_id,
    'orderNumber', v_number,
    'operationalStatus', v_initial_status,
    'paymentStatus', v_payment_status,
    'deliveryOwnership', v_delivery_ownership,
    'hasUnmappedItems', v_has_unmapped,
    'idempotentHit', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_external_marketplace_order(uuid, uuid, uuid, text, text, text, jsonb) TO service_role;

-- ============================================================================
-- 3. RPC: reconcile_external_marketplace_order_status (transacional + financeira segura)
-- ============================================================================

DROP FUNCTION IF EXISTS public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text);

CREATE OR REPLACE FUNCTION public.reconcile_external_marketplace_order_status(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_next_status text,
  p_reason text DEFAULT NULL,
  p_external_event_id text DEFAULT NULL,
  p_refund_confirmed boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_ext_id text := NULLIF(btrim(COALESCE(p_external_event_id, '')), '');
  v_refund_confirmed boolean := COALESCE(p_refund_confirmed, false);
  v_is_marketplace_collection boolean := false;
  v_is_unknown_payment boolean := false;
  v_next_payment_status text;
  v_next_ext_payment_status text;
  v_next_fin_status text;
  v_curr_rank integer;
  v_next_rank integer;
  v_history_reason text;
  v_now timestamptz := now();
  v_has_local_confirm boolean := false;
BEGIN
  IF p_next_status NOT IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled') THEN
    RAISE EXCEPTION 'invalid_external_order_status' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_order.source, '') NOT IN ('99food', 'ifood')
     AND COALESCE(v_order.external_provider, '') NOT IN ('99food', 'ifood') THEN
    RAISE EXCEPTION 'non_marketplace_order' USING ERRCODE = 'P0001';
  END IF;

  v_is_marketplace_collection := (
    v_order.external_payment_type = 'platform_online'
    OR COALESCE(v_order.collection_responsibility, '') = 'marketplace'
  );
  v_is_unknown_payment := (
    COALESCE(v_order.external_payment_status, '') = 'unknown'
    OR COALESCE(v_order.collection_responsibility, '') = 'unknown'
  );

  SELECT EXISTS (
    SELECT 1 FROM public.payment_events
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND order_id = v_order.id
      AND action = 'confirm'
  ) INTO v_has_local_confirm;

  -- Idempotência e confirmação oficial posterior de reembolso online pelo marketplace
  IF v_order.operational_status = p_next_status THEN
    IF p_next_status = 'canceled'
       AND v_refund_confirmed
       AND v_is_marketplace_collection
       AND NOT v_has_local_confirm
       AND (
         COALESCE(v_order.external_payment_status, '') IN ('paid', 'refund_pending', 'canceled')
         OR v_order.payment_status <> 'refunded'
       ) THEN
      UPDATE public.orders
      SET payment_status = 'refunded',
          external_payment_status = 'refunded',
          financial_reconciliation_status = 'refunded',
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = 'canceled';

      UPDATE public.payment_records
      SET status = 'refunded', updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = v_order.id;

      UPDATE public.integration_external_orders
      SET external_payment_status = 'refunded',
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

      RETURN jsonb_build_object(
        'id', v_order.id,
        'previousStatus', v_order.operational_status,
        'operationalStatus', v_order.operational_status,
        'paymentStatus', 'refunded',
        'externalPaymentStatus', 'refunded',
        'financialReconciliationStatus', 'refunded',
        'updatedAt', v_now,
        'noOp', false
      );
    END IF;

    RETURN jsonb_build_object(
      'id', v_order.id,
      'previousStatus', v_order.operational_status,
      'operationalStatus', v_order.operational_status,
      'paymentStatus', v_order.payment_status,
      'externalPaymentStatus', v_order.external_payment_status,
      'financialReconciliationStatus', v_order.financial_reconciliation_status,
      'updatedAt', v_order.updated_at,
      'noOp', true
    );
  END IF;

  IF v_order.operational_status IN ('delivered', 'canceled') THEN
    RAISE EXCEPTION 'terminal_order_state' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status = 'dispatched' AND v_order.fulfillment_type <> 'delivery' THEN
    RAISE EXCEPTION 'invalid_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  v_curr_rank := CASE v_order.operational_status
    WHEN 'pending' THEN 0
    WHEN 'accepted' THEN 1
    WHEN 'preparing' THEN 2
    WHEN 'ready' THEN 3
    WHEN 'dispatched' THEN 4
    WHEN 'delivered' THEN 5
    ELSE -1
  END;

  v_next_rank := CASE p_next_status
    WHEN 'accepted' THEN 1
    WHEN 'preparing' THEN 2
    WHEN 'ready' THEN 3
    WHEN 'dispatched' THEN 4
    WHEN 'delivered' THEN 5
    WHEN 'canceled' THEN 99
    ELSE -1
  END;

  IF v_curr_rank < 0 OR v_next_rank < 0 THEN
    RAISE EXCEPTION 'invalid_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  IF p_next_status <> 'canceled' AND v_next_rank <= v_curr_rank THEN
    RAISE EXCEPTION 'regressive_external_order_transition' USING ERRCODE = 'P0001';
  END IF;

  -- Baixa atômica de estoque ao sair de `pending` diretamente para estágios ativos ou concluídos
  IF v_order.operational_status = 'pending'
     AND p_next_status IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered') THEN
    PERFORM public.apply_order_inventory_consumption(p_tenant_id, p_store_id, v_order.id, NULL);
  END IF;

  v_next_payment_status := v_order.payment_status;
  v_next_ext_payment_status := v_order.external_payment_status;
  v_next_fin_status := v_order.financial_reconciliation_status;

  IF p_next_status = 'canceled' THEN
    IF v_order.operational_status <> 'pending' THEN
      PERFORM public.reverse_order_inventory_consumption(
        p_tenant_id,
        p_store_id,
        v_order.id,
        NULL,
        COALESCE(v_reason, 'Cancelamento externo marketplace')
      );
    END IF;

    -- Cancelamento operacional separado de obrigação de estorno e de estorno efetivamente confirmado:
    -- 1) Pago online no marketplace (`platform_online` / `marketplace`):
    --    Nunca gera `payment_events.action = 'refund'` no caixa da loja.
    --    Só vira `'refunded'` com comprovação oficial (`p_refund_confirmed = true`); caso contrário fica `payment_status = 'canceled'` e `external_payment_status = 'refund_pending'`.
    -- 2) Cobrança local paga/confirmada (`payment_status = 'paid'` ou `v_has_local_confirm` na loja):
    --    NÃO é marcada automaticamente como `refunded` nem cria `payment_events.action = 'refund'` sintético; mantém `payment_status = 'paid'` e sinaliza pendência (`'refund_pending'`) até execução real de `refund_order_payment`.
    -- 3) Pagamento desconhecido: preserva `'unknown'` sem fabricar estorno.
    -- 4) Pagamento pendente não pago: cancela cobrança sem gerar `refund`.
    IF v_is_marketplace_collection AND NOT v_has_local_confirm THEN
      IF v_refund_confirmed THEN
        v_next_payment_status := 'refunded';
        v_next_ext_payment_status := 'refunded';
        v_next_fin_status := 'refunded';
      ELSE
        v_next_payment_status := 'canceled';
        v_next_ext_payment_status := CASE
          WHEN COALESCE(v_order.external_payment_status, '') IN ('paid', 'refund_pending') THEN 'refund_pending'
          ELSE 'canceled'
        END;
        v_next_fin_status := CASE
          WHEN v_next_ext_payment_status = 'refund_pending' THEN 'refund_pending'
          ELSE 'canceled'
        END;
      END IF;

      UPDATE public.orders
      SET operational_status = 'canceled',
          payment_status = v_next_payment_status,
          external_payment_status = v_next_ext_payment_status,
          financial_reconciliation_status = v_next_fin_status,
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;

      UPDATE public.payment_records
      SET status = v_next_payment_status, updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = v_order.id;

      UPDATE public.integration_external_orders
      SET external_payment_status = v_next_ext_payment_status,
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

    ELSIF v_order.payment_status = 'paid' OR v_has_local_confirm THEN
      v_next_payment_status := 'paid';
      v_next_ext_payment_status := 'refund_pending';
      v_next_fin_status := 'refund_pending';

      UPDATE public.orders
      SET operational_status = 'canceled',
          payment_status = 'paid',
          external_payment_status = 'refund_pending',
          financial_reconciliation_status = 'refund_pending',
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;

      UPDATE public.integration_external_orders
      SET external_payment_status = 'refund_pending',
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

    ELSIF v_is_unknown_payment THEN
      IF v_refund_confirmed THEN
        v_next_payment_status := 'refunded';
        v_next_ext_payment_status := 'refunded';
        v_next_fin_status := 'refunded';
      ELSE
        v_next_payment_status := 'canceled';
        v_next_ext_payment_status := 'unknown';
        v_next_fin_status := 'unknown';
      END IF;

      UPDATE public.orders
      SET operational_status = 'canceled',
          payment_status = v_next_payment_status,
          external_payment_status = v_next_ext_payment_status,
          financial_reconciliation_status = v_next_fin_status,
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;

      UPDATE public.payment_records
      SET status = v_next_payment_status,
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = v_order.id;

      UPDATE public.integration_external_orders
      SET external_payment_status = v_next_ext_payment_status,
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

    ELSE
      v_next_payment_status := CASE WHEN v_order.payment_status = 'pending' THEN 'canceled' ELSE v_order.payment_status END;
      v_next_ext_payment_status := 'canceled';
      v_next_fin_status := 'canceled';

      UPDATE public.orders
      SET operational_status = 'canceled',
          payment_status = v_next_payment_status,
          external_payment_status = 'canceled',
          financial_reconciliation_status = 'canceled',
          updated_at = v_now
      WHERE id = v_order.id
        AND operational_status = v_order.operational_status;

      UPDATE public.payment_records
      SET status = CASE WHEN status = 'pending' THEN 'canceled' ELSE status END,
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND order_id = v_order.id;

      UPDATE public.integration_external_orders
      SET external_payment_status = 'canceled',
          updated_at = v_now
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

      IF v_order.payment_status = 'pending' THEN
        INSERT INTO public.payment_events (
          tenant_id, store_id, order_id, action, method, amount_cents, performed_by_user_id, reason, created_at
        ) VALUES (
          p_tenant_id,
          p_store_id,
          v_order.id,
          'cancel',
          v_order.payment_method,
          COALESCE(v_order.amount_to_collect_cents, v_order.total_cents),
          NULL,
          COALESCE(v_reason, 'Cancelamento externo marketplace'),
          v_now
        );
      END IF;
    END IF;
  ELSE
    UPDATE public.orders
    SET operational_status = p_next_status,
        updated_at = v_now
    WHERE id = v_order.id
      AND operational_status = v_order.operational_status;
  END IF;

  v_history_reason := CASE
    WHEN v_reason IS NOT NULL AND v_ext_id IS NOT NULL THEN v_reason || ' [' || v_ext_id || ']'
    WHEN v_reason IS NOT NULL THEN v_reason
    WHEN v_ext_id IS NOT NULL THEN 'Reconciliação externa [' || v_ext_id || ']'
    ELSE 'Reconciliação externa marketplace'
  END;

  INSERT INTO public.order_status_history (
    tenant_id, order_id, previous_status, new_status, changed_by_user_id, source, reason
  ) VALUES (
    p_tenant_id, v_order.id, v_order.operational_status, p_next_status, NULL, 'system', v_history_reason
  );

  RETURN jsonb_build_object(
    'id', v_order.id,
    'previousStatus', v_order.operational_status,
    'operationalStatus', p_next_status,
    'paymentStatus', v_next_payment_status,
    'externalPaymentStatus', v_next_ext_payment_status,
    'financialReconciliationStatus', v_next_fin_status,
    'updatedAt', v_now,
    'noOp', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_external_marketplace_order_status(uuid, uuid, uuid, text, text, text, boolean) TO service_role;

-- ============================================================================
-- 4. Hardening de confirm_order_payment para blindar caixa contra pedidos online/indefinidos de marketplace
-- ============================================================================

CREATE OR REPLACE FUNCTION public.confirm_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_idempotency_key uuid,
  p_proof_reference text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_cash_session_id uuid := NULL;
  v_event_id uuid;
  v_collect_cents integer := 0;
  v_change_cents integer := 0;
  v_clean_proof text := NULLIF(trim(p_proof_reference), '');
BEGIN
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_existing_event
  FROM public.payment_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

  IF FOUND THEN
    IF v_existing_event.order_id <> p_order_id
       OR v_existing_event.action <> 'confirm'
       OR (v_clean_proof IS NOT NULL AND v_existing_event.proof_reference IS DISTINCT FROM v_clean_proof) THEN
      RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
    END IF;

    RETURN jsonb_build_object(
      'orderId', v_existing_event.order_id,
      'paymentStatus', 'paid',
      'method', v_existing_event.method,
      'amountCents', v_existing_event.amount_cents,
      'changeCents', v_existing_event.change_cents,
      'cashSessionId', v_existing_event.cash_session_id,
      'eventId', v_existing_event.id,
      'replayed', true
    );
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Proteção financeira multi-marketplace: pedido pago online no app ou indefinido não entra no caixa manual da loja
  IF v_order.external_payment_type = 'platform_online'
     OR COALESCE(v_order.collection_responsibility, '') = 'marketplace' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'marketplace_online_payment_not_store_collectible';
  END IF;

  IF COALESCE(v_order.external_payment_status, '') = 'unknown'
     OR COALESCE(v_order.collection_responsibility, '') = 'unknown' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'external_payment_status_unknown';
  END IF;

  v_collect_cents := COALESCE(v_order.amount_to_collect_cents, v_order.total_cents);

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.payment_records (
      tenant_id, order_id, method, status, amount_cents, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_order_id, v_order.payment_method, 'pending', v_collect_cents, now(), now()
    )
    RETURNING * INTO v_payrec;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id
         OR v_existing_event.action <> 'confirm'
         OR (v_clean_proof IS NOT NULL AND v_existing_event.proof_reference IS DISTINCT FROM v_clean_proof) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'paid',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'changeCents', v_existing_event.change_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  IF v_order.operational_status = 'canceled' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cannot_pay_canceled_order';
  END IF;
  IF v_order.payment_status = 'canceled' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_payment_canceled';
  END IF;
  IF v_order.payment_status = 'paid' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'payment_already_confirmed';
  END IF;
  IF v_order.payment_status = 'refunded' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_payment_refunded';
  END IF;
  IF v_order.payment_status <> 'pending' THEN
    RAISE EXCEPTION 'invalid_payment_status' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_cash_session
  FROM public.cash_sessions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
  FOR UPDATE;

  IF FOUND THEN
    v_cash_session_id := v_cash_session.id;
  END IF;

  IF v_order.payment_method = 'cash' THEN
    IF v_cash_session_id IS NULL THEN
      RAISE EXCEPTION 'cash_session_required' USING ERRCODE = 'P0001';
    END IF;

    IF v_order.change_for_cents IS NOT NULL AND v_order.change_for_cents > v_collect_cents THEN
      v_change_cents := v_order.change_for_cents - v_collect_cents;
    END IF;
  END IF;

  UPDATE public.orders
  SET payment_status = 'paid',
      external_payment_status = CASE WHEN external_payment_status IS NOT NULL THEN 'paid' ELSE NULL END,
      updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_records
  SET status = 'paid', amount_cents = v_collect_cents, updated_at = now()
  WHERE id = v_payrec.id;

  BEGIN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents, performed_by_user_id,
      proof_reference, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_cash_session_id,
      'confirm', v_order.payment_method, v_collect_cents, v_change_cents, p_actor_id,
      v_clean_proof, p_idempotency_key, now()
    ) RETURNING id INTO v_event_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id OR v_existing_event.action <> 'confirm' THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'paid',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'changeCents', v_existing_event.change_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_payment_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'paymentStatus', 'paid',
    'method', v_order.payment_method,
    'amountCents', v_collect_cents,
    'changeCents', v_change_cents,
    'cashSessionId', v_cash_session_id,
    'eventId', v_event_id,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_order_payment(uuid, uuid, uuid, uuid, uuid, text) TO service_role;

-- ============================================================================
-- 5. Hardening de refund_order_payment para estornos reais de cobrança local e blindagem multi-marketplace
-- ============================================================================

CREATE OR REPLACE FUNCTION public.refund_order_payment(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid,
  p_reason text,
  p_idempotency_key uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_existing_event public.payment_events%ROWTYPE;
  v_original_cash_session_id uuid := NULL;
  v_cash_session public.cash_sessions%ROWTYPE;
  v_cash_session_id uuid := NULL;
  v_event_id uuid;
  v_clean_reason text := NULLIF(trim(p_reason), '');
  v_refund_cents integer := 0;
  v_cash_sales integer := 0;
  v_cash_refunds integer := 0;
  v_supplies integer := 0;
  v_bleeds integer := 0;
  v_current_balance integer := 0;
BEGIN
  IF v_clean_reason IS NULL OR length(v_clean_reason) < 3 THEN
    RAISE EXCEPTION 'refund_reason_required' USING ERRCODE = 'P0001';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id
         OR v_existing_event.action <> 'refund'
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  -- Proteção financeira multi-marketplace: pagamento online via plataforma ou indefinido não gera devolução no caixa da loja
  IF v_order.external_payment_type = 'platform_online'
     OR COALESCE(v_order.collection_responsibility, '') = 'marketplace' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'marketplace_online_payment_not_store_refundable';
  END IF;

  IF COALESCE(v_order.external_payment_status, '') = 'unknown'
     OR COALESCE(v_order.collection_responsibility, '') = 'unknown' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'external_payment_status_unknown';
  END IF;

  v_refund_cents := COALESCE(v_order.amount_to_collect_cents, v_order.total_cents);

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.payment_records (
      tenant_id, order_id, method, status, amount_cents, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_order_id, v_order.payment_method, v_order.payment_status, v_refund_cents, now(), now()
    )
    RETURNING * INTO v_payrec;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id
         OR v_existing_event.action <> 'refund'
         OR (v_existing_event.reason IS DISTINCT FROM v_clean_reason) THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    END IF;
  END IF;

  IF v_order.payment_status = 'refunded' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'order_already_refunded';
  ELSIF v_order.payment_status <> 'paid' THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'cannot_refund_unpaid_order';
  END IF;

  IF v_order.payment_method = 'cash' THEN
    SELECT cash_session_id INTO v_original_cash_session_id
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id AND action = 'confirm'
    ORDER BY created_at DESC
    LIMIT 1;

    SELECT * INTO v_cash_session
    FROM public.cash_sessions
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open'
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'cash_session_required_for_cash_refund' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_sales
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'confirm' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_cash_refunds
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND action = 'refund' AND method = 'cash';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_supplies
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'supply';

    SELECT COALESCE(SUM(amount_cents), 0) INTO v_bleeds
    FROM public.cash_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND cash_session_id = v_cash_session.id AND type = 'bleed';

    v_current_balance := v_cash_session.opening_balance_cents + v_cash_sales - v_cash_refunds + v_supplies - v_bleeds;

    IF v_refund_cents > v_current_balance THEN
      RAISE EXCEPTION 'insufficient_cash_balance_for_refund' USING ERRCODE = 'P0001';
    END IF;

    v_cash_session_id := v_cash_session.id;
  END IF;

  UPDATE public.orders
  SET payment_status = 'refunded',
      external_payment_status = CASE WHEN external_payment_status IS NOT NULL THEN 'refunded' ELSE NULL END,
      financial_reconciliation_status = CASE WHEN financial_reconciliation_status IS NOT NULL THEN 'refunded' ELSE NULL END,
      updated_at = now()
  WHERE id = v_order.id;

  UPDATE public.payment_records
  SET status = 'refunded', updated_at = now()
  WHERE id = v_payrec.id;

  UPDATE public.integration_external_orders
  SET external_payment_status = CASE WHEN external_payment_status IS NOT NULL THEN 'refunded' ELSE NULL END,
      updated_at = now()
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = v_order.id;

  BEGIN
    INSERT INTO public.payment_events (
      tenant_id, store_id, order_id, cash_session_id,
      action, method, amount_cents, change_cents, performed_by_user_id,
      reason, idempotency_key, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_order.id, v_cash_session_id,
      'refund', v_order.payment_method, v_refund_cents, 0, p_actor_id,
      v_clean_reason, p_idempotency_key, now()
    ) RETURNING id INTO v_event_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT * INTO v_existing_event
    FROM public.payment_events
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_existing_event.order_id <> p_order_id OR v_existing_event.action <> 'refund' THEN
        RAISE EXCEPTION 'idempotency_key_mismatch' USING ERRCODE = 'P0001';
      END IF;

      RETURN jsonb_build_object(
        'orderId', v_existing_event.order_id,
        'paymentStatus', 'refunded',
        'method', v_existing_event.method,
        'amountCents', v_existing_event.amount_cents,
        'cashSessionId', v_existing_event.cash_session_id,
        'eventId', v_existing_event.id,
        'replayed', true
      );
    ELSE
      RAISE SQLSTATE 'PT409' USING MESSAGE = 'concurrent_refund_conflict';
    END IF;
  END;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'paymentStatus', 'refunded',
    'method', v_order.payment_method,
    'amountCents', v_refund_cents,
    'cashSessionId', v_cash_session_id,
    'originalCashSessionId', v_original_cash_session_id,
    'eventId', v_event_id,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_order_payment(uuid, uuid, uuid, uuid, text, uuid) TO service_role;

COMMIT;
