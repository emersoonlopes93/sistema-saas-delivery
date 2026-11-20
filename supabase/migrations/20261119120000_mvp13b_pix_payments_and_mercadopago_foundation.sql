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
  verified_live_mode boolean NULL,
  refresh_lease_token text NULL,
  refresh_lease_until timestamptz NULL,
  refresh_state text NOT NULL DEFAULT 'idle' CHECK (refresh_state IN ('idle','refreshing','reauthorization_required')),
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
  provider_request jsonb NOT NULL DEFAULT '{}'::jsonb,
  creation_lease text NULL,
  creation_lease_until timestamptz NULL,
  idempotency_key text NOT NULL CHECK (char_length(trim(idempotency_key)) > 0),
  gross_cents integer NOT NULL CHECK (gross_cents > 0 AND gross_cents <= 100000000),
  currency text NOT NULL DEFAULT 'BRL' CHECK (currency = 'BRL'),
  status text NOT NULL DEFAULT 'created' CHECK (
    status IN (
      'created',
      'unknown',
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
  WHERE status IN ('created', 'pending', 'unknown');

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
      'processing',
      'processed',
      'ignored_duplicate',
      'conflicting_duplicate',
      'quarantined',
      'failed'
    )
  ),
  quarantine_reason text NULL,
  lease_token text NULL,
  lease_until timestamptz NULL,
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
  IF p_provider_status IS DISTINCT FROM 'approved' OR NULLIF(trim(p_provider_charge_id),'') IS NULL THEN
    RAISE EXCEPTION 'provider_payment_not_approved' USING ERRCODE='PT409';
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

  -- This RPC accepts the authoritative cumulative refunded total, never an operation delta.
  IF p_refunded_cents < v_charge.refunded_cents THEN
    RAISE EXCEPTION 'refund_total_regression' USING ERRCODE = 'PT409';
  END IF;
  IF p_provider_status <> 'refunded' THEN
    RAISE EXCEPTION 'refund_not_confirmed' USING ERRCODE = 'PT409';
  END IF;
  IF p_refunded_cents = v_charge.refunded_cents THEN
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

  IF v_is_full AND p_record_commission_reversal AND v_charge.commission_cents > 0 THEN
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

CREATE TABLE public.payment_refund_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','unknown','failed','confirmed')),
  lease_token text,
  lease_until timestamptz,
  provider_refund_id text UNIQUE,
  FOREIGN KEY (tenant_id, charge_id) REFERENCES public.payment_charges(tenant_id,id),
  UNIQUE (tenant_id, charge_id, idempotency_key)
);
CREATE UNIQUE INDEX payment_refund_one_pending ON public.payment_refund_operations(charge_id) WHERE status IN ('pending','unknown');
ALTER TABLE public.payment_refund_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_refund_operations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_refund_operations TO service_role;

