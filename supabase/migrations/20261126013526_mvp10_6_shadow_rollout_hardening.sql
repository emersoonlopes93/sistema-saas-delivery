-- ============================================================================
-- Migration #46: MVP-10.6 Shadow Rollout Hardening
-- 1. Data de corte efetiva (D0), abertura financeira auditável (finance_opening_balances)
--    e bloqueio transacional de fatos anteriores ao corte + imutabilidade de cutoff_at
-- 2. compute_finance_account_balances + post_finance_ledger_transaction com saldos iniciais
--    por conta e bucket (incluindo projected / in_transit para liquidações pós-D0)
-- 3. preview_finance_backfill SQL por parcela, corte D0, cobertura e simulação de destinos
-- 4. get_99food_financial_reconciliation_summary separando GMV vendas vs itens pós-reversões
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Evolução de finance_ledger_rollout_policies e tabela finance_opening_balances
-- ----------------------------------------------------------------------------
ALTER TABLE public.finance_ledger_rollout_policies
  ADD COLUMN IF NOT EXISTS cutoff_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cutoff_timezone text NOT NULL DEFAULT 'America/Sao_Paulo',
  ADD COLUMN IF NOT EXISTS opening_confirmed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS opening_confirmed_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS opening_evidence_ref text NULL CHECK (opening_evidence_ref IS NULL OR char_length(opening_evidence_ref) <= 200),
  ADD COLUMN IF NOT EXISTS opening_notes text NULL CHECK (opening_notes IS NULL OR char_length(opening_notes) <= 500);

CREATE TABLE IF NOT EXISTS public.finance_opening_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  account_id uuid NOT NULL,
  balance_bucket text NOT NULL CHECK (balance_bucket IN ('available', 'projected', 'in_transit', 'blocked')),
  opening_balance_cents bigint NOT NULL,
  cutoff_at timestamptz NOT NULL,
  evidence_ref text NULL CHECK (evidence_ref IS NULL OR char_length(evidence_ref) <= 200),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  confirmed_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id) REFERENCES public.finance_bank_accounts(id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, account_id, balance_bucket)
);

ALTER TABLE public.finance_opening_balances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_opening_balances FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.finance_opening_balances TO service_role;

DROP POLICY IF EXISTS finance_opening_balances_tenant_select ON public.finance_opening_balances;
CREATE POLICY finance_opening_balances_tenant_select ON public.finance_opening_balances
  FOR SELECT TO authenticated USING (private.is_tenant_member(tenant_id));

CREATE OR REPLACE FUNCTION public.enforce_finance_rollout_cutoff_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.cutoff_at IS DISTINCT FROM OLD.cutoff_at OR NEW.cutoff_timezone IS DISTINCT FROM OLD.cutoff_timezone)
     AND OLD.cutoff_at IS NOT NULL
     AND COALESCE(current_setting('pedehub.allow_cutoff_correction', true), '') <> '1' THEN
    IF EXISTS (
      SELECT 1
      FROM public.finance_ledger_transactions t
      WHERE t.tenant_id = OLD.tenant_id
        AND t.store_id = OLD.store_id
        AND t.status = 'posted'
    ) THEN
      RAISE EXCEPTION 'cutoff_date_immutable_after_postings' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_finance_rollout_cutoff_immutable ON public.finance_ledger_rollout_policies;
CREATE TRIGGER trg_finance_rollout_cutoff_immutable
  BEFORE UPDATE ON public.finance_ledger_rollout_policies
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_rollout_cutoff_immutability();

CREATE OR REPLACE FUNCTION public.enforce_finance_opening_balances_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_store_id uuid := COALESCE(NEW.store_id, OLD.store_id);
BEGIN
  IF COALESCE(current_setting('pedehub.allow_cutoff_correction', true), '') <> '1' THEN
    IF EXISTS (
      SELECT 1
      FROM public.finance_ledger_transactions t
      WHERE t.tenant_id = v_tenant_id
        AND t.store_id = v_store_id
        AND t.status = 'posted'
    ) THEN
      RAISE EXCEPTION 'opening_balances_immutable_after_postings' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_finance_opening_balances_immutable ON public.finance_opening_balances;
CREATE TRIGGER trg_finance_opening_balances_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.finance_opening_balances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_opening_balances_immutability();

