-- MVP-13B/C: Governança emergencial Mercado Pago, Outbox Transacional Financeira e Conciliação
-- Migration aditiva (#47 após PR #50; não altera migrations históricas #35, #36, #45 ou PR #50)

ALTER TABLE public.payment_provider_accounts
  ADD COLUMN IF NOT EXISTS emergency_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS emergency_blocked_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS emergency_blocked_reason text NULL,
  ADD COLUMN IF NOT EXISTS emergency_blocked_by_platform_user_id uuid NULL;

CREATE INDEX IF NOT EXISTS idx_payment_provider_accounts_emergency_blocked
  ON public.payment_provider_accounts (provider_code, environment, emergency_blocked);

ALTER TABLE public.payment_charges
  ADD COLUMN IF NOT EXISTS receivable_account_id uuid NULL,
  ADD COLUMN IF NOT EXISTS wallet_account_id uuid NULL,
  ADD COLUMN IF NOT EXISTS financial_sync_status text NOT NULL DEFAULT 'pending'
    CHECK (financial_sync_status IN ('pending', 'outbox_queued', 'routing_issue', 'not_applicable'));

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_payment_charges_receivable_account'
  ) THEN
    ALTER TABLE public.payment_charges
      ADD CONSTRAINT fk_payment_charges_receivable_account
      FOREIGN KEY (tenant_id, store_id, receivable_account_id)
      REFERENCES public.finance_bank_accounts(tenant_id, store_id, id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_payment_charges_wallet_account'
  ) THEN
    ALTER TABLE public.payment_charges
      ADD CONSTRAINT fk_payment_charges_wallet_account
      FOREIGN KEY (tenant_id, store_id, wallet_account_id)
      REFERENCES public.finance_bank_accounts(tenant_id, store_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.payment_financial_sync_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  semantic_key text NOT NULL,
  event_kind text NOT NULL CHECK (event_kind IN ('confirmed', 'released', 'refunded')),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'pending_routing', 'completed', 'skipped_shadow')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, store_id, semantic_key),
  FOREIGN KEY (tenant_id, store_id, charge_id)
    REFERENCES public.payment_charges(tenant_id, store_id, id) ON DELETE CASCADE
);

ALTER TABLE public.payment_financial_sync_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_financial_sync_tasks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_financial_sync_tasks TO service_role;

CREATE INDEX IF NOT EXISTS idx_payment_financial_sync_tasks_pending
  ON public.payment_financial_sync_tasks (tenant_id, store_id, status, created_at)
  WHERE status IN ('pending', 'pending_routing', 'skipped_shadow');

