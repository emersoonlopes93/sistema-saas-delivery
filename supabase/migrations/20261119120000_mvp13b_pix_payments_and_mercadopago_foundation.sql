-- ============================================================================
-- PEDEHUB — MVP-13B: Fundação Transacional Pix e Integração Mercado Pago
-- Tabelas:
--   - payment_provider_accounts (contas OAuth por tenant/loja, criptografadas em repouso)
--   - payment_charges (tentativas e cobranças Pix online com snapshot imutável de comissão)
--   - payment_provider_events (eventos de webhook/consulta separados do payment_events MVP-05)
--   - platform_commission_rules / platform_commission_rule_versions (regras versionadas + seed 20c)
--   - platform_commission_entries (ledger idempotente de comissões/taxas)
-- RPCs atômicas SECURITY DEFINER:
--   - confirm_online_pix_charge
--   - refund_online_pix_charge
-- ============================================================================

BEGIN;

-- 0. Garantir constraint única composta (tenant_id, id) em payment_records para FK multi-tenant
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payment_records_tenant_id_id_key'
  ) THEN
    ALTER TABLE public.payment_records ADD CONSTRAINT payment_records_tenant_id_id_key UNIQUE (tenant_id, id);
  END IF;
END $$;

-- ============================================================================
-- 1. payment_provider_accounts
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_provider_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NULL,
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  external_account_id text NULL,
  external_public_key text NULL,
  auth_status text NOT NULL DEFAULT 'disconnected' CHECK (
    auth_status IN ('disconnected', 'pending', 'authorized', 'expired', 'revoked', 'error')
  ),
  oauth_access_token_enc text NULL,
  oauth_refresh_token_enc text NULL,
  oauth_webhook_secret_enc text NULL,
  encryption_key_id text NOT NULL DEFAULT 'v1',
  token_expires_at timestamptz NULL,
  refresh_token_expires_at timestamptz NULL,
  oauth_scopes text[] NOT NULL DEFAULT '{}'::text[],
  oauth_state_hash text NULL,
  oauth_code_verifier_enc text NULL,
  oauth_state_expires_at timestamptz NULL,
  verified_capabilities jsonb NOT NULL DEFAULT jsonb_build_object(
    'pix', true,
    'nativeSplit', 'unknown',
    'webhooks', true,
    'refunds', true,
    'chargeLookup', true,
    'settlementLookup', false,
    'marketplaceContract', 'unknown'
  ),
  -- Flags operacionais: TODAS desligadas por padrão (fail-closed)
  provider_enabled boolean NOT NULL DEFAULT false,
  tenant_enabled boolean NOT NULL DEFAULT false,
  pix_enabled boolean NOT NULL DEFAULT false,
  split_enabled boolean NOT NULL DEFAULT false,
  require_native_split boolean NOT NULL DEFAULT false,
  allow_ledger_receivable boolean NOT NULL DEFAULT false,
  marketplace_contract_enabled boolean NOT NULL DEFAULT false,
  last_error_code text NULL,
  last_error_message text NULL,
  authorized_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_provider_accounts_tenant_scope
  ON public.payment_provider_accounts (tenant_id, provider_code, environment)
  WHERE store_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_provider_accounts_store_scope
  ON public.payment_provider_accounts (tenant_id, store_id, provider_code, environment)
  WHERE store_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_provider_accounts_external
  ON public.payment_provider_accounts (provider_code, external_account_id)
  WHERE external_account_id IS NOT NULL;