CREATE OR REPLACE FUNCTION public.assert_finance_rollout_activation_ready(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_liquid_count integer := 0;
  v_rules_count integer := 0;
  v_ambiguous_count integer := 0;
  v_incompatible_count integer := 0;
  v_open_issues integer := 0;
  v_missing_opening_accounts integer := 0;
BEGIN
  SELECT count(*)::integer INTO v_liquid_count
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND active = true
    AND canonical_type IN ('cash_register', 'bank_account', 'digital_wallet');

  IF v_liquid_count = 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:liquid_account_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_rules_count
  FROM public.finance_receipt_routing_rules
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND active = true;

  IF v_rules_count = 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:routing_rules_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_ambiguous_count
  FROM (
    SELECT 1
    FROM public.finance_receipt_routing_rules
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND active = true
    GROUP BY
      COALESCE(sales_channel, '*'),
      payment_method,
      COALESCE(provider_code, '*'),
      COALESCE(collection_responsibility, '*'),
      COALESCE(receipt_modality, '*'),
      priority
    HAVING count(*) > 1
  ) dup;

  IF v_ambiguous_count > 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:ambiguous_routing_rules' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_incompatible_count
  FROM public.finance_receipt_routing_rules r
  JOIN public.finance_bank_accounts a ON a.id = r.destination_account_id
  WHERE r.tenant_id = p_tenant_id
    AND r.store_id = p_store_id
    AND r.active = true
    AND (
      a.active = false
      OR (a.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable') AND r.destination_bucket <> 'projected')
      OR (a.canonical_type IN ('in_transit', 'courier_cash') AND r.destination_bucket <> 'in_transit')
      OR (a.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet') AND r.destination_bucket NOT IN ('available', 'blocked'))
    );

  IF v_incompatible_count > 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:incompatible_routing_rules' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_open_issues
  FROM public.finance_routing_issues
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND status = 'open';

  IF v_open_issues > 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:open_routing_issues' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_missing_opening_accounts
  FROM public.finance_bank_accounts a
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id
    AND a.active = true
    AND NOT EXISTS (
      SELECT 1
      FROM public.finance_opening_balances ob
      WHERE ob.tenant_id = p_tenant_id
        AND ob.store_id = p_store_id
        AND ob.account_id = a.id
    );

  IF v_missing_opening_accounts > 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:incomplete_opening_balances' USING ERRCODE = 'P0001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_finance_rollout_activation_ready(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_finance_rollout_activation_ready(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_finance_rollout_policy_guards()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tz text := COALESCE(NULLIF(btrim(NEW.cutoff_timezone), ''), 'America/Sao_Paulo');
  v_local_ts timestamp;
BEGIN
  IF NEW.cutoff_at IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'invalid_store_timezone' USING ERRCODE = '22023';
    END IF;
    v_local_ts := NEW.cutoff_at AT TIME ZONE v_tz;
    IF v_local_ts <> date_trunc('day', v_local_ts) THEN
      RAISE EXCEPTION 'cutoff_must_be_midnight_in_store_timezone' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NEW.ledger_posting_enabled = true THEN
    IF NEW.cutoff_at IS NULL THEN
      RAISE EXCEPTION 'opening_prerequisites_not_met:cutoff_at_required' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.opening_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'opening_prerequisites_not_met:opening_not_confirmed' USING ERRCODE = 'P0001';
    END IF;
    IF NULLIF(btrim(NEW.opening_evidence_ref), '') IS NULL THEN
      RAISE EXCEPTION 'opening_prerequisites_not_met:opening_evidence_required' USING ERRCODE = 'P0001';
    END IF;
    PERFORM public.assert_finance_rollout_activation_ready(NEW.tenant_id, NEW.store_id);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_finance_rollout_policy_guards ON public.finance_ledger_rollout_policies;
CREATE TRIGGER trg_finance_rollout_policy_guards
  BEFORE INSERT OR UPDATE ON public.finance_ledger_rollout_policies
  FOR EACH ROW EXECUTE FUNCTION public.enforce_finance_rollout_policy_guards();

-- ----------------------------------------------------------------------------
-- 2. RPC confirm_finance_opening_and_rollout (valida pré-requisitos e abre corte D0)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_finance_opening_and_rollout(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor_user_id uuid,
  p_cutoff_at timestamptz,
  p_cutoff_timezone text DEFAULT 'America/Sao_Paulo',
  p_opening_evidence_ref text DEFAULT NULL,
  p_opening_notes text DEFAULT NULL,
  p_balances jsonb DEFAULT '[]'::jsonb,
  p_activate_posting boolean DEFAULT false,
  p_allow_negative_cash_balance boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_tz text := COALESCE(NULLIF(btrim(p_cutoff_timezone), ''), 'America/Sao_Paulo');
  v_ev_ref text := NULLIF(btrim(p_opening_evidence_ref), '');
  v_local_ts timestamp;
  v_liquid_count integer := 0;
  v_rules_count integer := 0;
  v_item jsonb;
  v_acc_id uuid;
  v_bucket text;
  v_amt bigint;
  v_acc public.finance_bank_accounts%ROWTYPE;
BEGIN
  IF p_cutoff_at IS NULL THEN
    RAISE EXCEPTION 'cutoff_at_required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    RAISE EXCEPTION 'invalid_store_timezone' USING ERRCODE = '22023';
  END IF;

  v_local_ts := p_cutoff_at AT TIME ZONE v_tz;
  IF v_local_ts <> date_trunc('day', v_local_ts) THEN
    RAISE EXCEPTION 'cutoff_must_be_midnight_in_store_timezone' USING ERRCODE = '22023';
  END IF;

  IF p_balances IS NULL OR jsonb_typeof(p_balances) <> 'array' THEN
    RAISE EXCEPTION 'invalid_opening_balances_payload' USING ERRCODE = '22023';
  END IF;

  IF p_activate_posting AND jsonb_array_length(p_balances) = 0 THEN
    RAISE EXCEPTION 'opening_prerequisites_not_met:opening_balances_required' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::integer INTO v_liquid_count
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND active = true
    AND canonical_type IN ('cash_register', 'bank_account', 'digital_wallet');

  SELECT count(*)::integer INTO v_rules_count
  FROM public.finance_receipt_routing_rules
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND active = true;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_balances)
  LOOP
    v_acc_id := NULLIF(v_item->>'accountId', '')::uuid;
    v_bucket := lower(btrim(COALESCE(v_item->>'balanceBucket', '')));
    v_amt := (v_item->>'openingBalanceCents')::bigint;

    SELECT * INTO v_acc
    FROM public.finance_bank_accounts
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND id = v_acc_id
      AND active = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'finance_account_not_found_for_store' USING ERRCODE = 'P0002';
    END IF;

    IF v_acc.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
       AND v_bucket <> 'projected' THEN
      RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
    END IF;
    IF v_acc.canonical_type IN ('in_transit', 'courier_cash')
       AND v_bucket <> 'in_transit' THEN
      RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
    END IF;
    IF v_acc.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
       AND v_bucket NOT IN ('available', 'blocked') THEN
      RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.finance_opening_balances (
      tenant_id, store_id, account_id, balance_bucket, opening_balance_cents,
      cutoff_at, evidence_ref, notes, confirmed_by_user_id, confirmed_at, created_at, updated_at
    ) VALUES (
      p_tenant_id, p_store_id, v_acc_id, v_bucket, v_amt,
      p_cutoff_at, COALESCE(NULLIF(btrim(v_item->>'evidenceRef'), ''), v_ev_ref),
      NULLIF(btrim(v_item->>'notes'), ''), p_actor_user_id, v_now, v_now, v_now
    )
    ON CONFLICT (tenant_id, store_id, account_id, balance_bucket) DO UPDATE
      SET opening_balance_cents = EXCLUDED.opening_balance_cents,
          cutoff_at = EXCLUDED.cutoff_at,
          evidence_ref = EXCLUDED.evidence_ref,
          notes = EXCLUDED.notes,
          confirmed_by_user_id = EXCLUDED.confirmed_by_user_id,
          confirmed_at = EXCLUDED.confirmed_at,
          updated_at = v_now;
  END LOOP;

  INSERT INTO public.finance_ledger_rollout_policies (
    tenant_id, store_id, ledger_posting_enabled, allow_negative_cash_balance,
    cutoff_at, cutoff_timezone, opening_confirmed_at, opening_confirmed_by_user_id,
    opening_evidence_ref, opening_notes, activated_at, activated_by_user_id, notes, updated_at
  ) VALUES (
    p_tenant_id, p_store_id, p_activate_posting, COALESCE(p_allow_negative_cash_balance, false),
    p_cutoff_at, v_tz, v_now, p_actor_user_id,
    v_ev_ref, NULLIF(btrim(p_opening_notes), ''),
    CASE WHEN p_activate_posting THEN v_now ELSE NULL END,
    CASE WHEN p_activate_posting THEN p_actor_user_id ELSE NULL END,
    NULLIF(btrim(p_opening_notes), ''), v_now
  )
  ON CONFLICT (tenant_id, store_id) DO UPDATE
    SET ledger_posting_enabled = EXCLUDED.ledger_posting_enabled,
        allow_negative_cash_balance = EXCLUDED.allow_negative_cash_balance,
        cutoff_at = EXCLUDED.cutoff_at,
        cutoff_timezone = EXCLUDED.cutoff_timezone,
        opening_confirmed_at = EXCLUDED.opening_confirmed_at,
        opening_confirmed_by_user_id = EXCLUDED.opening_confirmed_by_user_id,
        opening_evidence_ref = COALESCE(EXCLUDED.opening_evidence_ref, public.finance_ledger_rollout_policies.opening_evidence_ref),
        opening_notes = COALESCE(EXCLUDED.opening_notes, public.finance_ledger_rollout_policies.opening_notes),
        activated_at = CASE WHEN EXCLUDED.ledger_posting_enabled THEN v_now ELSE NULL END,
        activated_by_user_id = CASE WHEN EXCLUDED.ledger_posting_enabled THEN p_actor_user_id ELSE NULL END,
        updated_at = v_now;

  RETURN jsonb_build_object(
    'confirmed', true,
    'cutoffAt', p_cutoff_at,
    'cutoffTimezone', v_tz,
    'openingConfirmedAt', v_now,
    'ledgerPostingEnabled', p_activate_posting,
    'liquidAccountsCount', v_liquid_count,
    'routingRulesCount', v_rules_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. compute_finance_account_balances usando finance_opening_balances por bucket
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_finance_account_balances(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS TABLE (
  account_id uuid,
  available_cents bigint,
  projected_cents bigint,
  in_transit_cents bigint,
  blocked_cents bigint,
  total_managed_cents bigint,
  last_movement_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ledger_agg AS (
    SELECT
      e.account_id,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'available'), 0)::bigint AS ledger_available,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'projected'), 0)::bigint AS ledger_projected,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'in_transit'), 0)::bigint AS ledger_in_transit,
      COALESCE(sum(e.signed_delta_cents) FILTER (WHERE e.balance_bucket = 'blocked'), 0)::bigint AS ledger_blocked,
      max(e.created_at) AS last_mov
    FROM public.finance_ledger_entries e
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.account_id IS NOT NULL
    GROUP BY e.account_id
  ),
  opening_agg AS (
    SELECT
      ob.account_id,
      max(ob.opening_balance_cents) FILTER (WHERE ob.balance_bucket = 'available') AS ob_available,
      max(ob.opening_balance_cents) FILTER (WHERE ob.balance_bucket = 'projected') AS ob_projected,
      max(ob.opening_balance_cents) FILTER (WHERE ob.balance_bucket = 'in_transit') AS ob_in_transit,
      max(ob.opening_balance_cents) FILTER (WHERE ob.balance_bucket = 'blocked') AS ob_blocked
    FROM public.finance_opening_balances ob
    WHERE ob.tenant_id = p_tenant_id
      AND ob.store_id = p_store_id
    GROUP BY ob.account_id
  )
  SELECT
    a.id AS account_id,
    (CASE
      WHEN a.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
        THEN COALESCE(o.ob_available, a.opening_balance_cents, 0) + COALESCE(l.ledger_available, 0)
      ELSE COALESCE(l.ledger_available, 0)
    END)::bigint AS available_cents,
    (CASE
      WHEN a.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
        THEN COALESCE(o.ob_projected, a.opening_balance_cents, 0) + COALESCE(l.ledger_projected, 0)
      ELSE COALESCE(l.ledger_projected, 0)
    END)::bigint AS projected_cents,
    (CASE
      WHEN a.canonical_type IN ('in_transit', 'courier_cash')
        THEN COALESCE(o.ob_in_transit, a.opening_balance_cents, 0) + COALESCE(l.ledger_in_transit, 0)
      ELSE COALESCE(l.ledger_in_transit, 0)
    END)::bigint AS in_transit_cents,
    (COALESCE(o.ob_blocked, 0) + COALESCE(l.ledger_blocked, 0))::bigint AS blocked_cents,
    (
      (CASE
        WHEN a.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
          THEN COALESCE(o.ob_available, a.opening_balance_cents, 0)
        WHEN a.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
          THEN COALESCE(o.ob_projected, a.opening_balance_cents, 0)
        WHEN a.canonical_type IN ('in_transit', 'courier_cash')
          THEN COALESCE(o.ob_in_transit, a.opening_balance_cents, 0)
        ELSE 0
      END)
      + COALESCE(o.ob_blocked, 0)
      + COALESCE(l.ledger_available, 0)
      + COALESCE(l.ledger_projected, 0)
      + COALESCE(l.ledger_in_transit, 0)
      + COALESCE(l.ledger_blocked, 0)
    )::bigint AS total_managed_cents,
    l.last_mov AS last_movement_at
  FROM public.finance_bank_accounts a
  LEFT JOIN ledger_agg l ON l.account_id = a.id
  LEFT JOIN opening_agg o ON o.account_id = a.id
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id;
$$;

-- ----------------------------------------------------------------------------
-- 4. post_finance_ledger_transaction com bloqueio de corte D0 e saldo inicial projetado
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_finance_ledger_transaction(
  p_tenant_id uuid,
  p_store_id uuid,
  p_entry_kind text,
  p_origin_domain text,
  p_origin_entity_id text,
  p_from_account_id uuid,
  p_to_account_id uuid,
  p_amount_cents bigint,
  p_competence_date date,
  p_effective_date date,
  p_reason text,
  p_reference text,
  p_idempotency_key uuid,
  p_request_hash text,
  p_actor_user_id uuid,
  p_entries jsonb,
  p_reversal_of_id uuid DEFAULT NULL,
  p_semantic_key text DEFAULT NULL,
  p_allow_negative_balance boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_existing public.finance_ledger_transactions%ROWTYPE;
  v_policy public.finance_ledger_rollout_policies%ROWTYPE;
  v_cutoff_date date := NULL;
  v_tx_id uuid;
  v_now timestamptz;
  v_account_ids uuid[];
  v_locked_count integer;
  v_inactive_count integer;
  v_item jsonb;
  v_acc_id uuid;
  v_acc_rec record;
  v_nom_code text;
  v_side text;
  v_amt bigint;
  v_bucket text;
  v_rev_impact boolean;
  v_exp_impact boolean;
  v_sem_key text := NULLIF(btrim(p_semantic_key), '');
  v_projected_after bigint;
  v_ob_cents bigint := 0;
BEGIN
  IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN
    RAISE EXCEPTION 'ledger_invalid_amount' USING ERRCODE = '22023';
  END IF;
  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) < 2 THEN
    RAISE EXCEPTION 'ledger_entries_required' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'ledger_idempotency_key_required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );
  IF v_sem_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('sem:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_sem_key, 0)
    );
  END IF;

  SELECT * INTO v_existing
  FROM public.finance_ledger_transactions
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND (
      idempotency_key = p_idempotency_key
      OR (v_sem_key IS NOT NULL AND semantic_key = v_sem_key)
    )
  ORDER BY (idempotency_key = p_idempotency_key) DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'replayed', true,
      'transactionId', v_existing.id,
      'status', v_existing.status,
      'amountCents', v_existing.amount_cents,
      'postedAt', v_existing.posted_at
    );
  END IF;

  PERFORM public.assert_finance_ledger_store_posting_enabled(p_tenant_id, p_store_id);

  SELECT * INTO v_policy
  FROM public.finance_ledger_rollout_policies
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
  FOR SHARE;

  IF v_policy.cutoff_at IS NOT NULL THEN
    v_cutoff_date := (v_policy.cutoff_at AT TIME ZONE COALESCE(NULLIF(v_policy.cutoff_timezone, ''), 'America/Sao_Paulo'))::date;
    IF p_entry_kind IN ('sale_revenue', 'receivable_recognition', 'payable_expense', 'courier_settlement', 'driver_payout')
       AND p_competence_date < v_cutoff_date THEN
      RAISE EXCEPTION 'origin_before_cutoff_included_in_opening_balance' USING ERRCODE = 'P0001';
    END IF;
    IF p_entry_kind IN ('settlement_liquidation', 'refund_reversal')
       AND p_effective_date < v_cutoff_date THEN
      RAISE EXCEPTION 'effective_date_before_cutoff' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT array_agg(DISTINCT aid ORDER BY aid)
  INTO v_account_ids
  FROM (
    SELECT p_from_account_id AS aid WHERE p_from_account_id IS NOT NULL
    UNION ALL
    SELECT p_to_account_id AS aid WHERE p_to_account_id IS NOT NULL
    UNION ALL
    SELECT NULLIF(e->>'accountId', '')::uuid AS aid
    FROM jsonb_array_elements(p_entries) e
    WHERE NULLIF(e->>'accountId', '') IS NOT NULL
  ) q;

  IF v_account_ids IS NOT NULL AND array_length(v_account_ids, 1) > 0 THEN
    SELECT count(*)::integer,
           count(*) FILTER (WHERE active IS DISTINCT FROM true)::integer
    INTO v_locked_count, v_inactive_count
    FROM (
      SELECT id, active
      FROM public.finance_bank_accounts
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND id = ANY(v_account_ids)
      ORDER BY id ASC
      FOR UPDATE
    ) locked_accounts;

    IF v_locked_count <> array_length(v_account_ids, 1) THEN
      RAISE EXCEPTION 'finance_account_not_found_for_store' USING ERRCODE = 'P0002';
    END IF;
    IF p_entry_kind <> 'refund_reversal' AND p_reversal_of_id IS NULL AND v_inactive_count > 0 THEN
      RAISE EXCEPTION 'finance_account_archived' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_now := clock_timestamp();

  INSERT INTO public.finance_ledger_transactions (
    tenant_id, store_id, entry_kind, status, origin_domain, origin_entity_id,
    from_account_id, to_account_id, amount_cents, currency,
    competence_date, effective_date, reason, reference,
    idempotency_key, semantic_key, request_hash, locked_for_entries,
    reversal_of_transaction_id, actor_user_id, posted_at, created_at
  ) VALUES (
    p_tenant_id, p_store_id, p_entry_kind, 'posted', p_origin_domain, p_origin_entity_id,
    p_from_account_id, p_to_account_id, p_amount_cents, 'BRL',
    p_competence_date, p_effective_date, p_reason, p_reference,
    p_idempotency_key, v_sem_key, p_request_hash, false,
    p_reversal_of_id, p_actor_user_id, v_now, v_now
  )
  RETURNING id INTO v_tx_id;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_acc_id := NULLIF(v_item->>'accountId', '')::uuid;
    v_nom_code := NULLIF(v_item->>'nominalCode', '');
    v_side := lower(btrim(v_item->>'entrySide'));
    v_amt := (v_item->>'amountCents')::bigint;
    v_bucket := COALESCE(NULLIF(v_item->>'balanceBucket', ''), 'available');
    v_rev_impact := COALESCE((v_item->>'isRevenueImpact')::boolean, false);
    v_exp_impact := COALESCE((v_item->>'isExpenseImpact')::boolean, false);

    IF v_acc_id IS NOT NULL THEN
      SELECT canonical_type, opening_balance_cents INTO v_acc_rec
      FROM public.finance_bank_accounts
      WHERE id = v_acc_id AND tenant_id = p_tenant_id AND store_id = p_store_id;

      IF v_acc_rec.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
         AND v_bucket <> 'projected' THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;
      IF v_acc_rec.canonical_type IN ('in_transit', 'courier_cash')
         AND v_bucket <> 'in_transit' THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;
      IF v_acc_rec.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
         AND v_bucket NOT IN ('available', 'blocked') THEN
        RAISE EXCEPTION 'incompatible_account_bucket' USING ERRCODE = '22023';
      END IF;

      SELECT COALESCE(
        (SELECT ob.opening_balance_cents
         FROM public.finance_opening_balances ob
         WHERE ob.tenant_id = p_tenant_id
           AND ob.store_id = p_store_id
           AND ob.account_id = v_acc_id
           AND ob.balance_bucket = v_bucket),
        CASE
          WHEN (v_bucket = 'available' AND v_acc_rec.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet'))
            OR (v_bucket = 'projected' AND v_acc_rec.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable'))
            OR (v_bucket = 'in_transit' AND v_acc_rec.canonical_type IN ('in_transit', 'courier_cash'))
            THEN COALESCE(v_acc_rec.opening_balance_cents, 0)
          ELSE 0
        END
      ) INTO v_ob_cents;

      IF NOT p_allow_negative_balance
         AND p_reversal_of_id IS NULL
         AND v_side = 'credit'
         AND v_acc_rec.canonical_type IN ('cash_register', 'bank_account', 'digital_wallet')
         AND v_bucket = 'available' THEN
        SELECT v_ob_cents + COALESCE(SUM(e.signed_delta_cents), 0) - v_amt
        INTO v_projected_after
        FROM public.finance_ledger_entries e
        WHERE e.tenant_id = p_tenant_id
          AND e.store_id = p_store_id
          AND e.account_id = v_acc_id
          AND e.balance_bucket = 'available';

        IF v_projected_after < 0 THEN
          RAISE EXCEPTION 'negative_balance_not_allowed' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF p_entry_kind = 'settlement_liquidation'
         AND p_reversal_of_id IS NULL
         AND v_side = 'credit'
         AND v_acc_rec.canonical_type IN ('marketplace_receivable', 'gateway_receivable', 'acquirer_receivable')
         AND v_bucket = 'projected' THEN
        SELECT v_ob_cents + COALESCE(SUM(e.signed_delta_cents), 0) - v_amt
        INTO v_projected_after
        FROM public.finance_ledger_entries e
        WHERE e.tenant_id = p_tenant_id
          AND e.store_id = p_store_id
          AND e.account_id = v_acc_id
          AND e.balance_bucket = 'projected';

        IF v_projected_after < 0 THEN
          RAISE EXCEPTION 'insufficient_recognized_receivable_balance' USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END IF;

    INSERT INTO public.finance_ledger_entries (
      tenant_id, store_id, transaction_id, account_id, nominal_code,
      entry_side, amount_cents, signed_delta_cents, balance_bucket,
      is_revenue_impact, is_expense_impact, created_at
    ) VALUES (
      p_tenant_id, p_store_id, v_tx_id, v_acc_id, v_nom_code,
      v_side, v_amt,
      CASE WHEN v_side = 'debit' THEN v_amt ELSE -v_amt END,
      v_bucket, v_rev_impact, v_exp_impact, v_now
    );
  END LOOP;

  PERFORM set_config('pedehub.allow_ledger_lock_seal', '1', true);
  UPDATE public.finance_ledger_transactions
  SET locked_for_entries = true
  WHERE id = v_tx_id;

  RETURN jsonb_build_object(
    'replayed', false,
    'transactionId', v_tx_id,
    'status', 'posted',
    'amountCents', p_amount_cents,
    'postedAt', v_now
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. preview_finance_backfill completo: corte D0, parcelas, cobertura e simulação
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.preview_finance_backfill(
  p_tenant_id uuid,
  p_store_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy public.finance_ledger_rollout_policies%ROWTYPE;
  v_cutoff_date date := NULL;
  v_orders_total integer := 0;
  v_orders_before_cutoff integer := 0;
  v_orders_after_cutoff integer := 0;
  v_orders_known integer := 0;
  v_orders_estimated integer := 0;
  v_orders_unavailable integer := 0;
  v_orders_posted integer := 0;
  v_orders_partial_posted integer := 0;
  v_orders_reversed integer := 0;
  v_orders_net_cents bigint := 0;
  v_orders_before_cents bigint := 0;
  v_orders_after_cents bigint := 0;
  v_payables_eligible integer := 0;
  v_payables_posted integer := 0;
  v_payables_reversed integer := 0;
  v_payables_cents bigint := 0;
  v_settlements_eligible integer := 0;
  v_settlements_posted integer := 0;
  v_settlements_reversed integer := 0;
  v_settlements_cents bigint := 0;
  v_courier_eligible integer := 0;
  v_courier_posted integer := 0;
  v_courier_cents bigint := 0;
  v_driver_eligible integer := 0;
  v_driver_posted integer := 0;
  v_driver_cents bigint := 0;
  v_accounts_count integer := 0;
  v_liquid_accounts_count integer := 0;
  v_routing_rules_count integer := 0;
  v_open_issues_count integer := 0;
  v_ambiguous_rules_count integer := 0;
  v_incompatible_rules_count integer := 0;
  v_missing_routes_orders_count integer := 0;
  v_by_account jsonb := '[]'::jsonb;
  v_already_posted integer := 0;
  v_total_eligible integer := 0;
BEGIN
  SELECT * INTO v_policy
  FROM public.finance_ledger_rollout_policies
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  IF FOUND AND v_policy.cutoff_at IS NOT NULL THEN
    v_cutoff_date := (v_policy.cutoff_at AT TIME ZONE COALESCE(NULLIF(v_policy.cutoff_timezone, ''), 'America/Sao_Paulo'))::date;
  END IF;

  -- 1. Pedidos pagos e não cancelados, com cobertura real (known / estimated / unavailable),
  --    separação antes/depois do corte D0 e verificação de parcelas divididas
  WITH order_alloc_stats AS (
    SELECT
      opa.order_id,
      count(*)::integer AS alloc_count,
      count(*) FILTER (WHERE opa.ledger_transaction_id IS NOT NULL)::integer AS alloc_posted_count
    FROM public.order_payment_allocations opa
    WHERE opa.tenant_id = p_tenant_id
      AND opa.store_id = p_store_id
    GROUP BY opa.order_id
  ),
  order_tx_stats AS (
    SELECT
      split_part(lt.origin_entity_id, ':', 1) AS order_id_text,
      bool_or(lt.status = 'posted') AS has_posted_tx,
      bool_or(lt.status = 'reversed') AS has_reversed_tx
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.origin_domain IN ('order_sale', 'order_payment_allocation')
    GROUP BY split_part(lt.origin_entity_id, ':', 1)
  ),
  base_orders AS (
    SELECT
      o.id,
      COALESCE(p.competence_date, (o.created_at AT TIME ZONE COALESCE(NULLIF(v_policy.cutoff_timezone, ''), 'America/Sao_Paulo'))::date) AS comp_date,
      COALESCE(p.financial_state, 'unavailable') AS fin_state,
      COALESCE(p.sales_channel, COALESCE(o.external_provider, o.source, 'storefront')) AS sales_channel,
      o.payment_method,
      CASE
        WHEN p.financial_state = 'known' THEN p.calculated_receivable_cents
        WHEN p.financial_state IN ('estimated', 'partial') THEN p.estimated_receivable_cents
        ELSE NULL
      END AS canonical_net_cents,
      COALESCE(oas.alloc_count, 0) AS alloc_count,
      COALESCE(oas.alloc_posted_count, 0) AS alloc_posted_count,
      COALESCE(ots.has_posted_tx, false) AS has_posted_tx,
      COALESCE(ots.has_reversed_tx, false) AS has_reversed_tx
    FROM public.orders o
    LEFT JOIN public.order_financial_projections p
      ON p.tenant_id = o.tenant_id
     AND p.store_id = o.store_id
     AND p.order_id = o.id
    LEFT JOIN order_alloc_stats oas ON oas.order_id = o.id
    LEFT JOIN order_tx_stats ots ON ots.order_id_text = o.id::text
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.payment_status = 'paid'
      AND o.operational_status <> 'canceled'
  ),
  classified_orders AS (
    SELECT
      *,
      (v_cutoff_date IS NOT NULL AND comp_date < v_cutoff_date) AS is_before_cutoff,
      CASE
        WHEN alloc_count > 0 THEN (alloc_posted_count = alloc_count)
        ELSE has_posted_tx
      END AS is_fully_posted,
      (alloc_count > 0 AND alloc_posted_count > 0 AND alloc_posted_count < alloc_count) AS is_partially_posted
    FROM base_orders
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE is_before_cutoff)::integer,
    count(*) FILTER (WHERE NOT is_before_cutoff)::integer,
    count(*) FILTER (WHERE fin_state = 'known')::integer,
    count(*) FILTER (WHERE fin_state IN ('estimated', 'partial'))::integer,
    count(*) FILTER (WHERE fin_state NOT IN ('known', 'estimated', 'partial'))::integer,
    count(*) FILTER (WHERE NOT is_before_cutoff AND is_fully_posted)::integer,
    count(*) FILTER (WHERE NOT is_before_cutoff AND is_partially_posted)::integer,
    count(*) FILTER (WHERE has_reversed_tx)::integer,
    COALESCE(SUM(canonical_net_cents) FILTER (WHERE fin_state = 'known'), 0)::bigint,
    COALESCE(SUM(canonical_net_cents) FILTER (WHERE is_before_cutoff AND fin_state = 'known'), 0)::bigint,
    COALESCE(SUM(canonical_net_cents) FILTER (WHERE NOT is_before_cutoff AND fin_state = 'known'), 0)::bigint
  INTO
    v_orders_total, v_orders_before_cutoff, v_orders_after_cutoff,
    v_orders_known, v_orders_estimated, v_orders_unavailable,
    v_orders_posted, v_orders_partial_posted, v_orders_reversed,
    v_orders_net_cents, v_orders_before_cents, v_orders_after_cents
  FROM classified_orders;

  -- 2. Pagamentos de contas a pagar
  WITH posted_payables AS (
    SELECT lt.origin_entity_id,
      bool_or(lt.status = 'posted') AS is_posted,
      bool_or(lt.status = 'reversed') AS is_reversed
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.origin_domain = 'payable_settlement'
    GROUP BY lt.origin_entity_id
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE COALESCE(pp.is_posted, false))::integer,
    count(*) FILTER (WHERE COALESCE(pp.is_reversed, false))::integer,
    COALESCE(SUM(fps.amount_cents), 0)::bigint
  INTO v_payables_eligible, v_payables_posted, v_payables_reversed, v_payables_cents
  FROM public.finance_payable_settlements fps
  LEFT JOIN posted_payables pp ON pp.origin_entity_id = fps.id::text
  WHERE fps.tenant_id = p_tenant_id
    AND fps.store_id = p_store_id
    AND (v_cutoff_date IS NULL OR fps.settled_at::date >= v_cutoff_date);

  -- 3. Confirmações bancárias de repasses (liquidações pós-corte incluem recebíveis pré-corte!)
  WITH posted_settlements AS (
    SELECT lt.origin_entity_id,
      bool_or(lt.status = 'posted') AS is_posted,
      bool_or(lt.status = 'reversed') AS is_reversed
    FROM public.finance_ledger_transactions lt
    WHERE lt.tenant_id = p_tenant_id
      AND lt.store_id = p_store_id
      AND lt.origin_domain = 'marketplace_settlement_confirmation'
    GROUP BY lt.origin_entity_id
  )
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE COALESCE(ps.is_posted, false))::integer,
    count(*) FILTER (WHERE COALESCE(ps.is_reversed, false))::integer,
    COALESCE(SUM(sc.confirmed_amount_cents), 0)::bigint
  INTO v_settlements_eligible, v_settlements_posted, v_settlements_reversed, v_settlements_cents
  FROM public.marketplace_financial_settlement_confirmations sc
  LEFT JOIN posted_settlements ps ON ps.origin_entity_id IN (sc.settlement_id::text, sc.id::text)
  WHERE sc.tenant_id = p_tenant_id
    AND sc.store_id = p_store_id
    AND (v_cutoff_date IS NULL OR sc.confirmed_date >= v_cutoff_date);

  -- 4. Lotes de entregadores e pagamentos a entregadores pós-corte
  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE csb.ledger_transaction_id IS NOT NULL)::integer,
    COALESCE(SUM(csb.received_total_cents), 0)::bigint
  INTO v_courier_eligible, v_courier_posted, v_courier_cents
  FROM public.courier_settlement_batches csb
  WHERE csb.tenant_id = p_tenant_id
    AND csb.store_id = p_store_id
    AND (v_cutoff_date IS NULL OR csb.settled_date >= v_cutoff_date);

  SELECT
    count(*)::integer,
    count(*) FILTER (WHERE ddp.ledger_transaction_id IS NOT NULL)::integer,
    COALESCE(SUM(ddp.amount_cents), 0)::bigint
  INTO v_driver_eligible, v_driver_posted, v_driver_cents
  FROM public.driver_delivery_payouts ddp
  WHERE ddp.tenant_id = p_tenant_id
    AND ddp.store_id = p_store_id
    AND (v_cutoff_date IS NULL OR ddp.effective_date >= v_cutoff_date);

  -- 5. Contas, regras de roteamento, ambiguidades e incompatibilidades
  SELECT
    count(*) FILTER (WHERE active = true)::integer,
    count(*) FILTER (WHERE active = true AND canonical_type IN ('cash_register', 'bank_account', 'digital_wallet'))::integer
  INTO v_accounts_count, v_liquid_accounts_count
  FROM public.finance_bank_accounts
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  SELECT count(*)::integer INTO v_routing_rules_count
  FROM public.finance_receipt_routing_rules
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND active = true;

  SELECT count(*)::integer INTO v_ambiguous_rules_count
  FROM (
    SELECT sales_channel, payment_method, COALESCE(provider_code, '*'), priority
    FROM public.finance_receipt_routing_rules
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND active = true
    GROUP BY 1, 2, 3, 4
    HAVING count(*) > 1
  ) amb;

  SELECT count(*)::integer INTO v_incompatible_rules_count
  FROM public.finance_receipt_routing_rules r
  JOIN public.finance_bank_accounts a
    ON a.id = r.destination_account_id
  WHERE r.tenant_id = p_tenant_id
    AND r.store_id = p_store_id
    AND r.active = true
    AND (
      a.active IS DISTINCT FROM true
      OR (r.sales_channel IN ('99food', 'ifood') AND r.receipt_modality = 'settlement' AND a.canonical_type NOT IN ('marketplace_receivable', 'bank_account', 'digital_wallet'))
    );

  SELECT count(*)::integer INTO v_open_issues_count
  FROM public.finance_routing_issues
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND status = 'open';

  -- 6. Simulação de destinos por conta para pedidos pós-corte ainda não postados
  WITH eligible_pending_orders AS (
    SELECT
      o.id,
      COALESCE(p.sales_channel, COALESCE(o.external_provider, o.source, 'storefront')) AS sales_channel,
      o.payment_method,
      p.calculated_receivable_cents AS amount_cents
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
      AND p.calculated_receivable_cents IS NOT NULL
      AND (v_cutoff_date IS NULL OR p.competence_date >= v_cutoff_date)
      AND NOT EXISTS (
        SELECT 1 FROM public.finance_ledger_transactions lt
        WHERE lt.tenant_id = o.tenant_id
          AND lt.store_id = o.store_id
          AND lt.status = 'posted'
          AND lt.origin_domain IN ('order_sale', 'order_payment_allocation')
          AND split_part(lt.origin_entity_id, ':', 1) = o.id::text
      )
  ),
  matched_destinations AS (
    SELECT
      epo.id AS order_id,
      epo.amount_cents,
      (
        SELECT r.destination_account_id
        FROM public.finance_receipt_routing_rules r
        WHERE r.tenant_id = p_tenant_id
          AND r.store_id = p_store_id
          AND r.active = true
          AND (r.sales_channel = epo.sales_channel OR r.sales_channel = 'all')
          AND (r.payment_method = epo.payment_method OR r.payment_method = 'all')
        ORDER BY r.priority ASC, r.created_at ASC
        LIMIT 1
      ) AS dest_account_id
    FROM eligible_pending_orders epo
  ),
  sim_by_account AS (
    SELECT dest_account_id AS account_id, COALESCE(SUM(amount_cents), 0)::bigint AS sim_delta
    FROM matched_destinations
    WHERE dest_account_id IS NOT NULL
    GROUP BY dest_account_id
  ),
  missing_orders AS (
    SELECT count(*)::integer AS cnt
    FROM matched_destinations
    WHERE dest_account_id IS NULL
  )
  SELECT cnt INTO v_missing_routes_orders_count FROM missing_orders;

  WITH eligible_pending_orders AS (
    SELECT
      o.id,
      COALESCE(p.sales_channel, COALESCE(o.external_provider, o.source, 'storefront')) AS sales_channel,
      o.payment_method,
      p.calculated_receivable_cents AS amount_cents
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
      AND p.calculated_receivable_cents IS NOT NULL
      AND (v_cutoff_date IS NULL OR p.competence_date >= v_cutoff_date)
      AND NOT EXISTS (
        SELECT 1 FROM public.finance_ledger_transactions lt
        WHERE lt.tenant_id = o.tenant_id
          AND lt.store_id = o.store_id
          AND lt.status = 'posted'
          AND lt.origin_domain IN ('order_sale', 'order_payment_allocation')
          AND split_part(lt.origin_entity_id, ':', 1) = o.id::text
      )
  ),
  matched_destinations AS (
    SELECT
      epo.amount_cents,
      (
        SELECT r.destination_account_id
        FROM public.finance_receipt_routing_rules r
        WHERE r.tenant_id = p_tenant_id
          AND r.store_id = p_store_id
          AND r.active = true
          AND (r.sales_channel = epo.sales_channel OR r.sales_channel = 'all')
          AND (r.payment_method = epo.payment_method OR r.payment_method = 'all')
        ORDER BY r.priority ASC, r.created_at ASC
        LIMIT 1
      ) AS dest_account_id
    FROM eligible_pending_orders epo
  ),
  sim_by_account AS (
    SELECT dest_account_id AS account_id, COALESCE(SUM(amount_cents), 0)::bigint AS sim_delta
    FROM matched_destinations
    WHERE dest_account_id IS NOT NULL
    GROUP BY dest_account_id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'accountId', a.id,
    'name', a.name,
    'canonicalType', a.canonical_type,
    'providerCode', a.provider_code,
    'active', a.active,
    'openingBalanceCents', COALESCE(
      (SELECT SUM(ob.opening_balance_cents) FROM public.finance_opening_balances ob
       WHERE ob.tenant_id = p_tenant_id AND ob.store_id = p_store_id AND ob.account_id = a.id),
      a.opening_balance_cents,
      0
    ),
    'availableCents', COALESCE(b.available_cents, 0),
    'projectedCents', COALESCE(b.projected_cents, 0),
    'inTransitCents', COALESCE(b.in_transit_cents, 0),
    'blockedCents', COALESCE(b.blocked_cents, 0),
    'simulatedDeltaCents', COALESCE(s.sim_delta, 0),
    'projectedAfterBackfillCents', (COALESCE(b.total_managed_cents, 0) + COALESCE(s.sim_delta, 0))
  ) ORDER BY a.created_at ASC), '[]'::jsonb)
  INTO v_by_account
  FROM public.finance_bank_accounts a
  LEFT JOIN public.compute_finance_account_balances(p_tenant_id, p_store_id) b
    ON b.account_id = a.id
  LEFT JOIN sim_by_account s
    ON s.account_id = a.id
  WHERE a.tenant_id = p_tenant_id
    AND a.store_id = p_store_id;

  v_total_eligible := v_orders_after_cutoff + v_payables_eligible + v_settlements_eligible + v_courier_eligible + v_driver_eligible;
  v_already_posted := v_orders_posted + v_payables_posted + v_settlements_posted + v_courier_posted + v_driver_posted;

  RETURN jsonb_build_object(
    'cutoff', jsonb_build_object(
      'cutoffAt', v_policy.cutoff_at,
      'cutoffTimezone', COALESCE(v_policy.cutoff_timezone, 'America/Sao_Paulo'),
      'cutoffDate', v_cutoff_date,
      'openingConfirmedAt', v_policy.opening_confirmed_at,
      'openingEvidenceRef', v_policy.opening_evidence_ref
    ),
    'coverage', jsonb_build_object(
      'knownOrdersCount', v_orders_known,
      'estimatedOrdersCount', v_orders_estimated,
      'unavailableOrdersCount', v_orders_unavailable
    ),
    'routingDiagnostics', jsonb_build_object(
      'liquidAccountsCount', v_liquid_accounts_count,
      'routingRulesCount', v_routing_rules_count,
      'ambiguousRulesCount', v_ambiguous_rules_count,
      'incompatibleRulesCount', v_incompatible_rules_count,
      'missingDestinationOrdersCount', v_missing_routes_orders_count,
      'openIssuesCount', v_open_issues_count
    ),
    'counts', jsonb_build_object(
      'eligiblePaidOrders', v_orders_after_cutoff,
      'ordersBeforeCutoff', v_orders_before_cutoff,
      'ordersTotalPaid', v_orders_total,
      'partiallyPostedOrders', v_orders_partial_posted,
      'reversedOrders', v_orders_reversed,
      'eligiblePayables', v_payables_eligible,
      'eligibleConfirmedSettlements', v_settlements_eligible,
      'eligibleCourierBatches', v_courier_eligible,
      'eligibleDriverPayouts', v_driver_eligible,
      'alreadyPostedOrigins', v_already_posted,
      'pendingBackfillOrigins', GREATEST(0, v_total_eligible - v_already_posted),
      'missingRoutingDestinations', v_open_issues_count + v_missing_routes_orders_count,
      'accountsCount', v_accounts_count,
      'routingRulesCount', v_routing_rules_count
    ),
    'totalsCents', jsonb_build_object(
      'ordersNetRecognizedCents', v_orders_after_cents,
      'ordersBeforeCutoffNetCents', v_orders_before_cents,
      'ordersTotalKnownNetCents', v_orders_net_cents,
      'payablesOutflowCents', v_payables_cents,
      'confirmedSettlementsCents', v_settlements_cents,
      'courierBatchesCents', v_courier_cents,
      'driverPayoutsCents', v_driver_cents
    ),
    'byMovementType', jsonb_build_array(
      jsonb_build_object(
        'movementType', 'order_sale',
        'originDomain', 'order_sale',
        'eligibleCount', v_orders_after_cutoff,
        'postedCount', v_orders_posted,
        'reversedCount', v_orders_reversed,
        'partialCount', v_orders_partial_posted,
        'pendingCount', GREATEST(0, v_orders_after_cutoff - v_orders_posted),
        'totalCents', v_orders_after_cents
      ),
      jsonb_build_object(
        'movementType', 'payable_settlement',
        'originDomain', 'payable_settlement',
        'eligibleCount', v_payables_eligible,
        'postedCount', v_payables_posted,
        'reversedCount', v_payables_reversed,
        'partialCount', 0,
        'pendingCount', GREATEST(0, v_payables_eligible - v_payables_posted),
        'totalCents', v_payables_cents
      ),
      jsonb_build_object(
        'movementType', 'settlement_liquidation',
        'originDomain', 'marketplace_settlement_confirmation',
        'eligibleCount', v_settlements_eligible,
        'postedCount', v_settlements_posted,
        'reversedCount', v_settlements_reversed,
        'partialCount', 0,
        'pendingCount', GREATEST(0, v_settlements_eligible - v_settlements_posted),
        'totalCents', v_settlements_cents
      ),
      jsonb_build_object(
        'movementType', 'courier_settlement',
        'originDomain', 'courier_settlement_batch',
        'eligibleCount', v_courier_eligible,
        'postedCount', v_courier_posted,
        'reversedCount', 0,
        'partialCount', 0,
        'pendingCount', GREATEST(0, v_courier_eligible - v_courier_posted),
        'totalCents', v_courier_cents
      ),
      jsonb_build_object(
        'movementType', 'driver_payout',
        'originDomain', 'driver_delivery_payout',
        'eligibleCount', v_driver_eligible,
        'postedCount', v_driver_posted,
        'reversedCount', 0,
        'partialCount', 0,
        'pendingCount', GREATEST(0, v_driver_eligible - v_driver_posted),
        'totalCents', v_driver_cents
      )
    ),
    'byAccount', v_by_account
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. get_99food_financial_reconciliation_summary: separação GMV vendas vs itens pós-reversões
-- ----------------------------------------------------------------------------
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
    -- GMV positivo de vendas (order_type = 1): quando gmv_cents = 0 e meal_original_amount_cents <> 0, usa meal_original_amount_cents
    COALESCE(sum(
      CASE
        WHEN COALESCE(b.gmv_cents, 0) <> 0 THEN b.gmv_cents
        WHEN COALESCE(b.meal_original_amount_cents, 0) <> 0 THEN b.meal_original_amount_cents
        ELSE 0
      END
    ) FILTER (WHERE b.order_type = 1), 0)::bigint AS gross_sales_cents,
    -- Receita líquida de itens após reversões e antes das ofertas (order_type 1 + 2,3,4,8,9)
    COALESCE(sum(
      CASE
        WHEN COALESCE(b.gmv_cents, 0) <> 0 THEN b.gmv_cents
        WHEN COALESCE(b.meal_original_amount_cents, 0) <> 0 THEN b.meal_original_amount_cents
        ELSE 0
      END
    ) FILTER (WHERE b.order_type IN (1, 2, 3, 4, 8, 9)), 0)::bigint AS gross_items_post_reversals_cents,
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
    'grossItemsPostReversalsCents', v_bills.gross_items_post_reversals_cents,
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
  public.enforce_finance_rollout_cutoff_immutability(),
  public.confirm_finance_opening_and_rollout(uuid, uuid, uuid, timestamptz, text, text, text, jsonb, boolean, boolean),
  public.compute_finance_account_balances(uuid, uuid),
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean),
  public.preview_finance_backfill(uuid, uuid),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.confirm_finance_opening_and_rollout(uuid, uuid, uuid, timestamptz, text, text, text, jsonb, boolean, boolean),
  public.compute_finance_account_balances(uuid, uuid),
  public.post_finance_ledger_transaction(uuid, uuid, text, text, text, uuid, uuid, bigint, date, date, text, text, uuid, text, uuid, jsonb, uuid, text, boolean),
  public.preview_finance_backfill(uuid, uuid),
  public.get_99food_financial_reconciliation_summary(uuid, uuid, uuid, timestamptz, timestamptz, integer, text, date, date, boolean, text)
TO service_role;

COMMIT;