CREATE OR REPLACE FUNCTION public.admin_set_payment_provider_emergency_block(
  p_account_id uuid,
  p_blocked boolean,
  p_reason text DEFAULT NULL,
  p_platform_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account public.payment_provider_accounts%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF p_blocked AND v_reason IS NULL THEN
    RAISE EXCEPTION 'emergency_block_reason_required';
  END IF;

  SELECT * INTO v_account
  FROM public.payment_provider_accounts
  WHERE id = p_account_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_provider_account_not_found';
  END IF;

  UPDATE public.payment_provider_accounts
  SET
    emergency_blocked = p_blocked,
    emergency_blocked_at = CASE WHEN p_blocked THEN v_now ELSE NULL END,
    emergency_blocked_reason = CASE WHEN p_blocked THEN v_reason ELSE NULL END,
    emergency_blocked_by_platform_user_id = CASE WHEN p_blocked THEN p_platform_user_id ELSE NULL END,
    pix_enabled = CASE WHEN p_blocked THEN false ELSE pix_enabled END,
    split_enabled = CASE WHEN p_blocked THEN false ELSE split_enabled END,
    updated_at = v_now
  WHERE id = p_account_id;

  RETURN jsonb_build_object(
    'ok', true,
    'accountId', v_account.id,
    'tenantId', v_account.tenant_id,
    'storeId', v_account.store_id,
    'providerCode', v_account.provider_code,
    'environment', v_account.environment,
    'emergencyBlocked', p_blocked,
    'emergencyBlockedAt', CASE WHEN p_blocked THEN v_now ELSE NULL END,
    'reason', CASE WHEN p_blocked THEN v_reason ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_payment_provider_emergency_block(uuid, boolean, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_payment_provider_emergency_block(uuid, boolean, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_online_pix_event_with_outbox(
  p_event_id uuid,
  p_token text,
  p_action text,
  p_payload jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
  v_event public.payment_provider_events%ROWTYPE;
  v_charge public.payment_charges%ROWTYPE;
  v_refund jsonb;
  v_ref_id text;
  v_ref_amt integer;
  v_now timestamptz := clock_timestamp();
BEGIN
  v_res := public.apply_online_pix_event(p_event_id, p_token, p_action, p_payload);

  IF p_action = 'processed' THEN
    SELECT * INTO v_event FROM public.payment_provider_events WHERE id = p_event_id;
    IF v_event.charge_id IS NOT NULL THEN
      SELECT * INTO v_charge FROM public.payment_charges WHERE id = v_event.charge_id;
      IF FOUND THEN
        IF lower(COALESCE(p_payload->>'status', '')) IN ('approved', 'refunded') THEN
          INSERT INTO public.payment_financial_sync_tasks (
            tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
          ) VALUES (
            v_charge.tenant_id, v_charge.store_id, v_charge.id,
            'pix_confirm:' || v_charge.id::text,
            'confirmed',
            jsonb_build_object(
              'chargeId', v_charge.id,
              'orderId', v_charge.order_id,
              'providerCode', v_charge.provider_code,
              'grossCents', v_charge.gross_cents,
              'commissionCents', v_charge.commission_cents,
              'splitStrategy', v_charge.split_strategy,
              'confirmedAt', COALESCE(v_charge.confirmed_at, v_now)
            ),
            'pending', v_now, v_now
          )
          ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
        END IF;

        IF p_payload ? 'refunds' AND jsonb_typeof(p_payload->'refunds') = 'array' THEN
          FOR v_refund IN SELECT value FROM jsonb_array_elements(p_payload->'refunds')
          LOOP
            IF lower(COALESCE(v_refund->>'status', '')) = 'approved' THEN
              v_ref_id := NULLIF(btrim(COALESCE(v_refund->>'id', '')), '');
              v_ref_amt := COALESCE((v_refund->>'amountCents')::integer, 0);
              IF v_ref_id IS NOT NULL AND v_ref_amt > 0 THEN
                INSERT INTO public.payment_financial_sync_tasks (
                  tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
                ) VALUES (
                  v_charge.tenant_id, v_charge.store_id, v_charge.id,
                  'pix_refund:' || v_charge.id::text || ':' || v_ref_id,
                  'refunded',
                  jsonb_build_object(
                    'chargeId', v_charge.id,
                    'orderId', v_charge.order_id,
                    'providerCode', v_charge.provider_code,
                    'providerRefundId', v_ref_id,
                    'refundDeltaCents', v_ref_amt,
                    'grossCents', v_charge.gross_cents,
                    'commissionCents', v_charge.commission_cents,
                    'refundedAt', v_now
                  ),
                  'pending', v_now, v_now
                )
                ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
              END IF;
            END IF;
          END LOOP;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_online_pix_event_with_outbox(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_online_pix_event_with_outbox(uuid, text, text, jsonb) TO service_role;

-- Confirmação atômica (criação já aprovada e consulta autoritativa manual): confirma a cobrança e
-- persiste a tarefa financeira durável na MESMA transação, inclusive com o ledger em modo sombra.
CREATE OR REPLACE FUNCTION public.confirm_online_pix_charge_with_outbox(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_provider_charge_id text,
  p_paid_cents integer,
  p_provider_status_detail text DEFAULT NULL,
  p_confirmed_at timestamptz DEFAULT now(),
  p_allow_late_confirmation boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_charge public.payment_charges%ROWTYPE;
  v_res jsonb;
  v_now timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v_charge
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_charge_not_found' USING ERRCODE = 'P0001';
  END IF;

  v_res := public.confirm_online_pix_charge(
    p_tenant_id => p_tenant_id,
    p_store_id => p_store_id,
    p_charge_id => p_charge_id,
    p_provider_charge_id => p_provider_charge_id,
    p_paid_cents => p_paid_cents,
    p_provider_status => 'approved',
    p_provider_status_detail => p_provider_status_detail,
    p_confirmed_at => p_confirmed_at,
    p_record_commission => v_charge.split_strategy <> 'none',
    p_commission_entry_type => CASE WHEN v_charge.split_strategy = 'native_split' THEN 'processed' ELSE 'accrued' END,
    p_allow_late_confirmation => p_allow_late_confirmation
  );

  SELECT * INTO v_charge FROM public.payment_charges WHERE id = p_charge_id;

  INSERT INTO public.payment_financial_sync_tasks (
    tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
  ) VALUES (
    v_charge.tenant_id, v_charge.store_id, v_charge.id,
    'pix_confirm:' || v_charge.id::text,
    'confirmed',
    jsonb_build_object(
      'chargeId', v_charge.id,
      'orderId', v_charge.order_id,
      'providerCode', v_charge.provider_code,
      'grossCents', v_charge.gross_cents,
      'commissionCents', v_charge.commission_cents,
      'splitStrategy', v_charge.split_strategy,
      'confirmedAt', COALESCE(v_charge.confirmed_at, v_now)
    ),
    'pending', v_now, v_now
  )
  ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;

  RETURN v_res || jsonb_build_object('financialTaskQueued', true);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_online_pix_charge_with_outbox(uuid, uuid, uuid, text, integer, text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_online_pix_charge_with_outbox(uuid, uuid, uuid, text, integer, text, timestamptz, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.reconcile_online_pix_settlement_with_outbox(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_provider_code text,
  p_provider_charge_id text,
  p_settlement_reference text,
  p_evidence_source text,
  p_evidence_hash text,
  p_gross_cents integer,
  p_gateway_fee_cents integer,
  p_settled_platform_commission_cents integer,
  p_settled_merchant_net_cents integer,
  p_settled_at timestamptz,
  p_raw_evidence jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
  v_now timestamptz := clock_timestamp();
  v_charge public.payment_charges%ROWTYPE;
BEGIN
  v_res := public.reconcile_online_pix_settlement(
    p_tenant_id, p_store_id, p_charge_id, p_provider_code, p_provider_charge_id,
    p_settlement_reference, p_evidence_source, p_evidence_hash, p_gross_cents,
    p_gateway_fee_cents, p_settled_platform_commission_cents, p_settled_merchant_net_cents,
    p_settled_at, p_raw_evidence
  );

  SELECT * INTO v_charge FROM public.payment_charges WHERE id = p_charge_id AND tenant_id = p_tenant_id;

  IF p_settled_merchant_net_cents IS NOT NULL AND p_settled_at IS NOT NULL THEN
    INSERT INTO public.payment_financial_sync_tasks (
      tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, p_charge_id,
      'pix_release:' || p_charge_id::text || ':' || p_settlement_reference,
      'released',
      jsonb_build_object(
        'chargeId', p_charge_id,
        'orderId', v_charge.order_id,
        'providerCode', p_provider_code,
        'settlementReference', p_settlement_reference,
        'evidenceHash', p_evidence_hash,
        'grossCents', p_gross_cents,
        'gatewayFeeCents', p_gateway_fee_cents,
        'settledPlatformCommissionCents', p_settled_platform_commission_cents,
        'initialCommissionCents', v_charge.commission_cents,
        'settledMerchantNetCents', p_settled_merchant_net_cents,
        'settledAt', p_settled_at
      ),
      'pending', v_now, v_now
    )
    ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
  END IF;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_online_pix_settlement_with_outbox(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_online_pix_settlement_with_outbox(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer, integer, timestamptz, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_online_pix_refund_with_outbox(
  p_operation_id uuid,
  p_tenant_id uuid,
  p_provider_refund_id text,
  p_amount_cents integer,
  p_token text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
  v_op public.payment_refund_operations%ROWTYPE;
  v_charge public.payment_charges%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  v_res := public.complete_online_pix_refund(
    p_operation_id, p_tenant_id, p_provider_refund_id, p_amount_cents, p_token
  );

  SELECT * INTO v_op FROM public.payment_refund_operations WHERE id = p_operation_id AND tenant_id = p_tenant_id;
  IF FOUND THEN
    SELECT * INTO v_charge FROM public.payment_charges WHERE id = v_op.charge_id;
    IF FOUND THEN
      INSERT INTO public.payment_financial_sync_tasks (
        tenant_id, store_id, charge_id, semantic_key, event_kind, payload_json, status, created_at, updated_at
      ) VALUES (
        v_charge.tenant_id, v_charge.store_id, v_charge.id,
        'pix_refund:' || v_charge.id::text || ':' || p_provider_refund_id,
        'refunded',
        jsonb_build_object(
          'chargeId', v_charge.id,
          'orderId', v_charge.order_id,
          'providerCode', v_charge.provider_code,
          'providerRefundId', p_provider_refund_id,
          'refundDeltaCents', p_amount_cents,
          'grossCents', v_charge.gross_cents,
          'commissionCents', v_charge.commission_cents,
          'refundedAt', v_now
        ),
        'pending', v_now, v_now
      )
      ON CONFLICT (tenant_id, store_id, semantic_key) DO NOTHING;
    END IF;
  END IF;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_online_pix_refund_with_outbox(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_online_pix_refund_with_outbox(uuid, uuid, text, integer, text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_store_pix_reconciliation_summary_filtered(
  p_tenant_id uuid,
  p_store_id uuid,
  p_status_filter text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_search text DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH filtered AS (
    SELECT *
    FROM public.payment_charges
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND (p_status_filter IS NULL OR p_status_filter = 'all' OR reconciliation_status = p_status_filter)
      AND (p_from IS NULL OR created_at >= p_from)
      AND (p_to IS NULL OR created_at < p_to)
      AND (
        NULLIF(btrim(COALESCE(p_search, '')), '') IS NULL
        OR provider_charge_id ILIKE '%' || replace(replace(replace(btrim(p_search), '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
        OR id::text = btrim(p_search)
        OR order_id::text = btrim(p_search)
      )
  )
  SELECT jsonb_build_object(
    'totalMatchingCharges', count(*)::int,
    'pendingCount', count(*) FILTER (WHERE reconciliation_status = 'pending_settlement')::int,
    'confirmedCount', count(*) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded'))::int,
    'expiredCount', count(*) FILTER (WHERE status = 'expired')::int,
    'reconciledCount', count(*) FILTER (WHERE reconciliation_status = 'reconciled')::int,
    'divergentCount', count(*) FILTER (WHERE reconciliation_status = 'divergent')::int,
    'refundedCount', count(*) FILTER (WHERE reconciliation_status IN ('refunded', 'partially_refunded'))::int,
    'gatewayFeeKnownCount', count(*) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded') AND gateway_fee_cents IS NOT NULL)::int,
    'totalGrossCents', COALESCE(sum(gross_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'unpaidGrossCents', COALESCE(sum(gross_cents) FILTER (WHERE status NOT IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalCommissionCents', COALESCE(sum(commission_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalGatewayFeeCents', COALESCE(sum(gateway_fee_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalEstimatedNetCents', COALESCE(sum(merchant_net_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalSettledNetCents', COALESCE(sum(settled_merchant_net_cents) FILTER (WHERE status IN ('confirmed', 'partially_refunded', 'refunded')), 0)::bigint,
    'totalRefundedCents', COALESCE(sum(refunded_cents), 0)::bigint,
    'totalDivergenceCents', COALESCE(sum(reconciliation_divergence_cents), 0)::bigint
  )
  FROM filtered;
$$;

REVOKE ALL ON FUNCTION public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamptz, timestamptz, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamptz, timestamptz, text) TO service_role;