-- ============================================================================
-- 2. payment_charges
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  payment_record_id uuid NOT NULL REFERENCES public.payment_records(id) ON DELETE RESTRICT,
  provider_account_id uuid NULL,
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  provider_charge_id text NULL,
  idempotency_key text NOT NULL CHECK (char_length(trim(idempotency_key)) > 0),
  gross_cents integer NOT NULL CHECK (gross_cents > 0 AND gross_cents <= 100000000),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN (
      'created',
      'pending',
      'confirmed',
      'expired',
      'canceled',
      'refunded',
      'partially_refunded',
      'failed',
      'quarantined'
    )
  ),
  split_strategy text NOT NULL DEFAULT 'none' CHECK (
    split_strategy IN ('none', 'native_split', 'ledger_receivable')
  ),
  commission_cents integer NOT NULL DEFAULT 0 CHECK (commission_cents >= 0 AND commission_cents <= gross_cents),
  -- Valor líquido estimado antes da tarifa do gateway (não definitivo até liquidação real)
  merchant_net_cents integer NOT NULL CHECK (merchant_net_cents >= 0 AND merchant_net_cents <= gross_cents),
  gateway_fee_cents integer NULL CHECK (
    gateway_fee_cents IS NULL OR (gateway_fee_cents >= 0 AND gateway_fee_cents <= gross_cents)
  ),
  settled_merchant_net_cents integer NULL CHECK (
    settled_merchant_net_cents IS NULL OR (settled_merchant_net_cents >= 0 AND settled_merchant_net_cents <= gross_cents)
  ),
  commission_snapshot jsonb NOT NULL,
  receiving_account_id text NULL,
  qr_code text NULL,
  qr_code_base64 text NULL,
  ticket_url text NULL,
  expires_at timestamptz NULL,
  confirmed_at timestamptz NULL,
  canceled_at timestamptz NULL,
  refunded_at timestamptz NULL,
  refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0 AND refunded_cents <= gross_cents),
  last_provider_status text NULL,
  last_provider_status_detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_record_id) REFERENCES public.payment_records(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, provider_account_id) REFERENCES public.payment_provider_accounts(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, provider_code, idempotency_key)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_charges_provider_charge_id
  ON public.payment_charges (provider_code, provider_charge_id)
  WHERE provider_charge_id IS NOT NULL;

