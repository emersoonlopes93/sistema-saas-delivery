-- ============================================================================
-- Migration #46: MVP-10.6 Shadow Rollout Hardening
-- 1. RPC SQL preview_finance_backfill (sem truncamento PostgREST, semântica exata,
--    fonte canônica em order_financial_projections, breakdown por conta e tipo)
-- 2. Ajuste aditivo de NULLIF(gmv_cents, 0) em get_99food_financial_reconciliation_summary
--    para fallback real de meal_original_amount_cents quando API retorna gmv_cents = 0
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.preview_finance_backfill(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_orders_eligible integer := 0;
  v_orders_posted integer := 0;
  v_orders_net_cents bigint := 0;
  v_payables_eligible integer := 0;
  v_payables_posted integer := 0;
  v_payables_cents bigint := 0;
  v_settlements_eligible integer := 0;
  v_settlements_posted integer := 0;
  v_settlements_cents bigint := 0;
  v_courier_eligible integer := 0;
  v_courier_posted integer := 0;
  v_courier_cents bigint := 0;
  v_driver_eligible integer := 0;
  v_driver_posted integer := 0;
  v_driver_cents bigint := 0;
  v_accounts_count integer := 0;
  v_routing_rules_count integer := 0;
  v_open_issues_count integer := 0;
  v_by_account jsonb := '[]'::jsonb;
  v_already_posted integer := 0;
  v_total_eligible integer := 0;
BEGIN
  -- 1. Pedidos pagos e não cancelados usando projeções canônicas (financial_state = 'known')
  WITH eligible_orders AS (
    SELECT
      o.id,
      COALESCE(p.calculated_receivable_cents, p.estimated_receivable_cents, 0)::bigint AS canonical_net_cents
    FROM public.orders o
    JOIN public.order_financial_projections p
      ON p.tenant_id = o.tenant_id
     AND p.store_id = o.store_id
     AND p.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.payment_status = 'paid'
      AND o.operational_status <> 'canceled'
      AND p.financial_state = 'known'
  ),
  posted_orders AS (
    SELECT DISTINCT lt.origin_entity_id
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.status = 'posted'
      AND lt.origin_domain IN ('order_sale', 'order_payment_allocation')
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM posted_orders po
      WHERE po.origin_entity_id = eo.id::text
         OR po.origin_entity_id LIKE eo.id::text || ':%'
    ))::integer,
    COALESCE(SUM(eo.canonical_net_cents), 0)::bigint
  INTO v_orders_eligible, v_orders_posted, v_orders_net_cents
  FROM eligible_orders eo;

  -- 2. Pagamentos de contas a pagar
  WITH posted_payables AS (
    SELECT DISTINCT lt.origin_entity_id
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.status = 'posted'
      AND lt.origin_domain = 'payable_settlement'
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE EXISTS (SELECT 1 FROM posted_payables pp WHERE pp.origin_entity_id = fps.id::text))::integer,
    COALESCE(SUM(fps.amount_cents), 0)::bigint
  INTO v_payables_eligible, v_payables_posted, v_payables_cents
  FROM public.finance_payable_settlements fps
  WHERE fps.tenant_id = p_tenant_id
    AND fps.store_id = p_store_id;

  -- 3. Confirmações bancárias de repasses de marketplace
  WITH posted_settlements AS (
    SELECT DISTINCT lt.origin_entity_id
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.status = 'posted'
      AND lt.origin_domain = 'marketplace_settlement_confirmation'
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE EXISTS (
      SELECT 1 FROM posted_settlements ps
      WHERE ps.origin_entity_id = sc.settlement_id::text
         OR ps.origin_entity_id = sc.id::text
    ))::integer,
    COALESCE(SUM(sc.confirmed_amount_cents), 0)::bigint
  INTO v_settlements_eligible, v_settlements_posted, v_settlements_cents
  FROM public.marketplace_financial_settlement_confirmations sc
  WHERE sc.tenant_id = p_tenant_id
    AND sc.store_id = p_store_id;

  -- 4. Lotes de prestação de contas de entregadores
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE csb.ledger_transaction_id IS NOT NULL)::integer,
    COALESCE(SUM(csb.received_total_cents), 0)::bigint
  INTO v_courier_eligible, v_courier_posted, v_courier_cents
  FROM public.courier_settlement_batches csb
  WHERE csb.tenant_id = p_tenant_id
    AND csb.store_id = p_store_id;

  -- 5. Pagamentos de entregas a entregadores
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE ddp.ledger_transaction_id IS NOT NULL)::integer,
    COALESCE(SUM(ddp.amount_cents), 0)::bigint
  INTO v_driver_eligible, v_driver_posted, v_driver_cents
  FROM public.driver_delivery_payouts ddp
  WHERE ddp.tenant_id = p_tenant_id
    AND ddp.store_id = p_store_id;

  -- 6. Contas, regras de roteamento e pendências abertas
  SELECT count(*)::integer INTO v_accounts_count
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND active = true;

  SELECT count(*)::integer INTO v_routing_rules_count
  FROM public.finance_receipt_routing_rules
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND active = true;

  SELECT count(*)::integer INTO v_open_issues_count
  FROM public.finance_routing_issues
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open';

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'accountId', a.id,
    'name', a.name,
    'canonicalType', a.canonical_type,
    'providerCode', a.provider_code,
    'active', a.active,
    'openingBalanceCents', COALESCE(a.opening_balance_cents, 0),
    'availableCents', COALESCE(b.available_cents, 0),
    'projectedCents', COALESCE(b.projected_cents, 0),
    'inTransitCents', COALESCE(b.in_transit_cents, 0),
    'blockedCents', COALESCE(b.blocked_cents, 0)
  ) ORDER BY a.created_at ASC), '[]'::jsonb)
  INTO v_by_account
  FROM public.finance_bank_accounts a
  LEFT JOIN public.compute_finance_account_balances(p_tenant_id, p_store_id) b
    ON b.account_id = a.id
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id;

  v_total_eligible := v_orders_eligible + v_payables_eligible + v_settlements_eligible + v_courier_eligible + v_driver_eligible;
  v_already_posted := v_orders_posted + v_payables_posted + v_settlements_posted + v_courier_posted + v_driver_posted;

  RETURN jsonb_build_object(
    'counts', jsonb_build_object(
      'eligiblePaidOrders', v_orders_eligible,
      'eligiblePayables', v_payables_eligible,
      'eligibleConfirmedSettlements', v_settlements_eligible,
      'eligibleCourierBatches', v_courier_eligible,
      'eligibleDriverPayouts', v_driver_eligible,
      'alreadyPostedOrigins', v_already_posted,
      'pendingBackfillOrigins', GREATEST(0, v_total_eligible - v_already_posted),
      'missingRoutingDestinations', v_open_issues_count,
      'accountsCount', v_accounts_count,
      'routingRulesCount', v_routing_rules_count
    ),
    'totalsCents', jsonb_build_object(
      'ordersNetRecognizedCents', v_orders_net_cents,
      'payablesOutflowCents', v_payables_cents,
      'confirmedSettlementsCents', v_settlements_cents,
      'courierBatchesCents', v_courier_cents,
      'driverPayoutsCents', v_driver_cents
    ),
    'byMovementType', jsonb_build_array(
      jsonb_build_object(
        'movementType', 'order_sale',
        'originDomain', 'order_sale',
        'eligibleCount', v_orders_eligible,
        'postedCount', v_orders_posted,
        'pendingCount', GREATEST(0, v_orders_eligible - v_orders_posted),
        'totalCents', v_orders_net_cents
      ),
      jsonb_build_object(
        'movementType', 'payable_settlement',
        'originDomain', 'payable_settlement',
        'eligibleCount', v_payables_eligible,
        'postedCount', v_payables_posted,
        'pendingCount', GREATEST(0, v_payables_eligible - v_payables_posted),
        'totalCents', v_payables_cents
      ),
      jsonb_build_object(
        'movementType', 'settlement_liquidation',
        'originDomain', 'marketplace_settlement_confirmation',
        'eligibleCount', v_settlements_eligible,
        'postedCount', v_settlements_posted,
        'pendingCount', GREATEST(0, v_settlements_eligible - v_settlements_posted),
        'totalCents', v_settlements_cents
      ),
      jsonb_build_object(
        'movementType', 'courier_settlement',
        'originDomain', 'courier_settlement_batch',
        'eligibleCount', v_courier_eligible,
        'postedCount', v_courier_posted,
        'pendingCount', GREATEST(0, v_courier_eligible - v_courier_posted),
        'totalCents', v_courier_cents
      ),
      jsonb_build_object(
        'movementType', 'driver_payout',
        'originDomain', 'driver_delivery_payout',
        'eligibleCount', v_driver_eligible,
        'postedCount', v_driver_posted,
        'pendingCount', GREATEST(0, v_driver_eligible - v_driver_posted),
        'totalCents', v_driver_cents
      )
    ),
    'byAccount', v_by_account
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_99food_financial_reconciliation_summary(
  p_tenant_id uuid,
  p_store_id uuid,
  p_connection_id uuid DEFAULT NULL,
  p_start_ts timestamptz DEFAULT NULL,
  p_end_ts timestamptz DEFAULT NULL,
  p_order_type integer DEFAULT NULL,
  p_link_status text DEFAULT 'all',
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_discrepancy_only boolean DEFAULT false,
  p_settlement_date_scope text DEFAULT 'either'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bills record;
  v_settlements record;
  v_scope text := COALESCE(NULLIF(btrim(p_settlement_date_scope), ''), 'either');
BEGIN
  SELECT
    count(*)::integer AS total_bills_count,
    count(*) FILTER (WHERE b.order_id IS NOT NULL)::integer AS linked_order_count,
    count(*) FILTER (WHERE b.order_id IS NULL AND b.order_type <> 5)::integer AS unlinked_order_count,
    count(*) FILTER (WHERE b.order_type = 5)::integer AS non_order_expense_count,
    COALESCE(sum(COALESCE(NULLIF(b.gmv_cents, 0), NULLIF(b.meal_original_amount_cents, 0), b.order_amount_cents)) FILTER (WHERE b.order_type = 1), 0)::bigint AS gross_sales_cents,
    COALESCE(sum(b.order_amount_cents), 0)::bigint AS gross_order_amount_cents,
    COALESCE(sum(b.commission_base_amount_cents), 0)::bigint AS api_commission_base_cents,
    COALESCE(sum(b.commission_amount_cents), 0)::bigint AS api_commission_cents,
    COALESCE(sum(
      b.shop_activity_outcome_cents
      + b.shop_activity_subsidy_cents
      + COALESCE(b.free_delivery_outcome_cents, 0)
      + COALESCE(b.free_delivery_subsidy_cents, 0)
      + COALESCE(b.commission_subsidy_amount_cents, 0)
    ), 0)::bigint AS discounts_and_subsidies_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE b.order_type IN (2, 3, 4, 8, 9)), 0)::bigint AS refunds_and_adjustments_cents,
    COALESCE(sum(b.settlement_amount_cents), 0)::bigint AS api_settlement_net_cents,
    COALESCE(sum(b.settlement_amount_cents) FILTER (WHERE NOT EXISTS (
      SELECT 1
      FROM public.marketplace_financial_settlement_day_payments dp
      JOIN public.marketplace_financial_settlements s ON s.id = dp.settlement_id
      JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
      WHERE dp.tenant_id = b.tenant_id
        AND dp.store_id = b.store_id
        AND dp.day_payment_id = b.day_payment_id
    )), 0)::bigint AS api_unconfirmed_receivables_cents
  INTO v_bills
  FROM public.marketplace_financial_bill_entries b
  WHERE b.tenant_id = p_tenant_id
    AND b.store_id = p_store_id
    AND (p_connection_id IS NULL OR b.connection_id = p_connection_id)
    AND (p_start_ts IS NULL OR b.business_at >= p_start_ts)
    AND (p_end_ts IS NULL OR b.business_at <= p_end_ts)
    AND (p_order_type IS NULL OR b.order_type = p_order_type)
    AND (
      p_link_status = 'all'
      OR (p_link_status = 'linked' AND b.order_id IS NOT NULL)
      OR (p_link_status = 'unlinked' AND b.order_id IS NULL)
    );

  SELECT
    count(*)::integer AS settlements_total_count,
    COALESCE(sum(s.withdraw_amount_cents), 0)::bigint AS settlements_total_withdraw_cents,
    count(*) FILTER (
      WHERE s.has_composition_discrepancy = true
         OR s.provider_status = 'reconciliation_discrepancy'
         OR sc.status = 'post_confirm_divergence'
    )::integer AS settlements_discrepancy_count,
    count(sc.id)::integer AS confirmed_settlement_count,
    COALESCE(sum(sc.confirmed_amount_cents), 0)::bigint AS confirmed_bank_amount_cents,
    COALESCE(sum(s.withdraw_amount_cents) FILTER (WHERE sc.id IS NULL), 0)::bigint AS pending_confirmation_withdraw_cents
  INTO v_settlements
  FROM public.marketplace_financial_settlements s
  LEFT JOIN public.marketplace_financial_settlement_confirmations sc ON sc.settlement_id = s.id
  WHERE s.tenant_id = p_tenant_id
    AND s.store_id = p_store_id
    AND (p_connection_id IS NULL OR s.connection_id = p_connection_id)
    AND (
      (p_start_date IS NULL AND p_end_date IS NULL)
      OR (
        v_scope = 'withdraw_date'
        AND (p_start_date IS NULL OR s.withdraw_date >= p_start_date)
        AND (p_end_date IS NULL OR s.withdraw_date <= p_end_date)
      )
      OR (
        v_scope = 'settlement_window'
        AND (p_start_date IS NULL OR s.settle_end_date >= p_start_date)
        AND (p_end_date IS NULL OR s.settle_start_date <= p_end_date)
      )
      OR (
        v_scope NOT IN ('withdraw_date', 'settlement_window')
        AND (
          ((p_start_date IS NULL OR s.withdraw_date >= p_start_date) AND (p_end_date IS NULL OR s.withdraw_date <= p_end_date))
          OR ((p_start_date IS NULL OR s.settle_end_date >= p_start_date) AND (p_end_date IS NULL OR s.settle_start_date <= p_end_date))
        )
      )
    )
    AND (
      NOT COALESCE(p_discrepancy_only, false)
      OR s.has_composition_discrepancy = true
      OR s.provider_status = 'reconciliation_discrepancy'
      OR sc.status = 'post_confirm_divergence'
    );

  RETURN jsonb_build_object(
    'totalBillsCount', v_bills.total_bills_count,
    'linkedOrderCount', v_bills.linked_order_count,
    'unlinkedOrderCount', v_bills.unlinked_order_count,
    'nonOrderExpenseCount', v_bills.non_order_expense_count,
    'grossSalesCents', v_bills.gross_sales_cents,
    'grossOrderAmountCents', v_bills.gross_order_amount_cents,
    'apiCommissionBaseCents', v_bills.api_commission_base_cents,
    'apiCommissionCents', v_bills.api_commission_cents,
    'discountsAndSubsidiesCents', v_bills.discounts_and_subsidies_cents,
    'refundsAndAdjustmentsCents', v_bills.refunds_and_adjustments_cents,
    'apiReceivablesCents', v_bills.api_unconfirmed_receivables_cents,
    'apiSettlementNetCents', v_bills.api_settlement_net_cents,
    'settlementsTotalCount', v_settlements.settlements_total_count,
    'settlementsTotalWithdrawCents', v_settlements.settlements_total_withdraw_cents,
    'settlementsDiscrepancyCount', v_settlements.settlements_discrepancy_count,
    'confirmedSettlementCount', v_settlements.confirmed_settlement_count,
    'confirmedBankAmountCents', v_settlements.confirmed_bank_amount_cents,
    'pendingConfirmationWithdrawCents', v_settlements.pending_confirmation_withdraw_cents
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.preview_finance_backfill(uuid, uuid),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.preview_finance_backfill(uuid, uuid),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)
TO service_role;

COMMIT;