CREATE FUNCTION public.complete_online_pix_refund(p_operation_id uuid, p_tenant_id uuid,
 p_provider_refund_id text, p_amount_cents integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op public.payment_refund_operations%ROWTYPE; c public.payment_charges%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO op FROM public.payment_refund_operations WHERE id=p_operation_id AND tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'refund_operation_not_found'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=op.charge_id AND tenant_id=p_tenant_id FOR UPDATE;
 SELECT * INTO op FROM public.payment_refund_operations WHERE id=p_operation_id FOR UPDATE;
 IF op.amount_cents <> p_amount_cents OR NULLIF(trim(p_provider_refund_id),'') IS NULL THEN RAISE EXCEPTION 'refund_evidence_mismatch'; END IF;
 IF op.status='confirmed' THEN
   IF op.provider_refund_id <> p_provider_refund_id THEN RAISE EXCEPTION 'refund_identity_mismatch'; END IF;
   RETURN jsonb_build_object('ok',true,'idempotentReplay',true,'refundedCents',c.refunded_cents);
 END IF;
 result := public.refund_online_pix_charge(c.tenant_id,c.store_id,c.id,c.refunded_cents+p_amount_cents,
   p_record_commission_reversal => c.split_strategy <> 'none');
 UPDATE public.payment_refund_operations SET status='confirmed',provider_refund_id=p_provider_refund_id WHERE id=op.id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.complete_online_pix_refund(uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_online_pix_refund(uuid,uuid,text,integer) TO service_role;

-- A receipt represents an individual authoritative refund, regardless of which
-- transport (webhook or administrative response) first observed it.
CREATE TABLE public.payment_refund_receipts (
 provider_code text NOT NULL, provider_refund_id text NOT NULL,
 tenant_id uuid NOT NULL, charge_id uuid NOT NULL,
 amount_cents integer NOT NULL CHECK(amount_cents>0),
 PRIMARY KEY(provider_code,provider_refund_id),
 FOREIGN KEY(tenant_id,charge_id) REFERENCES public.payment_charges(tenant_id,id)
);
ALTER TABLE public.payment_refund_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_refund_receipts FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.payment_refund_receipts TO service_role;

CREATE FUNCTION public.reconcile_online_pix_refunds(p_tenant_id uuid,p_charge_id uuid,p_refunds jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.payment_charges%ROWTYPE; r jsonb; receipt public.payment_refund_receipts%ROWTYPE; total bigint;
BEGIN
 SELECT * INTO c FROM public.payment_charges WHERE tenant_id=p_tenant_id AND id=p_charge_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'charge_not_found'; END IF;
 IF jsonb_typeof(p_refunds) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_refund_evidence'; END IF;
 FOR r IN SELECT value FROM jsonb_array_elements(p_refunds) LOOP
  IF r->>'status' IS DISTINCT FROM 'approved' THEN CONTINUE; END IF;
  IF r->>'paymentId' IS DISTINCT FROM c.provider_charge_id OR NULLIF(r->>'id','') IS NULL
    OR (r->>'amountCents')::integer <= 0 THEN RAISE EXCEPTION 'refund_identity_mismatch'; END IF;
  INSERT INTO public.payment_refund_receipts VALUES(c.provider_code,r->>'id',c.tenant_id,c.id,(r->>'amountCents')::integer)
   ON CONFLICT DO NOTHING;
  SELECT * INTO receipt FROM public.payment_refund_receipts WHERE provider_code=c.provider_code AND provider_refund_id=r->>'id';
  IF receipt.tenant_id<>c.tenant_id OR receipt.charge_id<>c.id OR receipt.amount_cents<>(r->>'amountCents')::integer THEN RAISE EXCEPTION 'conflicting_refund_receipt'; END IF;
 END LOOP;
 SELECT COALESCE(sum(amount_cents),0) INTO total FROM public.payment_refund_receipts WHERE charge_id=c.id AND tenant_id=c.tenant_id;
 IF total>c.gross_cents THEN RAISE EXCEPTION 'refund_above_gross'; END IF;
 IF total>c.refunded_cents THEN
  PERFORM public.refund_online_pix_charge(c.tenant_id,c.store_id,c.id,total::integer,p_record_commission_reversal=>c.split_strategy<>'none');
 END IF;
 RETURN jsonb_build_object('ok',true,'refundedCents',GREATEST(total,c.refunded_cents));
END $$;
REVOKE ALL ON FUNCTION public.reconcile_online_pix_refunds(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_online_pix_refunds(uuid,uuid,jsonb) TO service_role;

-- Replace the earlier operation completion: receipts, rather than deltas on an
-- already-updated charge, make webhook-before-response and replay converge.
DROP FUNCTION public.complete_online_pix_refund(uuid,uuid,text,integer);
CREATE FUNCTION public.complete_online_pix_refund(p_operation_id uuid,p_tenant_id uuid,
 p_provider_refund_id text,p_amount_cents integer,p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op public.payment_refund_operations%ROWTYPE; c public.payment_charges%ROWTYPE; result jsonb;
BEGIN
 SELECT * INTO op FROM public.payment_refund_operations WHERE id=p_operation_id AND tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'refund_operation_not_found'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=op.charge_id AND tenant_id=p_tenant_id FOR UPDATE;
 SELECT * INTO op FROM public.payment_refund_operations WHERE id=p_operation_id FOR UPDATE;
 IF op.lease_token IS DISTINCT FROM p_token OR p_token IS NULL OR op.lease_until IS NULL OR op.lease_until<=clock_timestamp()
   OR op.status NOT IN ('pending','unknown') THEN RAISE EXCEPTION 'stale_refund_attempt'; END IF;
 IF op.amount_cents<>p_amount_cents THEN RAISE EXCEPTION 'refund_amount_mismatch'; END IF;
 result:=public.reconcile_online_pix_refunds(c.tenant_id,c.id,jsonb_build_array(jsonb_build_object(
   'id',p_provider_refund_id,'paymentId',c.provider_charge_id,'amountCents',p_amount_cents,'status','approved')));
 UPDATE public.payment_refund_operations SET status='confirmed',provider_refund_id=p_provider_refund_id WHERE id=op.id;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.complete_online_pix_refund(uuid,uuid,text,integer,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_online_pix_refund(uuid,uuid,text,integer,text) TO service_role;

-- Hold the event row lock only during local financial changes, never during HTTP.
CREATE FUNCTION public.apply_online_pix_event(p_event_id uuid,p_token text,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; c public.payment_charges%ROWTYPE;
BEGIN
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id FOR UPDATE;
 IF NOT FOUND OR e.lease_token IS DISTINCT FROM p_token OR p_token IS NULL
  OR e.lease_until IS NULL OR e.lease_until<=clock_timestamp() OR e.processing_status<>'processing' THEN RAISE EXCEPTION 'stale_event_attempt'; END IF;
 IF p_action IN ('failed','quarantined') THEN
  UPDATE public.payment_provider_events SET processing_status=p_action,quarantine_reason=p_payload->>'reason',lease_until=NULL WHERE id=e.id;
  RETURN jsonb_build_object('ok',true);
 END IF;
 IF p_action IS DISTINCT FROM 'processed' THEN RAISE EXCEPTION 'invalid_event_action'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=e.charge_id AND tenant_id=e.tenant_id AND store_id=e.store_id FOR UPDATE;
 IF NOT FOUND OR c.provider_charge_id IS DISTINCT FROM e.provider_charge_id THEN RAISE EXCEPTION 'event_charge_mismatch'; END IF;
 IF p_payload->>'status' IN ('approved','refunded') AND c.status NOT IN ('confirmed','partially_refunded','refunded') THEN
  PERFORM public.confirm_online_pix_charge(c.tenant_id,c.store_id,c.id,c.provider_charge_id,(p_payload->>'amountCents')::integer,'approved',p_record_commission=>c.split_strategy<>'none',p_commission_entry_type=>CASE WHEN c.split_strategy='native_split' THEN 'processed' ELSE 'accrued' END);
 END IF;
 PERFORM public.reconcile_online_pix_refunds(c.tenant_id,c.id,COALESCE(p_payload->'refunds','[]'::jsonb));
 IF p_payload->>'status' IN ('cancelled','expired') THEN
  UPDATE public.payment_charges SET status=CASE WHEN p_payload->>'status'='cancelled' THEN 'canceled' ELSE 'expired' END
   WHERE id=c.id AND status IN ('created','pending','unknown');
 END IF;
 UPDATE public.payment_provider_events SET processing_status='processed',provider_lookup_payload=p_payload,processed_at=now() WHERE id=e.id;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) TO service_role;
CREATE FUNCTION public.payment_oauth_attempt(p_account_id uuid,p_tenant_id uuid,p_token text,p_action text,p_payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.payment_provider_accounts%ROWTYPE;
BEGIN
 SELECT * INTO a FROM public.payment_provider_accounts WHERE id=p_account_id AND tenant_id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR a.auth_status<>'authorized' THEN RAISE EXCEPTION 'oauth_account_unavailable'; END IF;
 IF p_action='claim' THEN
  IF a.refresh_state='refreshing' AND a.refresh_lease_until<=clock_timestamp() THEN
   UPDATE public.payment_provider_accounts SET refresh_state='reauthorization_required',refresh_lease_token=p_token WHERE id=a.id;
   RETURN jsonb_build_object('state','reauthorization_required');
  END IF;
  IF a.refresh_state<>'idle' THEN RETURN jsonb_build_object('state',a.refresh_state); END IF;
  UPDATE public.payment_provider_accounts SET refresh_state='refreshing',refresh_lease_token=p_token,refresh_lease_until=clock_timestamp()+interval '2 minutes' WHERE id=a.id;
  RETURN jsonb_build_object('state','claimed','refreshToken',a.oauth_refresh_token_enc);
 END IF;
 IF a.refresh_state<>'refreshing' OR a.refresh_lease_token IS DISTINCT FROM p_token OR p_token IS NULL
   OR a.refresh_lease_until IS NULL OR a.refresh_lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'stale_oauth_attempt'; END IF;
 IF p_action='fail' THEN
  UPDATE public.payment_provider_accounts SET refresh_state='reauthorization_required' WHERE id=a.id;
 ELSIF p_action='complete' THEN
  IF NULLIF(p_payload->>'access','') IS NULL OR NULLIF(p_payload->>'refresh','') IS NULL
   OR (p_payload->>'expiresAt')::timestamptz<=clock_timestamp()
   OR p_payload->>'sellerId' IS DISTINCT FROM a.external_account_id THEN RAISE EXCEPTION 'invalid_oauth_response'; END IF;
  UPDATE public.payment_provider_accounts SET oauth_access_token_enc=p_payload->>'access',oauth_refresh_token_enc=p_payload->>'refresh',
   token_expires_at=(p_payload->>'expiresAt')::timestamptz,refresh_state='idle',refresh_lease_token=NULL,refresh_lease_until=NULL,updated_at=now() WHERE id=a.id;
 ELSE RAISE EXCEPTION 'invalid_oauth_command'; END IF;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.payment_oauth_attempt(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.payment_oauth_attempt(uuid,uuid,text,text,jsonb) TO service_role;
CREATE FUNCTION public.finish_online_pix_creation(p_charge_id uuid,p_tenant_id uuid,p_token text,p_status text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.payment_charges%ROWTYPE; queued_event_id uuid;
BEGIN
 SELECT * INTO c FROM public.payment_charges WHERE id=p_charge_id AND tenant_id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR c.status<>'unknown' OR c.creation_lease IS DISTINCT FROM p_token OR p_token IS NULL
  OR c.creation_lease_until IS NULL OR c.creation_lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'stale_creation_attempt'; END IF;
 IF p_status='pending' THEN
  IF NULLIF(p_payload->>'providerChargeId','') IS NULL OR (c.provider_charge_id IS NOT NULL AND c.provider_charge_id<>p_payload->>'providerChargeId') THEN RAISE EXCEPTION 'charge_identity_mismatch'; END IF;
  UPDATE public.payment_charges SET status='pending',provider_charge_id=p_payload->>'providerChargeId',
   qr_code=p_payload->>'qrCode',qr_code_base64=p_payload->>'qrCodeBase64',ticket_url=p_payload->>'ticketUrl',
   expires_at=(p_payload->>'expiresAt')::timestamptz,last_provider_status=p_payload->>'rawStatus',updated_at=now() WHERE id=c.id;
  -- A verified delivery can precede persistence of the create response.  Bind
  -- every matching quarantined event in this same transaction so recovery is
  -- durable even if Mercado Pago never retries its already-acknowledged hook.
  FOR queued_event_id IN SELECT id FROM public.payment_provider_events
    WHERE provider_code=c.provider_code AND provider_charge_id=p_payload->>'providerChargeId'
      AND charge_id IS NULL AND processing_status='quarantined'
  LOOP
    PERFORM public.resolve_online_pix_event_identity(queued_event_id,p_payload->>'providerChargeId');
  END LOOP;
 ELSIF p_status IN ('unknown','failed') THEN
  UPDATE public.payment_charges SET status=p_status,last_provider_status_detail=p_payload->>'reason',creation_lease_until=NULL,updated_at=now() WHERE id=c.id;
 ELSE RAISE EXCEPTION 'invalid_creation_transition'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=c.id;
 RETURN to_jsonb(c);
END $$;
REVOKE ALL ON FUNCTION public.finish_online_pix_creation(uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_online_pix_creation(uuid,uuid,text,text,jsonb) TO service_role;
CREATE FUNCTION public.fail_online_pix_refund(p_operation_id uuid,p_tenant_id uuid,p_token text,p_status text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE op public.payment_refund_operations%ROWTYPE;
BEGIN
 SELECT * INTO op FROM public.payment_refund_operations WHERE id=p_operation_id AND tenant_id=p_tenant_id FOR UPDATE;
 IF NOT FOUND OR op.status NOT IN ('pending','unknown') OR op.lease_token IS DISTINCT FROM p_token OR p_token IS NULL
  OR op.lease_until IS NULL OR op.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'stale_refund_attempt'; END IF;
 IF p_status NOT IN ('failed','unknown') THEN RAISE EXCEPTION 'invalid_refund_transition'; END IF;
 UPDATE public.payment_refund_operations SET status=p_status,lease_until=NULL WHERE id=op.id;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.fail_online_pix_refund(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fail_online_pix_refund(uuid,uuid,text,text) TO service_role;

-- Immutable evidence is deliberately separate from the canonical event row.
-- A provider can replay a delivery with the same logical id but a distinct body;
-- keeping both payload hashes is required to investigate it without ever silently
-- choosing one of them for a financial transition.
CREATE TABLE public.payment_provider_event_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code text NOT NULL,
  provider_event_id text NOT NULL,
  content_hash text NOT NULL CHECK (char_length(content_hash)=64),
  provider_charge_id text NULL,
  signature_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  raw_payload jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (provider_code, provider_event_id, content_hash)
);
ALTER TABLE public.payment_provider_event_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_provider_event_evidence FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_provider_event_evidence TO service_role;

CREATE TABLE public.payment_provider_event_conflicts (
  provider_code text NOT NULL,
  provider_event_id text NOT NULL,
  first_content_hash text NOT NULL CHECK (char_length(first_content_hash)=64),
  conflicting_content_hash text NOT NULL CHECK (char_length(conflicting_content_hash)=64),
  detected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolution_status text NOT NULL DEFAULT 'unresolved' CHECK (resolution_status IN ('unresolved','resolved')),
  resolution_note text NULL,
  resolved_at timestamptz NULL,
  PRIMARY KEY (provider_code, provider_event_id, conflicting_content_hash),
  CHECK (first_content_hash <> conflicting_content_hash)
);
ALTER TABLE public.payment_provider_event_conflicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_provider_event_conflicts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.payment_provider_event_conflicts TO service_role;

-- Serializes every observation of one provider event id.  It is intentionally
-- the only writer used by the application for webhook rows.
CREATE FUNCTION public.record_online_pix_event_observation(
  p_provider_code text, p_provider_event_id text, p_content_hash text,
  p_provider_charge_id text, p_event_type text, p_signature_evidence jsonb,
  p_raw_payload jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; is_conflict boolean := false;
BEGIN
  IF NULLIF(trim(p_provider_code),'') IS NULL OR NULLIF(trim(p_provider_event_id),'') IS NULL
    OR p_content_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_event_evidence'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_provider_code || ':' || p_provider_event_id, 0));
  INSERT INTO public.payment_provider_event_evidence(provider_code,provider_event_id,content_hash,provider_charge_id,signature_evidence,raw_payload)
  VALUES(p_provider_code,p_provider_event_id,p_content_hash,NULLIF(trim(p_provider_charge_id),''),COALESCE(p_signature_evidence,'{}'::jsonb),p_raw_payload)
  ON CONFLICT(provider_code,provider_event_id,content_hash) DO NOTHING;
  SELECT * INTO e FROM public.payment_provider_events
    WHERE provider_code=p_provider_code AND provider_event_id=p_provider_event_id FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.payment_provider_events(provider_code,provider_event_id,provider_charge_id,event_type,content_hash,signature_verified,signature_evidence,processing_status,quarantine_reason,raw_payload)
    VALUES(p_provider_code,p_provider_event_id,NULLIF(trim(p_provider_charge_id),''),p_event_type,p_content_hash,true,COALESCE(p_signature_evidence,'{}'::jsonb),'quarantined','unknown_provider_charge_id',p_raw_payload)
    RETURNING * INTO e;
    RETURN jsonb_build_object('eventId',e.id,'status',e.processing_status,'conflict',false,'new',true);
  END IF;
  IF e.content_hash = p_content_hash THEN
    RETURN jsonb_build_object('eventId',e.id,'status',e.processing_status,'conflict',false,'new',false);
  END IF;
  INSERT INTO public.payment_provider_event_conflicts(provider_code,provider_event_id,first_content_hash,conflicting_content_hash)
  VALUES(p_provider_code,p_provider_event_id,e.content_hash,p_content_hash) ON CONFLICT DO NOTHING;
  -- Never rewrite a completed financial history.  For all incomplete work,
  -- quarantine before a worker can claim or finish it.
  IF e.processing_status <> 'processed' THEN
    UPDATE public.payment_provider_events SET processing_status='quarantined',quarantine_reason='conflicting_payload_same_event_id',lease_token=NULL,lease_until=NULL WHERE id=e.id;
  END IF;
  RETURN jsonb_build_object('eventId',e.id,'status','conflicting_duplicate','conflict',true,'new',false);
END $$;
REVOKE ALL ON FUNCTION public.record_online_pix_event_observation(text,text,text,text,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_online_pix_event_observation(text,text,text,text,text,jsonb,jsonb) TO service_role;

-- Durable identity recovery: an event accepted before a charge was persisted
-- is atomically bound only when every provider/tenant/store/charge component
-- matches the persisted charge.  Callers can run this later; no redelivery is
-- required to leave the unknown-id quarantine.
CREATE FUNCTION public.resolve_online_pix_event_identity(p_event_id uuid,p_provider_charge_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; c public.payment_charges%ROWTYPE; has_conflict boolean;
BEGIN
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'provider_event_not_found'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(e.provider_code || ':' || e.provider_event_id, 0));
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id FOR UPDATE;
 IF NULLIF(trim(p_provider_charge_id),'') IS NULL OR (e.provider_charge_id IS NOT NULL AND e.provider_charge_id<>p_provider_charge_id) THEN
   RAISE EXCEPTION 'event_provider_charge_identity_mismatch'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE provider_code=e.provider_code AND provider_charge_id=p_provider_charge_id FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('resolved',false,'reason','unknown_provider_charge_id'); END IF;
 IF e.tenant_id IS NOT NULL AND (e.tenant_id<>c.tenant_id OR e.store_id<>c.store_id OR e.charge_id<>c.id) THEN
   RAISE EXCEPTION 'event_tenant_store_charge_identity_mismatch'; END IF;
 SELECT EXISTS(SELECT 1 FROM public.payment_provider_event_conflicts x WHERE x.provider_code=e.provider_code AND x.provider_event_id=e.provider_event_id AND x.resolution_status='unresolved') INTO has_conflict;
 IF has_conflict THEN
   UPDATE public.payment_provider_events SET tenant_id=c.tenant_id,store_id=c.store_id,charge_id=c.id,provider_charge_id=p_provider_charge_id,
    processing_status=CASE WHEN processing_status='processed' THEN processing_status ELSE 'quarantined' END,
    quarantine_reason=CASE WHEN processing_status='processed' THEN quarantine_reason ELSE 'conflicting_payload_same_event_id' END WHERE id=e.id;
   RETURN jsonb_build_object('resolved',true,'blocked',true,'reason','conflicting_payload_same_event_id','eventId',e.id);
 END IF;
 UPDATE public.payment_provider_events SET tenant_id=c.tenant_id,store_id=c.store_id,charge_id=c.id,provider_charge_id=p_provider_charge_id,
   processing_status=CASE WHEN processing_status='quarantined' AND quarantine_reason='unknown_provider_charge_id' THEN 'received' ELSE processing_status END,
   quarantine_reason=CASE WHEN processing_status='quarantined' AND quarantine_reason='unknown_provider_charge_id' THEN NULL ELSE quarantine_reason END
 WHERE id=e.id;
 RETURN jsonb_build_object('resolved',true,'blocked',false,'eventId',e.id,'chargeId',c.id,'tenantId',c.tenant_id,'storeId',c.store_id);
END $$;
REVOKE ALL ON FUNCTION public.resolve_online_pix_event_identity(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_online_pix_event_identity(uuid,text) TO service_role;

-- Fence the financial transition against a conflict that was observed before
-- this worker acquired the same logical-event lock.
CREATE OR REPLACE FUNCTION public.apply_online_pix_event(p_event_id uuid,p_token text,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; c public.payment_charges%ROWTYPE; has_conflict boolean;
BEGIN
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'stale_event_attempt'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(e.provider_code || ':' || e.provider_event_id, 0));
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id FOR UPDATE;
 IF NOT FOUND OR e.lease_token IS DISTINCT FROM p_token OR p_token IS NULL OR e.lease_until IS NULL OR e.lease_until<=clock_timestamp() OR e.processing_status<>'processing' THEN RAISE EXCEPTION 'stale_event_attempt'; END IF;
 SELECT EXISTS(SELECT 1 FROM public.payment_provider_event_conflicts x WHERE x.provider_code=e.provider_code AND x.provider_event_id=e.provider_event_id AND x.resolution_status='unresolved') INTO has_conflict;
 IF has_conflict THEN
   UPDATE public.payment_provider_events SET processing_status='quarantined',quarantine_reason='conflicting_payload_same_event_id',lease_token=NULL,lease_until=NULL WHERE id=e.id;
   RAISE EXCEPTION 'event_conflict_unresolved';
 END IF;
 IF p_action IN ('failed','quarantined') THEN UPDATE public.payment_provider_events SET processing_status=p_action,quarantine_reason=p_payload->>'reason',lease_until=NULL WHERE id=e.id; RETURN jsonb_build_object('ok',true); END IF;
 IF p_action IS DISTINCT FROM 'processed' THEN RAISE EXCEPTION 'invalid_event_action'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=e.charge_id AND tenant_id=e.tenant_id AND store_id=e.store_id FOR UPDATE;
 IF NOT FOUND OR c.provider_code<>e.provider_code OR c.provider_charge_id IS DISTINCT FROM e.provider_charge_id THEN RAISE EXCEPTION 'event_charge_mismatch'; END IF;
 IF p_payload->>'status' IN ('approved','refunded') AND c.status NOT IN ('confirmed','partially_refunded','refunded') THEN
  PERFORM public.confirm_online_pix_charge(c.tenant_id,c.store_id,c.id,c.provider_charge_id,(p_payload->>'amountCents')::integer,'approved',p_record_commission=>c.split_strategy<>'none',p_commission_entry_type=>CASE WHEN c.split_strategy='native_split' THEN 'processed' ELSE 'accrued' END);
 END IF;
 PERFORM public.reconcile_online_pix_refunds(c.tenant_id,c.id,COALESCE(p_payload->'refunds','[]'::jsonb));
 IF p_payload->>'status' IN ('cancelled','expired') THEN UPDATE public.payment_charges SET status=CASE WHEN p_payload->>'status'='cancelled' THEN 'canceled' ELSE 'expired' END WHERE id=c.id AND status IN ('created','pending','unknown'); END IF;
 UPDATE public.payment_provider_events SET processing_status='processed',provider_lookup_payload=p_payload,processed_at=now(),lease_until=NULL WHERE id=e.id;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) TO service_role;
ALTER TABLE public.payment_provider_events
  ADD COLUMN recovery_attempts integer NOT NULL DEFAULT 0 CHECK (recovery_attempts >= 0),
  ADD COLUMN next_attempt_at timestamptz NULL,
  ADD COLUMN last_error text NULL;
CREATE INDEX idx_payment_provider_events_recovery
 ON public.payment_provider_events(provider_code,next_attempt_at,created_at)
 WHERE processing_status IN ('received','failed','processing');

-- Finite durable-worker claim.  The worker performs HTTP after this transaction
-- ends, then must finish through apply_online_pix_event using this fencing token.
CREATE FUNCTION public.claim_online_pix_event_recovery(p_provider_code text,p_limit integer DEFAULT 25)
RETURNS SETOF jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; token text; conflict boolean;
BEGIN
 FOR e IN SELECT * FROM public.payment_provider_events
   WHERE provider_code=p_provider_code AND charge_id IS NOT NULL
    AND (processing_status='received' OR (processing_status='failed' AND COALESCE(next_attempt_at,'-infinity')<=clock_timestamp())
      OR (processing_status='processing' AND lease_until<clock_timestamp()))
   ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT LEAST(GREATEST(p_limit,1),100)
 LOOP
  SELECT EXISTS(SELECT 1 FROM public.payment_provider_event_conflicts x WHERE x.provider_code=e.provider_code AND x.provider_event_id=e.provider_event_id AND x.resolution_status='unresolved') INTO conflict;
  IF conflict THEN
   UPDATE public.payment_provider_events SET processing_status='quarantined',quarantine_reason='conflicting_payload_same_event_id',lease_token=NULL,lease_until=NULL WHERE id=e.id;
   CONTINUE;
  END IF;
  token:=md5(random()::text || clock_timestamp()::text || e.id::text) || md5(random()::text || e.provider_event_id);
  UPDATE public.payment_provider_events SET processing_status='processing',lease_token=token,lease_until=clock_timestamp()+interval '2 minutes',recovery_attempts=recovery_attempts+1,last_error=NULL WHERE id=e.id;
  RETURN NEXT jsonb_build_object('eventId',e.id,'leaseToken',token,'chargeId',e.charge_id,'tenantId',e.tenant_id,'storeId',e.store_id,'providerChargeId',e.provider_charge_id,'attempt',e.recovery_attempts+1);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.claim_online_pix_event_recovery(text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_online_pix_event_recovery(text,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_online_pix_event(p_event_id uuid,p_token text,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.payment_provider_events%ROWTYPE; c public.payment_charges%ROWTYPE; has_conflict boolean; delay_seconds integer;
BEGIN
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'stale_event_attempt'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(e.provider_code || ':' || e.provider_event_id, 0));
 SELECT * INTO e FROM public.payment_provider_events WHERE id=p_event_id FOR UPDATE;
 IF e.lease_token IS DISTINCT FROM p_token OR p_token IS NULL OR e.lease_until IS NULL OR e.lease_until<=clock_timestamp() OR e.processing_status<>'processing' THEN RAISE EXCEPTION 'stale_event_attempt'; END IF;
 SELECT EXISTS(SELECT 1 FROM public.payment_provider_event_conflicts x WHERE x.provider_code=e.provider_code AND x.provider_event_id=e.provider_event_id AND x.resolution_status='unresolved') INTO has_conflict;
 IF has_conflict THEN UPDATE public.payment_provider_events SET processing_status='quarantined',quarantine_reason='conflicting_payload_same_event_id',lease_token=NULL,lease_until=NULL WHERE id=e.id; RAISE EXCEPTION 'event_conflict_unresolved'; END IF;
 IF p_action='failed' THEN
  delay_seconds:=LEAST(3600, 30 * (2 ^ LEAST(e.recovery_attempts,7)));
  UPDATE public.payment_provider_events SET processing_status='failed',last_error=left(COALESCE(p_payload->>'reason','unknown'),500),next_attempt_at=clock_timestamp()+make_interval(secs=>delay_seconds),lease_token=NULL,lease_until=NULL WHERE id=e.id;
  RETURN jsonb_build_object('ok',true,'retryAt',clock_timestamp()+make_interval(secs=>delay_seconds));
 END IF;
 IF p_action='quarantined' THEN UPDATE public.payment_provider_events SET processing_status='quarantined',quarantine_reason=p_payload->>'reason',lease_token=NULL,lease_until=NULL WHERE id=e.id; RETURN jsonb_build_object('ok',true); END IF;
 IF p_action IS DISTINCT FROM 'processed' THEN RAISE EXCEPTION 'invalid_event_action'; END IF;
 SELECT * INTO c FROM public.payment_charges WHERE id=e.charge_id AND tenant_id=e.tenant_id AND store_id=e.store_id FOR UPDATE;
 IF NOT FOUND OR c.provider_code<>e.provider_code OR c.provider_charge_id IS DISTINCT FROM e.provider_charge_id THEN RAISE EXCEPTION 'event_charge_mismatch'; END IF;
 IF p_payload->>'status' IN ('approved','refunded') AND c.status NOT IN ('confirmed','partially_refunded','refunded') THEN PERFORM public.confirm_online_pix_charge(c.tenant_id,c.store_id,c.id,c.provider_charge_id,(p_payload->>'amountCents')::integer,'approved',p_record_commission=>c.split_strategy<>'none',p_commission_entry_type=>CASE WHEN c.split_strategy='native_split' THEN 'processed' ELSE 'accrued' END); END IF;
 PERFORM public.reconcile_online_pix_refunds(c.tenant_id,c.id,COALESCE(p_payload->'refunds','[]'::jsonb));
 UPDATE public.payment_provider_events SET processing_status='processed',provider_lookup_payload=p_payload,processed_at=now(),lease_until=NULL,next_attempt_at=NULL,last_error=NULL WHERE id=e.id;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_online_pix_event(uuid,text,text,jsonb) TO service_role;
COMMIT;