-- Impede duas confirmações financeiras válidas para o mesmo pedido ou registro de pagamento,
-- mantendo suporte a múltiplas tentativas históricas (ex.: expiradas/canceladas/falhas).
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_charges_single_confirmed_order
  ON public.payment_charges (tenant_id, order_id)
  WHERE status IN ('confirmed', 'partially_refunded', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_charges_single_confirmed_payment_record
  ON public.payment_charges (payment_record_id)
  WHERE status IN ('confirmed', 'partially_refunded', 'refunded');

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_charges_single_active_payment_record
  ON public.payment_charges (payment_record_id)
  WHERE status IN ('created', 'pending');

CREATE INDEX IF NOT EXISTS idx_payment_charges_tenant_order
  ON public.payment_charges (tenant_id, store_id, order_id, created_at DESC);

-- ============================================================================
-- 3. payment_provider_events (separado do payment_events manual MVP-05)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code text NOT NULL CHECK (
    char_length(provider_code) BETWEEN 2 AND 40
    AND provider_code ~ '^[a-z][a-z0-9_]*$'
  ),
  provider_event_id text NOT NULL CHECK (char_length(trim(provider_event_id)) > 0),
  tenant_id uuid NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  store_id uuid NULL,
  charge_id uuid NULL,
  provider_charge_id text NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'charge.created',
      'charge.pending',
      'charge.confirmed',
      'charge.expired',
      'charge.canceled',
      'charge.refunded',
      'charge.chargeback',
      'unknown'
    )
  ),
  content_hash text NOT NULL CHECK (char_length(content_hash) = 64),
  signature_verified boolean NOT NULL DEFAULT false,
  signature_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  processing_status text NOT NULL DEFAULT 'received' CHECK (
    processing_status IN (
      'received',
      'processed',
      'ignored_duplicate',
      'conflicting_duplicate',
      'quarantined',
      'failed'
    )
  ),
  quarantine_reason text NULL,
  raw_payload jsonb NOT NULL,
  provider_lookup_payload jsonb NULL,
  processed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, charge_id) REFERENCES public.payment_charges(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (provider_code, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_provider_events_charge
  ON public.payment_provider_events (charge_id, created_at DESC)
  WHERE charge_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_provider_events_status
  ON public.payment_provider_events (provider_code, processing_status, created_at DESC);

-- ============================================================================
-- 4. platform_commission_rules & platform_commission_rule_versions
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_commission_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_code text NOT NULL UNIQUE CHECK (char_length(trim(rule_code)) > 0),
  scope text NOT NULL CHECK (scope IN ('global', 'plan', 'tenant')),
  plan_code text NULL,
  tenant_id uuid NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (scope = 'global' AND plan_code IS NULL AND tenant_id IS NULL)
    OR (scope = 'plan' AND plan_code IS NOT NULL AND tenant_id IS NULL)
    OR (scope = 'tenant' AND tenant_id IS NOT NULL AND plan_code IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.platform_commission_rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id uuid NOT NULL REFERENCES public.platform_commission_rules(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  rule_type text NOT NULL CHECK (rule_type IN ('fixed', 'percentage', 'hybrid', 'tiered')),
  fixed_cents integer NOT NULL DEFAULT 0 CHECK (fixed_cents >= 0),
  bps integer NOT NULL DEFAULT 0 CHECK (bps >= 0 AND bps <= 10000),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  tiers jsonb NULL,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, version),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE INDEX IF NOT EXISTS idx_platform_commission_rule_versions_lookup
  ON public.platform_commission_rule_versions (rule_id, effective_from DESC);

-- Seed inicial: R$ 0,20 fixos por pedido Pix (configurável em versões futuras)
INSERT INTO public.platform_commission_rules (rule_code, scope, is_active)
VALUES ('pix_default_fixed', 'global', true)
ON CONFLICT (rule_code) DO NOTHING;

INSERT INTO public.platform_commission_rule_versions (
  rule_id,
  version,
  rule_type,
  fixed_cents,
  bps,
  currency,
  effective_from
)
SELECT
  r.id,
  1,
  'fixed',
  20,
  0,
  'BRL',
  '2026-01-01T00:00:00Z'::timestamptz
FROM public.platform_commission_rules r
WHERE r.rule_code = 'pix_default_fixed'
ON CONFLICT (rule_id, version) DO NOTHING;

-- ============================================================================
-- 5. platform_commission_entries
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.platform_commission_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  provider_code text NOT NULL,
  entry_type text NOT NULL CHECK (
    entry_type IN ('accrued', 'processed', 'settled', 'reversed', 'credit_due', 'gateway_fee')
  ),
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  idempotency_key text NOT NULL UNIQUE CHECK (char_length(trim(idempotency_key)) > 0),
  commission_snapshot jsonb NOT NULL,
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, charge_id) REFERENCES public.payment_charges(tenant_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_platform_commission_entries_tenant_order
  ON public.platform_commission_entries (tenant_id, store_id, order_id, created_at DESC);

-- ============================================================================
-- 6. RLS & Bloqueio estrito de acesso direto (service_role / RPCs apenas)
-- ============================================================================
ALTER TABLE public.payment_provider_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_commission_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_commission_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_commission_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.payment_provider_accounts,
  public.payment_charges,
  public.payment_provider_events,
  public.platform_commission_rules,
  public.platform_commission_rule_versions,
  public.platform_commission_entries
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.payment_provider_accounts,
  public.payment_charges,
  public.payment_provider_events,
  public.platform_commission_rules,
  public.platform_commission_rule_versions,
  public.platform_commission_entries
TO service_role;

-- ============================================================================
-- 7. RPC atômica: confirm_online_pix_charge
-- Confirma cobrança Pix online após consulta verificada no provedor,
-- bloqueando pedido cancelado, divergência de valor e confirmação dupla.
-- ============================================================================
DROP FUNCTION IF EXISTS public.confirm_online_pix_charge(
  uuid, uuid, uuid, text, integer, text, text, timestamptz, boolean, text, text
);

CREATE OR REPLACE FUNCTION public.confirm_online_pix_charge(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_provider_charge_id text,
  p_paid_cents integer,
  p_provider_status text,
  p_provider_status_detail text DEFAULT NULL,
  p_confirmed_at timestamptz DEFAULT now(),
  p_record_commission boolean DEFAULT false,
  p_commission_entry_type text DEFAULT 'accrued',
  p_commission_idempotency_key text DEFAULT NULL,
  p_allow_late_confirmation boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_charge public.payment_charges%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_now timestamptz := COALESCE(p_confirmed_at, now());
  v_event_id uuid;
  v_commission_entry_id uuid := NULL;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_charge_id IS NULL THEN
    RAISE EXCEPTION 'missing_required_identifiers' USING ERRCODE = 'P0001';
  END IF;

  IF p_commission_entry_type IS NOT NULL AND p_commission_entry_type NOT IN ('accrued', 'processed') THEN
    RAISE EXCEPTION 'invalid_commission_entry_type_for_confirmation' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_charge
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_charge_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_provider_charge_id IS NOT NULL
     AND v_charge.provider_charge_id IS NOT NULL
     AND v_charge.provider_charge_id <> p_provider_charge_id THEN
    RAISE EXCEPTION 'provider_charge_id_mismatch' USING ERRCODE = 'PT409';
  END IF;

  IF p_paid_cents IS NULL OR p_paid_cents <> v_charge.gross_cents THEN
    RAISE EXCEPTION 'payment_amount_mismatch' USING ERRCODE = 'PT409';
  END IF;

  -- Replay idempotente se esta mesma cobrança já foi confirmada anteriormente
  IF v_charge.status = 'confirmed' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'chargeId', v_charge.id,
      'orderId', v_charge.order_id,
      'paymentRecordId', v_charge.payment_record_id,
      'status', v_charge.status
    );
  END IF;

  IF v_charge.status = 'canceled' THEN
    RAISE EXCEPTION 'charge_canceled_cannot_confirm' USING ERRCODE = 'PT409';
  END IF;

  IF v_charge.status = 'expired' AND NOT COALESCE(p_allow_late_confirmation, false) THEN
    RAISE EXCEPTION 'late_confirmation_requires_policy' USING ERRCODE = 'PT409';
  END IF;

  IF v_charge.status NOT IN ('created', 'pending', 'expired') THEN
    RAISE EXCEPTION 'charge_invalid_status_for_confirmation' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = v_charge.order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_order.source NOT IN ('storefront', 'pos') THEN
    RAISE EXCEPTION 'marketplace_order_not_eligible_for_online_pix' USING ERRCODE = 'PT409';
  END IF;

  IF v_order.payment_method <> 'pix' THEN
    RAISE EXCEPTION 'order_payment_method_not_pix' USING ERRCODE = 'PT409';
  END IF;

  IF v_order.operational_status = 'canceled' OR v_order.payment_status = 'canceled' THEN
    RAISE EXCEPTION 'order_payment_canceled' USING ERRCODE = 'PT409';
  END IF;

  IF v_order.payment_status = 'refunded' THEN
    RAISE EXCEPTION 'order_payment_refunded' USING ERRCODE = 'PT409';
  END IF;

  IF v_order.payment_status = 'paid' THEN
    RAISE EXCEPTION 'payment_already_confirmed' USING ERRCODE = 'PT409';
  END IF;

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id
    AND id = v_charge.payment_record_id
  FOR UPDATE;

  IF NOT FOUND OR v_payrec.order_id <> v_order.id THEN
    RAISE EXCEPTION 'payment_record_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF v_payrec.amount_cents <> v_charge.gross_cents THEN
    RAISE EXCEPTION 'payment_amount_mismatch' USING ERRCODE = 'PT409';
  END IF;

  IF v_payrec.status IN ('paid', 'canceled', 'refunded') THEN
    RAISE EXCEPTION 'payment_already_confirmed' USING ERRCODE = 'PT409';
  END IF;

  UPDATE public.payment_charges
  SET
    status = 'confirmed',
    provider_charge_id = COALESCE(provider_charge_id, p_provider_charge_id),
    confirmed_at = COALESCE(confirmed_at, v_now),
    last_provider_status = p_provider_status,
    last_provider_status_detail = p_provider_status_detail,
    updated_at = now()
  WHERE id = v_charge.id;

  UPDATE public.payment_records
  SET
    status = 'paid',
    updated_at = now()
  WHERE id = v_payrec.id;

  UPDATE public.orders
  SET
    payment_status = 'paid',
    updated_at = now()
  WHERE id = v_order.id;

  INSERT INTO public.payment_events (
    tenant_id,
    store_id,
    order_id,
    cash_session_id,
    action,
    method,
    amount_cents,
    change_cents,
    performed_by_user_id,
    proof_reference,
    reason,
    idempotency_key
  )
  VALUES (
    p_tenant_id,
    p_store_id,
    v_order.id,
    NULL,
    'confirm',
    'pix',
    v_charge.gross_cents,
    0,
    NULL,
    v_charge.provider_code || ':' || COALESCE(p_provider_charge_id, v_charge.provider_charge_id, v_charge.id::text),
    'online_pix_provider_' || v_charge.provider_code,
    gen_random_uuid()
  )
  RETURNING id INTO v_event_id;

  IF p_record_commission AND v_charge.commission_cents > 0 THEN
    INSERT INTO public.platform_commission_entries (
      tenant_id,
      store_id,
      order_id,
      charge_id,
      provider_code,
      entry_type,
      amount_cents,
      currency,
      idempotency_key,
      commission_snapshot,
      notes
    )
    VALUES (
      p_tenant_id,
      p_store_id,
      v_order.id,
      v_charge.id,
      v_charge.provider_code,
      COALESCE(p_commission_entry_type, 'accrued'),
      v_charge.commission_cents,
      v_charge.currency,
      COALESCE(
        NULLIF(trim(p_commission_idempotency_key), ''),
        'commission:' || v_charge.id::text || ':' || COALESCE(p_commission_entry_type, 'accrued')
      ),
      v_charge.commission_snapshot,
      'Comissão registrada na confirmação online Pix'
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_commission_entry_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'chargeId', v_charge.id,
    'orderId', v_order.id,
    'paymentRecordId', v_payrec.id,
    'paymentEventId', v_event_id,
    'commissionEntryId', v_commission_entry_id,
    'status', 'confirmed'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_online_pix_charge(
  uuid, uuid, uuid, text, integer, text, text, timestamptz, boolean, text, text, boolean
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_online_pix_charge(
  uuid, uuid, uuid, text, integer, text, text, timestamptz, boolean, text, text, boolean
) TO service_role;

-- ============================================================================
-- 8. RPC atômica: refund_online_pix_charge
-- Registra estorno confirmado no provedor para cobrança Pix online.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.refund_online_pix_charge(
  p_tenant_id uuid,
  p_store_id uuid,
  p_charge_id uuid,
  p_refunded_cents integer,
  p_reason text DEFAULT 'Estorno via provedor Pix',
  p_provider_status text DEFAULT 'refunded',
  p_provider_status_detail text DEFAULT NULL,
  p_refunded_at timestamptz DEFAULT now(),
  p_actor_id uuid DEFAULT NULL,
  p_record_commission_reversal boolean DEFAULT false,
  p_commission_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_charge public.payment_charges%ROWTYPE;
  v_payrec public.payment_records%ROWTYPE;
  v_order public.orders%ROWTYPE;
  v_is_full boolean;
  v_next_status text;
  v_now timestamptz := COALESCE(p_refunded_at, now());
  v_event_id uuid;
BEGIN
  SELECT * INTO v_charge
  FROM public.payment_charges
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = p_charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment_charge_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_refunded_cents IS NULL OR p_refunded_cents <= 0 OR p_refunded_cents > v_charge.gross_cents THEN
    RAISE EXCEPTION 'invalid_refund_amount' USING ERRCODE = 'PT409';
  END IF;

  IF v_charge.status = 'refunded' AND p_refunded_cents = v_charge.refunded_cents THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotentReplay', true,
      'chargeId', v_charge.id,
      'status', v_charge.status,
      'refundedCents', v_charge.refunded_cents
    );
  END IF;

  IF v_charge.status NOT IN ('confirmed', 'partially_refunded') THEN
    RAISE EXCEPTION 'cannot_refund_unpaid_charge' USING ERRCODE = 'PT409';
  END IF;

  v_is_full := (p_refunded_cents = v_charge.gross_cents);
  v_next_status := CASE WHEN v_is_full THEN 'refunded' ELSE 'partially_refunded' END;

  SELECT * INTO v_payrec
  FROM public.payment_records
  WHERE tenant_id = p_tenant_id
    AND id = v_charge.payment_record_id
  FOR UPDATE;

  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND id = v_charge.order_id
  FOR UPDATE;

  UPDATE public.payment_charges
  SET
    status = v_next_status,
    refunded_cents = p_refunded_cents,
    refunded_at = COALESCE(refunded_at, v_now),
    last_provider_status = p_provider_status,
    last_provider_status_detail = p_provider_status_detail,
    updated_at = now()
  WHERE id = v_charge.id;

  IF v_is_full THEN
    UPDATE public.payment_records
    SET status = 'refunded', updated_at = now()
    WHERE id = v_payrec.id;

    UPDATE public.orders
    SET payment_status = 'refunded', updated_at = now()
    WHERE id = v_order.id;

    INSERT INTO public.payment_events (
      tenant_id,
      store_id,
      order_id,
      cash_session_id,
      action,
      method,
      amount_cents,
      change_cents,
      performed_by_user_id,
      proof_reference,
      reason,
      idempotency_key
    )
    VALUES (
      p_tenant_id,
      p_store_id,
      v_order.id,
      NULL,
      'refund',
      'pix',
      p_refunded_cents,
      0,
      p_actor_id,
      v_charge.provider_code || ':' || COALESCE(v_charge.provider_charge_id, v_charge.id::text),
      COALESCE(NULLIF(trim(p_reason), ''), 'online_pix_refund'),
      gen_random_uuid()
    )
    RETURNING id INTO v_event_id;
  END IF;

  IF p_record_commission_reversal AND v_charge.commission_cents > 0 THEN
    INSERT INTO public.platform_commission_entries (
      tenant_id,
      store_id,
      order_id,
      charge_id,
      provider_code,
      entry_type,
      amount_cents,
      currency,
      idempotency_key,
      commission_snapshot,
      notes
    )
    VALUES (
      p_tenant_id,
      p_store_id,
      v_order.id,
      v_charge.id,
      v_charge.provider_code,
      'reversed',
      CASE
        WHEN v_is_full THEN v_charge.commission_cents
        ELSE LEAST(v_charge.commission_cents, ROUND((v_charge.commission_cents::numeric * p_refunded_cents::numeric) / v_charge.gross_cents::numeric)::integer)
      END,
      v_charge.currency,
      COALESCE(
        NULLIF(trim(p_commission_idempotency_key), ''),
        'commission:' || v_charge.id::text || ':reversed:' || p_refunded_cents::text
      ),
      v_charge.commission_snapshot,
      'Reversão de comissão por estorno online Pix'
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'idempotentReplay', false,
    'chargeId', v_charge.id,
    'orderId', v_order.id,
    'paymentRecordId', v_payrec.id,
    'paymentEventId', v_event_id,
    'status', v_next_status,
    'refundedCents', p_refunded_cents
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refund_online_pix_charge(
  uuid, uuid, uuid, integer, text, text, text, timestamptz, uuid, boolean, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.refund_online_pix_charge(
  uuid, uuid, uuid, integer, text, text, text, timestamptz, uuid, boolean, text
) TO service_role;

COMMIT;
