-- MVP-13B/C: Governança emergencial Mercado Pago e filtros de conciliação
-- Migration aditiva (não altera migrations históricas #35, #36 ou #45)

ALTER TABLE public.payment_provider_accounts
  ADD COLUMN IF NOT EXISTS emergency_blocked boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS emergency_blocked_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS emergency_blocked_reason text NULL,
  ADD COLUMN IF NOT EXISTS emergency_blocked_by_platform_user_id uuid NULL;

CREATE INDEX IF NOT EXISTS idx_payment_provider_accounts_emergency_blocked
  ON public.payment_provider_accounts (provider_code, environment, emergency_blocked);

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

CREATE OR REPLACE FUNCTION public.get_store_pix_reconciliation_summary_filtered(
  p_tenant_id uuid,
  p_store_id uuid,
  p_status_filter text DEFAULT NULL,
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'totalMatchingCharges', count(*)::int,
    'pendingCount', count(*) FILTER (WHERE reconciliation_status = 'pending_settlement')::int,
    'reconciledCount', count(*) FILTER (WHERE reconciliation_status = 'reconciled')::int,
    'divergentCount', count(*) FILTER (WHERE reconciliation_status = 'divergent')::int,
    'refundedCount', count(*) FILTER (WHERE reconciliation_status IN ('refunded', 'partially_refunded'))::int,
    'totalGrossCents', COALESCE(sum(gross_cents), 0)::bigint,
    'totalCommissionCents', COALESCE(sum(commission_cents), 0)::bigint,
    'totalGatewayFeeCents', COALESCE(sum(gateway_fee_cents), 0)::bigint,
    'totalEstimatedNetCents', COALESCE(sum(merchant_net_cents), 0)::bigint,
    'totalSettledNetCents', COALESCE(sum(settled_merchant_net_cents), 0)::bigint,
    'totalRefundedCents', COALESCE(sum(refunded_cents), 0)::bigint,
    'totalDivergenceCents', COALESCE(sum(reconciliation_divergence_cents), 0)::bigint
  )
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (p_status_filter IS NULL OR p_status_filter = 'all' OR reconciliation_status = p_status_filter)
    AND (p_from IS NULL OR created_at >= p_from)
    AND (p_to IS NULL OR created_at < p_to);
$$;

REVOKE ALL ON FUNCTION public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_store_pix_reconciliation_summary_filtered(uuid, uuid, text, timestamptz, timestamptz) TO service_role;
