-- ============================================================================
-- Migration 20261116030040: MVP-10.4 Fase 2B (Hardened) — Persistência
-- Financeira Oficial e Conciliação Segura de Marketplaces (Prioridade 99Food)
--
-- Regras e garantias:
--   1. Evolução estritamente aditiva em `public.orders` e `public.integration_external_orders`
--      com colunas anuláveis (nunca representa valor desconhecido como 0).
--   2. Preserva integralmente os campos comerciais (`subtotal_cents`, `delivery_fee_cents`,
--      `discount_cents`, `total_cents`, `customer_paid_cents`) e pedidos históricos.
--   3. Permite valores assinados (negativos/zero/positivos) para ajustes, estornos e
--      saldos líquidos devidos à plataforma, removendo exclusivamente as CHECK
--      constraints unitárias `>= 0` sobre `confirmed_payout_cents`, `platform_net_cents`
--      e `net_transfer_cents` sem afetar nenhuma outra constraint.
--   4. FKs compostas com política explícita por vínculo:
--      - `ON DELETE SET NULL (order_id)` em `marketplace_settlement_entries` e
--        `ON DELETE SET NULL (statement_id)` em `marketplace_payout_batches` (nunca anula tenant/store/provider);
--      - `ON DELETE RESTRICT` nas evidências vinculadas a faturas/lotes/auditorias;
--      - Coerência estrita de `(tenant_id, store_id, provider)` entre pedido, fatura, lote e lançamentos.
--   5. Auditoria `marketplace_financial_reconciliation_audits` efetivamente imutável:
--      `SELECT` restrito a `service_role`, triggers bloqueando `UPDATE/DELETE/TRUNCATE`
--      inclusive para o owner, e `INSERT` exclusivo via fluxo `SECURITY DEFINER`.
--   6. RPC `reconcile_external_order_financials` exige documento persistido em
--      `marketplace_settlement_statements` (e lote em estado `'transferred'` em
--      `marketplace_payout_batches` para `confirmed_payout`) no mesmo tenant/loja/provider/moeda.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Ajustes direcionados em constraints e evolução aditiva em `public.orders`
-- ============================================================================

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_confirmed_payout_cents_check,
  DROP CONSTRAINT IF EXISTS orders_platform_net_cents_check;

DO $$
DECLARE
  v_con text;
BEGIN
  -- Remove exclusivamente CHECK constraints unitárias de não-negatividade sobre
  -- `confirmed_payout_cents` e `platform_net_cents`, preservando demais proteções.
  FOR v_con IN
    SELECT DISTINCT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = c.conkey[1]
    WHERE c.conrelid = 'public.orders'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname IN ('confirmed_payout_cents', 'platform_net_cents')
      AND pg_get_constraintdef(c.oid) ~ '>= 0\s*\)+$'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS platform_logistics_cost_cents integer NULL
    CHECK (platform_logistics_cost_cents IS NULL OR platform_logistics_cost_cents >= 0),
  ADD COLUMN IF NOT EXISTS payment_processing_fee_cents integer NULL
    CHECK (payment_processing_fee_cents IS NULL OR payment_processing_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_adjustments_cents integer NULL,
  ADD COLUMN IF NOT EXISTS merchant_item_discount_cents integer NULL
    CHECK (merchant_item_discount_cents IS NULL OR merchant_item_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_item_discount_cents integer NULL
    CHECK (platform_item_discount_cents IS NULL OR platform_item_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS merchant_delivery_subsidy_cents integer NULL
    CHECK (merchant_delivery_subsidy_cents IS NULL OR merchant_delivery_subsidy_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_delivery_subsidy_cents integer NULL
    CHECK (platform_delivery_subsidy_cents IS NULL OR platform_delivery_subsidy_cents >= 0),
  ADD COLUMN IF NOT EXISTS store_charged_delivery_price_cents integer NULL
    CHECK (store_charged_delivery_price_cents IS NULL OR store_charged_delivery_price_cents >= 0),
  ADD COLUMN IF NOT EXISTS demonstrated_payout_cents integer NULL,
  ADD COLUMN IF NOT EXISTS financial_provenance jsonb NULL,
  ADD COLUMN IF NOT EXISTS settlement_batch_ref text NULL,
  ADD COLUMN IF NOT EXISTS settled_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND conname = 'orders_tenant_store_ext_provider_id_uidx'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_tenant_store_ext_provider_id_uidx
      UNIQUE (tenant_id, store_id, external_provider, id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_external_settlement_batch_idx
  ON public.orders (tenant_id, store_id, external_provider, settlement_batch_ref)
  WHERE external_provider IS NOT NULL AND settlement_batch_ref IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_external_fin_status_idx
  ON public.orders (tenant_id, store_id, external_provider, financial_reconciliation_status, created_at DESC)
  WHERE external_provider IS NOT NULL;

-- ============================================================================
-- 2. Espelhamento aditivo em `public.integration_external_orders`
-- ============================================================================

ALTER TABLE public.integration_external_orders
  DROP CONSTRAINT IF EXISTS integration_external_orders_net_transfer_cents_check;

DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT DISTINCT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a
      ON a.attrelid = c.conrelid
     AND a.attnum = c.conkey[1]
    WHERE c.conrelid = 'public.integration_external_orders'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname = 'net_transfer_cents'
      AND pg_get_constraintdef(c.oid) ~ '>= 0\s*\)+$'
  LOOP
    EXECUTE format('ALTER TABLE public.integration_external_orders DROP CONSTRAINT %I', v_con);
  END LOOP;
END $$;

ALTER TABLE public.integration_external_orders
  ADD COLUMN IF NOT EXISTS platform_commission_cents integer NULL
    CHECK (platform_commission_cents IS NULL OR platform_commission_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_logistics_cost_cents integer NULL
    CHECK (platform_logistics_cost_cents IS NULL OR platform_logistics_cost_cents >= 0),
  ADD COLUMN IF NOT EXISTS payment_processing_fee_cents integer NULL
    CHECK (payment_processing_fee_cents IS NULL OR payment_processing_fee_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_adjustments_cents integer NULL,
  ADD COLUMN IF NOT EXISTS merchant_item_discount_cents integer NULL
    CHECK (merchant_item_discount_cents IS NULL OR merchant_item_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_item_discount_cents integer NULL
    CHECK (platform_item_discount_cents IS NULL OR platform_item_discount_cents >= 0),
  ADD COLUMN IF NOT EXISTS merchant_delivery_subsidy_cents integer NULL
    CHECK (merchant_delivery_subsidy_cents IS NULL OR merchant_delivery_subsidy_cents >= 0),
  ADD COLUMN IF NOT EXISTS platform_delivery_subsidy_cents integer NULL
    CHECK (platform_delivery_subsidy_cents IS NULL OR platform_delivery_subsidy_cents >= 0),
  ADD COLUMN IF NOT EXISTS store_charged_delivery_price_cents integer NULL
    CHECK (store_charged_delivery_price_cents IS NULL OR store_charged_delivery_price_cents >= 0),
  ADD COLUMN IF NOT EXISTS demonstrated_payout_cents integer NULL,
  ADD COLUMN IF NOT EXISTS confirmed_payout_cents integer NULL,
  ADD COLUMN IF NOT EXISTS financial_provenance jsonb NULL,
  ADD COLUMN IF NOT EXISTS settlement_batch_ref text NULL,
  ADD COLUMN IF NOT EXISTS settled_at timestamptz NULL;

-- ============================================================================
-- 3. Faturas/Extratos, Lotes Bancários, Lançamentos por Pedido e Auditoria Imutável
-- ============================================================================

-- 3A. Documentos / Faturas financeiras oficiais por período
CREATE TABLE IF NOT EXISTS public.marketplace_settlement_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  statement_ref text NOT NULL CHECK (char_length(btrim(statement_ref)) > 0),
  document_revision integer NOT NULL DEFAULT 1 CHECK (document_revision >= 1),
  source text NOT NULL CHECK (source IN ('official_financial_api', 'official_statement_import')),
  file_sha256 text NULL CHECK (file_sha256 IS NULL OR char_length(file_sha256) = 64),
  period_start date NULL,
  period_end date NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (char_length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
  gross_sales_cents integer NULL,
  total_fees_cents integer NULL,
  total_adjustments_cents integer NULL,
  expected_period_payout_cents integer NULL,
  status text NOT NULL DEFAULT 'imported' CHECK (
    status IN ('imported', 'partially_reconciled', 'reconciled', 'superseded')
  ),
  metadata_sanitized jsonb NULL,
  imported_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, provider, id),
  UNIQUE (tenant_id, store_id, provider, statement_ref, document_revision)
);

CREATE INDEX IF NOT EXISTS marketplace_settlement_statements_store_idx
  ON public.marketplace_settlement_statements (tenant_id, store_id, provider, period_start DESC, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_marketplace_settlement_statements_updated_at
  BEFORE UPDATE ON public.marketplace_settlement_statements
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3B. Lotes / Transferências bancárias (separados dos demonstrativos por pedido)
-- Coerência garantida por (tenant_id, store_id, provider, statement_id) e ON DELETE SET NULL (statement_id)
CREATE TABLE IF NOT EXISTS public.marketplace_payout_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  statement_id uuid NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  batch_ref text NOT NULL CHECK (char_length(btrim(batch_ref)) > 0),
  statement_ref text NULL,
  source text NOT NULL CHECK (source IN ('official_financial_api', 'official_statement_import')),
  gross_batch_cents integer NULL,
  adjustments_cents integer NULL,
  net_transfer_cents integer NOT NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (char_length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
  transfer_status text NOT NULL DEFAULT 'scheduled' CHECK (
    transfer_status IN ('scheduled', 'processing', 'transferred', 'failed', 'reversed')
  ),
  scheduled_at timestamptz NULL,
  transferred_at timestamptz NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  bank_reference_masked text NULL CHECK (bank_reference_masked IS NULL OR char_length(bank_reference_masked) <= 120),
  evidence_sanitized jsonb NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, statement_id)
    REFERENCES public.marketplace_settlement_statements(tenant_id, store_id, provider, id) ON DELETE SET NULL (statement_id),
  UNIQUE (tenant_id, store_id, id),
  UNIQUE (tenant_id, store_id, provider, id),
  UNIQUE (tenant_id, store_id, provider, batch_ref),
  CHECK (transfer_status <> 'transferred' OR transferred_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS marketplace_payout_batches_store_idx
  ON public.marketplace_payout_batches (tenant_id, store_id, provider, transferred_at DESC NULLS LAST, created_at DESC);

CREATE OR REPLACE TRIGGER trigger_marketplace_payout_batches_updated_at
  BEFORE UPDATE ON public.marketplace_payout_batches
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- 3C. Linhas individuais por pedido/componente (sem transferências bancárias)
--     `ON DELETE SET NULL (order_id)` preserva tenant/store/provider caso pedido opcional seja excluído;
--     `ON DELETE RESTRICT` protege faturas e lotes vinculados como evidência financeira.
CREATE TABLE IF NOT EXISTS public.marketplace_settlement_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NULL,
  statement_id uuid NULL,
  batch_id uuid NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  external_order_id text NOT NULL CHECK (char_length(btrim(external_order_id)) > 0),
  statement_ref text NOT NULL CHECK (char_length(btrim(statement_ref)) > 0),
  batch_ref text NULL,
  component_type text NOT NULL CHECK (
    component_type IN (
      'gross_sale',
      'merchant_item_discount',
      'platform_item_discount',
      'merchant_delivery_subsidy',
      'platform_delivery_subsidy',
      'commission',
      'logistics_cost',
      'payment_processing_fee',
      'service_fee',
      'adjustment',
      'refund',
      'demonstrated_payout',
      'confirmed_payout'
    )
  ),
  amount_cents integer NOT NULL,
  currency text NOT NULL DEFAULT 'BRL' CHECK (char_length(btrim(currency)) = 3 AND currency = upper(btrim(currency))),
  source text NOT NULL CHECK (
    source IN ('official_order_api', 'official_financial_api', 'official_statement_import')
  ),
  idempotency_hash text NOT NULL CHECK (char_length(idempotency_hash) = 64),
  document_revision integer NOT NULL DEFAULT 1 CHECK (document_revision >= 1),
  competence_at timestamptz NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  metadata_sanitized jsonb NULL,
  created_by_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, order_id)
    REFERENCES public.orders(tenant_id, store_id, external_provider, id) ON DELETE SET NULL (order_id),
  FOREIGN KEY (tenant_id, store_id, provider, statement_id)
    REFERENCES public.marketplace_settlement_statements(tenant_id, store_id, provider, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, batch_id)
    REFERENCES public.marketplace_payout_batches(tenant_id, store_id, provider, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, provider, statement_ref, idempotency_hash)
);

CREATE INDEX IF NOT EXISTS marketplace_settlement_entries_ext_order_idx
  ON public.marketplace_settlement_entries (tenant_id, store_id, provider, external_order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS marketplace_settlement_entries_order_idx
  ON public.marketplace_settlement_entries (tenant_id, store_id, order_id)
  WHERE order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS marketplace_settlement_entries_batch_idx
  ON public.marketplace_settlement_entries (tenant_id, store_id, batch_ref)
  WHERE batch_ref IS NOT NULL;

-- 3D. Trilha de auditoria efetivamente imutável das decisões de conciliação financeira
CREATE TABLE IF NOT EXISTS public.marketplace_financial_reconciliation_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('99food', 'ifood')),
  external_order_id text NOT NULL,
  component_name text NOT NULL,
  previous_value_cents integer NULL,
  new_value_cents integer NULL,
  previous_source text NULL,
  new_source text NOT NULL,
  statement_ref text NULL,
  batch_ref text NULL,
  decision text NOT NULL CHECK (
    decision IN (
      'applied',
      'corrected_official',
      'skipped_precedence',
      'skipped_unchanged',
      'rejected_unverified_source'
    )
  ),
  reason text NULL,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id)
    REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, provider, order_id)
    REFERENCES public.orders(tenant_id, store_id, external_provider, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS marketplace_fin_audits_order_idx
  ON public.marketplace_financial_reconciliation_audits (tenant_id, store_id, order_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_marketplace_financial_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'marketplace_financial_reconciliation_audits_is_immutable' USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_marketplace_financial_audit_mutation() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trigger_marketplace_financial_audit_immutable_row ON public.marketplace_financial_reconciliation_audits;
CREATE TRIGGER trigger_marketplace_financial_audit_immutable_row
  BEFORE UPDATE OR DELETE ON public.marketplace_financial_reconciliation_audits
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_marketplace_financial_audit_mutation();

DROP TRIGGER IF EXISTS trigger_marketplace_financial_audit_immutable_truncate ON public.marketplace_financial_reconciliation_audits;
CREATE TRIGGER trigger_marketplace_financial_audit_immutable_truncate
  BEFORE TRUNCATE ON public.marketplace_financial_reconciliation_audits
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_marketplace_financial_audit_mutation();

-- 3E. RLS + Revogação total de acesso direto pela Data API
ALTER TABLE public.marketplace_settlement_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_payout_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_settlement_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_financial_reconciliation_audits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.marketplace_settlement_statements,
  public.marketplace_payout_batches,
  public.marketplace_settlement_entries,
  public.marketplace_financial_reconciliation_audits
FROM PUBLIC, anon, authenticated, service_role;

GRANT ALL ON TABLE
  public.marketplace_settlement_statements,
  public.marketplace_payout_batches,
  public.marketplace_settlement_entries
TO service_role;

-- Auditoria é append-only exclusivamente via fluxo controlado (SECURITY DEFINER):
-- `service_role` possui apenas `SELECT`, sem INSERT/UPDATE/DELETE direto.
GRANT SELECT ON TABLE public.marketplace_financial_reconciliation_audits TO service_role;

-- ============================================================================
-- 4. RPC: import_external_marketplace_order (atualizada com novas colunas Fase 2A/2B)
--    Preserva assinatura, idempotência e proteção de pedidos históricos.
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
  v_platform_logistics integer := CASE WHEN NULLIF(p_payload->>'logisticsCostCents', '') IS NOT NULL THEN GREATEST((p_payload->>'logisticsCostCents')::integer, 0) ELSE NULL END;
  v_store_charged_delivery integer := CASE WHEN NULLIF(p_payload->>'storeChargedDeliveryPriceCents', '') IS NOT NULL THEN GREATEST((p_payload->>'storeChargedDeliveryPriceCents')::integer, 0) ELSE NULL END;
  v_merchant_item_discount integer := CASE WHEN NULLIF(p_payload->>'merchantItemDiscountCents', '') IS NOT NULL THEN GREATEST((p_payload->>'merchantItemDiscountCents')::integer, 0) ELSE NULL END;
  v_platform_item_discount integer := CASE WHEN NULLIF(p_payload->>'platformItemDiscountCents', '') IS NOT NULL THEN GREATEST((p_payload->>'platformItemDiscountCents')::integer, 0) ELSE NULL END;
  v_merchant_delivery_subsidy integer := CASE WHEN NULLIF(p_payload->>'merchantDeliverySubsidyCents', '') IS NOT NULL THEN GREATEST((p_payload->>'merchantDeliverySubsidyCents')::integer, 0) ELSE NULL END;
  v_platform_delivery_subsidy integer := CASE WHEN NULLIF(p_payload->>'platformDeliverySubsidyCents', '') IS NOT NULL THEN GREATEST((p_payload->>'platformDeliverySubsidyCents')::integer, 0) ELSE NULL END;
  v_expected_payout integer := CASE WHEN NULLIF(p_payload->>'expectedPayoutCents', '') IS NOT NULL THEN GREATEST((p_payload->>'expectedPayoutCents')::integer, 0) ELSE NULL END;
  v_confirmed_payout integer := CASE WHEN NULLIF(p_payload->>'confirmedPayoutCents', '') IS NOT NULL THEN (p_payload->>'confirmedPayoutCents')::integer ELSE NULL END;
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
  v_financial_provenance jsonb := CASE
    WHEN jsonb_typeof(p_payload->'financialProvenance') = 'object' THEN p_payload->'financialProvenance'
    WHEN jsonb_typeof(p_payload->'financialSnapshot'->'structuredBreakdown'->'components') = 'object'
      THEN p_payload->'financialSnapshot'->'structuredBreakdown'->'components'
    ELSE NULL
  END;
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

  v_discount := LEAST(v_discount, v_subtotal + v_delivery_fee);
  v_total := CASE
    WHEN NULLIF(p_payload->>'totalCents', '') IS NOT NULL
      THEN GREATEST((p_payload->>'totalCents')::integer, 0)
    ELSE GREATEST(v_subtotal + v_delivery_fee - v_discount, 0)
  END;

  v_platform_fee := COALESCE(v_platform_fee, v_platform_commission);
  v_platform_net := COALESCE(v_confirmed_payout, v_expected_payout);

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
    platform_logistics_cost_cents,
    store_charged_delivery_price_cents,
    merchant_item_discount_cents,
    platform_item_discount_cents,
    merchant_delivery_subsidy_cents,
    platform_delivery_subsidy_cents,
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
    financial_provenance,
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
    v_platform_logistics,
    v_store_charged_delivery,
    v_merchant_item_discount,
    v_platform_item_discount,
    v_merchant_delivery_subsidy,
    v_platform_delivery_subsidy,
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
    v_financial_provenance,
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
    platform_commission_cents,
    platform_logistics_cost_cents,
    store_charged_delivery_price_cents,
    merchant_item_discount_cents,
    platform_item_discount_cents,
    merchant_delivery_subsidy_cents,
    platform_delivery_subsidy_cents,
    expected_payout_cents,
    confirmed_payout_cents,
    external_payment_status,
    financial_snapshot,
    financial_provenance,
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
    v_platform_commission,
    v_platform_logistics,
    v_store_charged_delivery,
    v_merchant_item_discount,
    v_platform_item_discount,
    v_merchant_delivery_subsidy,
    v_platform_delivery_subsidy,
    v_expected_payout,
    v_confirmed_payout,
    v_ext_payment_status,
    v_financial_snapshot,
    v_financial_provenance,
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
-- 5. RPC dedicada: reconcile_external_order_financials
--    Atômica, idempotente, concorrente-segura, com comprovação estrita de
--    fatura/lote/provider/moeda e isolada de operação/estoque/caixa/notificações
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reconcile_external_order_financials(
  p_tenant_id uuid,
  p_store_id uuid,
  p_provider text,
  p_external_order_id text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_ext_order public.integration_external_orders%ROWTYPE;
  v_has_ext_order boolean := false;
  v_now timestamptz := now();

  v_default_source text := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'source', '')), ''), 'unknown');
  v_statement_ref text := NULLIF(btrim(COALESCE(p_payload->>'statementRef', '')), '');
  v_batch_ref text := NULLIF(btrim(COALESCE(p_payload->>'batchRef', '')), '');
  v_doc_revision integer := COALESCE((p_payload->>'documentRevision')::integer, 1);
  v_force_correction boolean := COALESCE((p_payload->>'forceCorrection')::boolean, false);
  v_currency text := upper(COALESCE(NULLIF(btrim(COALESCE(p_payload->>'currency', '')), ''), 'BRL'));
  v_captured_at timestamptz := COALESCE(NULLIF(btrim(COALESCE(p_payload->>'capturedAt', '')), '')::timestamptz, v_now);
  v_settled_at timestamptz := NULLIF(btrim(COALESCE(p_payload->>'settledAt', '')), '')::timestamptz;
  v_competence_at timestamptz;
  v_statement_id uuid := NULL;
  v_batch_id uuid := NULL;
  v_actor_id uuid := NULL;
  v_actor_raw text := NULLIF(btrim(COALESCE(p_payload->>'actorUserId', '')), '');
  v_effective_stmt_ref text;

  v_prov jsonb;
  v_prev_entry jsonb;
  v_applied_count integer := 0;
  v_skipped_count integer := 0;
  v_decisions jsonb := '{}'::jsonb;

  v_stmt_rec public.marketplace_settlement_statements%ROWTYPE;
  v_stmt_loaded boolean := false;
  v_batch_rec public.marketplace_payout_batches%ROWTYPE;
  v_batch_loaded boolean := false;
  v_comp_stmt_id uuid;
  v_comp_batch_id uuid;

  -- Estado financeiro mutável isolado
  v_platform_commission integer;
  v_platform_logistics integer;
  v_payment_processing_fee integer;
  v_platform_adjustments integer;
  v_merchant_item_discount integer;
  v_platform_item_discount integer;
  v_merchant_delivery_subsidy integer;
  v_platform_delivery_subsidy integer;
  v_store_charged_delivery integer;
  v_service_fee integer;
  v_demonstrated_payout integer;
  v_confirmed_payout integer;
  v_merchant_total_discount integer;
  v_platform_total_discount integer;
  v_next_fin_status text;
  v_next_settled_at timestamptz;
  v_next_batch_ref text;
  v_next_platform_fee integer;
  v_next_platform_net integer;
  v_next_snapshot jsonb;

  v_comp record;
  v_raw_val_text text;
  v_new_val integer;
  v_prev_val integer;
  v_new_source text;
  v_new_rank integer;
  v_prev_source text;
  v_prev_rank integer;
  v_prev_rev integer;
  v_prev_captured timestamptz;
  v_prev_stmt_ref text;
  v_native_field text;
  v_can_apply boolean;
  v_decision text;
  v_reason text;
  v_idem_hash text;
BEGIN
  IF p_tenant_id IS NULL
     OR p_store_id IS NULL
     OR p_provider NOT IN ('99food', 'ifood')
     OR NULLIF(btrim(COALESCE(p_external_order_id, '')), '') IS NULL
     OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'invalid_reconciliation_arguments' USING ERRCODE = 'P0001';
  END IF;

  IF v_default_source NOT IN (
    'official_order_api',
    'official_financial_api',
    'official_statement_import',
    'internally_calculated',
    'unknown'
  ) THEN
    RAISE EXCEPTION 'invalid_financial_source' USING ERRCODE = 'P0001';
  END IF;

  IF v_doc_revision < 1 THEN
    RAISE EXCEPTION 'invalid_document_revision' USING ERRCODE = 'P0001';
  END IF;

  IF char_length(v_currency) <> 3 THEN
    RAISE EXCEPTION 'invalid_currency' USING ERRCODE = 'P0001';
  END IF;

  IF v_actor_raw ~ '^[0-9a-fA-F-]{36}$' THEN
    v_actor_id := v_actor_raw::uuid;
  END IF;
  IF NULLIF(btrim(COALESCE(p_payload->>'statementId', '')), '') ~ '^[0-9a-fA-F-]{36}$' THEN
    v_statement_id := (p_payload->>'statementId')::uuid;
  END IF;
  IF NULLIF(btrim(COALESCE(p_payload->>'batchId', '')), '') ~ '^[0-9a-fA-F-]{36}$' THEN
    v_batch_id := (p_payload->>'batchId')::uuid;
  END IF;

  -- Lock transacional estrito por (tenant, store, provider, external_order_id)
  PERFORM pg_advisory_xact_lock(
    hashtext('fin_reconcile:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_provider || ':' || p_external_order_id)
  );

  SELECT * INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND external_provider = p_provider
    AND external_order_id = p_external_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_ext_order
  FROM public.integration_external_orders
  WHERE tenant_id = p_tenant_id
    AND store_id = p_store_id
    AND provider = p_provider
    AND external_order_id = p_external_order_id
  FOR UPDATE;
  v_has_ext_order := FOUND;

  -- Validação explícita de coerência entre pedido, fatura (statement) e lote (batch)
  IF v_statement_id IS NOT NULL THEN
    SELECT * INTO v_stmt_rec
    FROM public.marketplace_settlement_statements
    WHERE id = v_statement_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'statement_not_found_or_provider_mismatch' USING ERRCODE = 'P0002';
    END IF;
    v_stmt_loaded := true;
    IF v_statement_ref IS NOT NULL AND v_statement_ref <> v_stmt_rec.statement_ref THEN
      RAISE EXCEPTION 'statement_ref_mismatch' USING ERRCODE = 'P0001';
    END IF;
    v_statement_ref := v_stmt_rec.statement_ref;
  ELSIF v_statement_ref IS NOT NULL THEN
    SELECT * INTO v_stmt_rec
    FROM public.marketplace_settlement_statements
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider
      AND statement_ref = v_statement_ref
      AND document_revision = v_doc_revision;
    v_stmt_loaded := FOUND;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    SELECT * INTO v_batch_rec
    FROM public.marketplace_payout_batches
    WHERE id = v_batch_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'batch_not_found_or_provider_mismatch' USING ERRCODE = 'P0002';
    END IF;
    v_batch_loaded := true;
    IF v_batch_ref IS NOT NULL AND v_batch_ref <> v_batch_rec.batch_ref THEN
      RAISE EXCEPTION 'batch_ref_mismatch' USING ERRCODE = 'P0001';
    END IF;
    v_batch_ref := v_batch_rec.batch_ref;
  ELSIF v_batch_ref IS NOT NULL THEN
    SELECT * INTO v_batch_rec
    FROM public.marketplace_payout_batches
    WHERE tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND provider = p_provider
      AND batch_ref = v_batch_ref;
    v_batch_loaded := FOUND;
  END IF;

  v_competence_at := COALESCE(
    NULLIF(btrim(COALESCE(p_payload->>'competenceAt', '')), '')::timestamptz,
    v_order.created_at
  );

  v_prov := CASE
    WHEN jsonb_typeof(v_order.financial_provenance) = 'object' THEN v_order.financial_provenance
    ELSE '{}'::jsonb
  END;

  v_platform_commission := v_order.platform_commission_cents;
  v_platform_logistics := v_order.platform_logistics_cost_cents;
  v_payment_processing_fee := v_order.payment_processing_fee_cents;
  v_platform_adjustments := v_order.platform_adjustments_cents;
  v_merchant_item_discount := v_order.merchant_item_discount_cents;
  v_platform_item_discount := v_order.platform_item_discount_cents;
  v_merchant_delivery_subsidy := v_order.merchant_delivery_subsidy_cents;
  v_platform_delivery_subsidy := v_order.platform_delivery_subsidy_cents;
  v_store_charged_delivery := v_order.store_charged_delivery_price_cents;
  v_service_fee := v_order.service_fee_cents;
  v_demonstrated_payout := v_order.demonstrated_payout_cents;
  v_confirmed_payout := v_order.confirmed_payout_cents;
  v_merchant_total_discount := v_order.merchant_funded_discount_cents;
  v_platform_total_discount := v_order.platform_funded_discount_cents;
  v_effective_stmt_ref := COALESCE(v_statement_ref, 'order_api:' || p_external_order_id);

  FOR v_comp IN
    SELECT * FROM (VALUES
      ('platform_commission', 'platformCommissionCents', 'commission', false, 2, false, false),
      ('logistics_cost', 'logisticsCostCents', 'logistics_cost', false, 2, false, false),
      ('service_fee', 'serviceFeeCents', 'service_fee', false, 2, false, false),
      ('store_charged_delivery_price', 'storeChargedDeliveryPriceCents', NULL, false, 2, false, false),
      ('merchant_item_discount', 'merchantItemDiscountCents', 'merchant_item_discount', false, 2, false, false),
      ('platform_item_discount', 'platformItemDiscountCents', 'platform_item_discount', false, 1, false, false),
      ('merchant_delivery_subsidy', 'merchantDeliverySubsidyCents', 'merchant_delivery_subsidy', false, 2, false, false),
      ('platform_delivery_subsidy', 'platformDeliverySubsidyCents', 'platform_delivery_subsidy', false, 1, false, false),
      ('payment_processing_fee', 'paymentProcessingFeeCents', 'payment_processing_fee', false, 3, true, false),
      ('platform_adjustments', 'platformAdjustmentsCents', 'adjustment', true, 3, true, false),
      ('demonstrated_payout', 'demonstratedPayoutCents', 'demonstrated_payout', true, 3, true, false),
      ('confirmed_payout', 'confirmedPayoutCents', 'confirmed_payout', true, 3, true, true)
    ) AS t(comp_name, payload_key, entry_type, allow_negative, min_rank, requires_stmt_ref, requires_settlement_evidence)
  LOOP
    IF NOT (p_payload ? v_comp.payload_key) THEN
      CONTINUE;
    END IF;

    v_raw_val_text := NULLIF(btrim(COALESCE(p_payload->>v_comp.payload_key, '')), '');
    IF v_raw_val_text IS NULL THEN
      CONTINUE;
    END IF;

    IF v_raw_val_text !~ '^-?\d+$' THEN
      RAISE EXCEPTION 'invalid_integer_cents_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;
    v_new_val := v_raw_val_text::integer;
    IF NOT v_comp.allow_negative AND v_new_val < 0 THEN
      RAISE EXCEPTION 'negative_cents_not_allowed_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;

    v_new_source := COALESCE(
      NULLIF(btrim(COALESCE(p_payload->'componentSources'->>v_comp.comp_name, '')), ''),
      v_default_source
    );
    IF v_new_source NOT IN (
      'official_order_api',
      'official_financial_api',
      'official_statement_import',
      'internally_calculated',
      'unknown'
    ) THEN
      RAISE EXCEPTION 'invalid_component_source_for_%', v_comp.comp_name USING ERRCODE = 'P0001';
    END IF;

    v_new_rank := CASE v_new_source
      WHEN 'official_statement_import' THEN 3
      WHEN 'official_financial_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'internally_calculated' THEN 1
      ELSE 0
    END;

    v_native_field := NULLIF(
      btrim(COALESCE(p_payload->'componentNativeFields'->>v_comp.comp_name, '')),
      ''
    );

    v_prev_val := CASE v_comp.comp_name
      WHEN 'platform_commission' THEN v_platform_commission
      WHEN 'logistics_cost' THEN v_platform_logistics
      WHEN 'service_fee' THEN v_service_fee
      WHEN 'store_charged_delivery_price' THEN v_store_charged_delivery
      WHEN 'merchant_item_discount' THEN v_merchant_item_discount
      WHEN 'platform_item_discount' THEN v_platform_item_discount
      WHEN 'merchant_delivery_subsidy' THEN v_merchant_delivery_subsidy
      WHEN 'platform_delivery_subsidy' THEN v_platform_delivery_subsidy
      WHEN 'payment_processing_fee' THEN v_payment_processing_fee
      WHEN 'platform_adjustments' THEN v_platform_adjustments
      WHEN 'demonstrated_payout' THEN v_demonstrated_payout
      WHEN 'confirmed_payout' THEN v_confirmed_payout
      ELSE NULL
    END;

    v_prev_entry := CASE
      WHEN jsonb_typeof(v_prov->v_comp.comp_name) = 'object' THEN v_prov->v_comp.comp_name
      ELSE NULL
    END;

    v_prev_source := NULLIF(btrim(COALESCE(v_prev_entry->>'source', '')), '');
    IF v_prev_source IS NULL AND v_prev_val IS NOT NULL THEN
      IF v_comp.comp_name = 'confirmed_payout' AND COALESCE(v_order.financial_reconciliation_status, '') = 'settled' THEN
        v_prev_source := 'official_statement_import';
      ELSE
        v_prev_source := 'official_order_api';
      END IF;
    END IF;

    v_prev_rank := CASE COALESCE(v_prev_source, 'unknown')
      WHEN 'official_statement_import' THEN 3
      WHEN 'official_financial_api' THEN 3
      WHEN 'official_order_api' THEN 2
      WHEN 'internally_calculated' THEN 1
      ELSE 0
    END;
    v_prev_rev := COALESCE((v_prev_entry->>'documentRevision')::integer, 1);
    v_prev_captured := NULLIF(btrim(COALESCE(v_prev_entry->>'capturedAt', '')), '')::timestamptz;
    v_prev_stmt_ref := NULLIF(btrim(COALESCE(v_prev_entry->>'statementRef', '')), '');

    v_can_apply := true;
    v_decision := 'applied';
    v_reason := NULL;
    v_comp_stmt_id := CASE WHEN v_new_rank = 3 AND v_stmt_loaded THEN v_stmt_rec.id ELSE NULL END;
    v_comp_batch_id := CASE WHEN v_comp.requires_settlement_evidence AND v_batch_loaded THEN v_batch_rec.id ELSE NULL END;

    -- Regras estritas de precedência e prova documental persistida
    IF v_new_rank = 0 THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := 'unknown_source_cannot_write';
    ELSIF v_new_rank < v_comp.min_rank THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := 'insufficient_source_rank_for_component';
    ELSIF v_comp.requires_stmt_ref AND (
      v_statement_ref IS NULL
      OR NOT v_stmt_loaded
      OR v_stmt_rec.status = 'superseded'
      OR v_stmt_rec.source <> v_new_source
      OR v_stmt_rec.currency <> v_currency
      OR v_stmt_rec.document_revision <> v_doc_revision
    ) THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := CASE
        WHEN v_statement_ref IS NULL OR NOT v_stmt_loaded THEN 'unverified_settlement_statement_document'
        WHEN v_stmt_rec.status = 'superseded' THEN 'superseded_settlement_statement'
        WHEN v_stmt_rec.source <> v_new_source THEN 'statement_source_mismatch'
        WHEN v_stmt_rec.currency <> v_currency THEN 'statement_currency_mismatch'
        ELSE 'statement_revision_mismatch'
      END;
    ELSIF v_comp.requires_settlement_evidence AND (
      v_batch_ref IS NULL
      OR NOT v_batch_loaded
      OR v_batch_rec.transfer_status <> 'transferred'
      OR v_batch_rec.transferred_at IS NULL
      OR v_batch_rec.source <> v_new_source
      OR v_batch_rec.currency <> v_currency
      OR (v_batch_rec.statement_id IS NOT NULL AND v_batch_rec.statement_id <> v_stmt_rec.id)
      OR (v_batch_rec.statement_ref IS NOT NULL AND v_batch_rec.statement_ref <> v_stmt_rec.statement_ref)
      OR (v_settled_at IS NOT NULL AND v_settled_at <> v_batch_rec.transferred_at)
    ) THEN
      v_can_apply := false;
      v_decision := 'rejected_unverified_source';
      v_reason := CASE
        WHEN v_batch_ref IS NULL OR NOT v_batch_loaded THEN 'unverified_payout_batch'
        WHEN v_batch_rec.transfer_status <> 'transferred' OR v_batch_rec.transferred_at IS NULL THEN 'batch_transfer_not_confirmed'
        WHEN v_batch_rec.source <> v_new_source THEN 'batch_source_mismatch'
        WHEN v_batch_rec.currency <> v_currency THEN 'batch_currency_mismatch'
        WHEN (v_batch_rec.statement_id IS NOT NULL AND v_batch_rec.statement_id <> v_stmt_rec.id)
          OR (v_batch_rec.statement_ref IS NOT NULL AND v_batch_rec.statement_ref <> v_stmt_rec.statement_ref) THEN 'batch_statement_link_mismatch'
        ELSE 'batch_settled_at_mismatch'
      END;
    ELSIF v_prev_val IS NOT NULL AND v_new_rank < v_prev_rank THEN
      v_can_apply := false;
      v_decision := 'skipped_precedence';
      v_reason := 'existing_higher_precedence_source';
    ELSIF (v_confirmed_payout IS NOT NULL OR COALESCE(v_order.financial_reconciliation_status, '') = 'settled')
          AND v_new_rank < 3
          AND v_prev_val IS NOT NULL THEN
      v_can_apply := false;
      v_decision := 'skipped_precedence';
      v_reason := 'settled_order_requires_official_financial_document';
    ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 2 AND v_new_rank = 2 THEN
      IF v_prev_val IS NOT DISTINCT FROM v_new_val THEN
        v_can_apply := false;
        v_decision := 'skipped_unchanged';
        v_reason := 'unchanged_component_value';
      ELSIF v_prev_captured IS NOT NULL AND v_captured_at <= v_prev_captured THEN
        v_can_apply := false;
        v_decision := 'skipped_precedence';
        v_reason := 'stale_order_api_payload';
      ELSE
        v_decision := 'corrected_official';
        v_reason := 'newer_official_order_api_snapshot';
      END IF;
    ELSIF v_prev_val IS NOT NULL AND v_prev_rank = 3 AND v_new_rank = 3 THEN
      IF v_prev_val IS NOT DISTINCT FROM v_new_val
         AND v_effective_stmt_ref IS NOT DISTINCT FROM v_prev_stmt_ref THEN
        v_can_apply := false;
        v_decision := 'skipped_unchanged';
        v_reason := 'idempotent_same_document_value';
      ELSIF NOT (
        v_doc_revision > v_prev_rev
        OR (v_doc_revision = v_prev_rev AND v_prev_captured IS NOT NULL AND v_captured_at > v_prev_captured)
        OR (v_force_correction AND v_statement_ref IS DISTINCT FROM v_prev_stmt_ref)
      ) THEN
        v_can_apply := false;
        v_decision := 'skipped_precedence';
        v_reason := 'stale_or_non_superseding_official_document';
      ELSE
        v_decision := 'corrected_official';
        v_reason := 'official_document_revision_or_correction';
      END IF;
    ELSIF v_prev_val IS NOT DISTINCT FROM v_new_val AND v_new_rank <= v_prev_rank THEN
      v_can_apply := false;
      v_decision := 'skipped_unchanged';
      v_reason := 'unchanged_component_value';
    ELSIF v_prev_val IS NOT NULL AND v_new_rank > v_prev_rank THEN
      v_decision := 'corrected_official';
      v_reason := 'upgraded_by_higher_precedence_source';
    END IF;

    IF v_can_apply THEN
      IF v_comp.comp_name = 'platform_commission' THEN v_platform_commission := v_new_val;
      ELSIF v_comp.comp_name = 'logistics_cost' THEN v_platform_logistics := v_new_val;
      ELSIF v_comp.comp_name = 'service_fee' THEN v_service_fee := v_new_val;
      ELSIF v_comp.comp_name = 'store_charged_delivery_price' THEN v_store_charged_delivery := v_new_val;
      ELSIF v_comp.comp_name = 'merchant_item_discount' THEN v_merchant_item_discount := v_new_val;
      ELSIF v_comp.comp_name = 'platform_item_discount' THEN v_platform_item_discount := v_new_val;
      ELSIF v_comp.comp_name = 'merchant_delivery_subsidy' THEN v_merchant_delivery_subsidy := v_new_val;
      ELSIF v_comp.comp_name = 'platform_delivery_subsidy' THEN v_platform_delivery_subsidy := v_new_val;
      ELSIF v_comp.comp_name = 'payment_processing_fee' THEN v_payment_processing_fee := v_new_val;
      ELSIF v_comp.comp_name = 'platform_adjustments' THEN v_platform_adjustments := v_new_val;
      ELSIF v_comp.comp_name = 'demonstrated_payout' THEN v_demonstrated_payout := v_new_val;
      ELSIF v_comp.comp_name = 'confirmed_payout' THEN v_confirmed_payout := v_new_val;
      END IF;

      v_prov := jsonb_set(
        v_prov,
        ARRAY[v_comp.comp_name],
        jsonb_strip_nulls(
          jsonb_build_object(
            'valueCents', v_new_val,
            'source', v_new_source,
            'nativeField', v_native_field,
            'statementId', v_comp_stmt_id,
            'statementRef', v_statement_ref,
            'batchId', v_comp_batch_id,
            'batchRef', v_batch_ref,
            'documentRevision', v_doc_revision,
            'capturedAt', v_captured_at,
            'settledAt', CASE WHEN v_comp.comp_name = 'confirmed_payout' THEN v_batch_rec.transferred_at ELSE v_settled_at END,
            'updatedAt', v_now
          )
        ),
        true
      );

      IF v_comp.entry_type IS NOT NULL AND v_new_source IN ('official_order_api', 'official_financial_api', 'official_statement_import') THEN
        v_idem_hash := encode(
          pg_catalog.sha256(
            convert_to(
              p_tenant_id::text || '|' || p_store_id::text || '|' || p_provider || '|' ||
              p_external_order_id || '|' || v_effective_stmt_ref || '|' ||
              v_doc_revision::text || '|' || v_comp.entry_type || '|' || v_new_val::text,
              'UTF8'
            )
          ),
          'hex'
        );

        INSERT INTO public.marketplace_settlement_entries (
          tenant_id,
          store_id,
          order_id,
          statement_id,
          batch_id,
          provider,
          external_order_id,
          statement_ref,
          batch_ref,
          component_type,
          amount_cents,
          currency,
          source,
          idempotency_hash,
          document_revision,
          competence_at,
          captured_at,
          settled_at,
          metadata_sanitized,
          created_by_user_id
        ) VALUES (
          p_tenant_id,
          p_store_id,
          v_order.id,
          v_comp_stmt_id,
          v_comp_batch_id,
          p_provider,
          p_external_order_id,
          v_effective_stmt_ref,
          v_batch_ref,
          v_comp.entry_type,
          v_new_val,
          v_currency,
          v_new_source,
          v_idem_hash,
          v_doc_revision,
          v_competence_at,
          v_captured_at,
          CASE WHEN v_comp.comp_name = 'confirmed_payout' THEN v_batch_rec.transferred_at ELSE v_settled_at END,
          jsonb_strip_nulls(jsonb_build_object('nativeField', v_native_field, 'decision', v_decision)),
          v_actor_id
        )
        ON CONFLICT (tenant_id, store_id, provider, statement_ref, idempotency_hash) DO NOTHING;
      END IF;

      v_applied_count := v_applied_count + 1;
    ELSE
      v_skipped_count := v_skipped_count + 1;
    END IF;

    v_decisions := jsonb_set(v_decisions, ARRAY[v_comp.comp_name], to_jsonb(v_decision), true);

    IF v_decision <> 'skipped_unchanged' THEN
      INSERT INTO public.marketplace_financial_reconciliation_audits (
        tenant_id,
        store_id,
        order_id,
        provider,
        external_order_id,
        component_name,
        previous_value_cents,
        new_value_cents,
        previous_source,
        new_source,
        statement_ref,
        batch_ref,
        decision,
        reason,
        actor_user_id
      ) VALUES (
        p_tenant_id,
        p_store_id,
        v_order.id,
        p_provider,
        p_external_order_id,
        v_comp.comp_name,
        v_prev_val,
        v_new_val,
        v_prev_source,
        v_new_source,
        v_statement_ref,
        v_batch_ref,
        v_decision,
        v_reason,
        v_actor_id
      );
    END IF;
  END LOOP;

  -- Atualiza agregados de subsídio loja/plataforma apenas se ambos os splits oficiais existirem
  IF v_merchant_item_discount IS NOT NULL AND v_merchant_delivery_subsidy IS NOT NULL THEN
    v_merchant_total_discount := v_merchant_item_discount + v_merchant_delivery_subsidy;
  END IF;
  IF v_platform_item_discount IS NOT NULL AND v_platform_delivery_subsidy IS NOT NULL THEN
    v_platform_total_discount := v_platform_item_discount + v_platform_delivery_subsidy;
  END IF;

  IF (v_decisions->>'confirmed_payout') IN ('applied', 'corrected_official') AND v_confirmed_payout IS NOT NULL THEN
    v_next_settled_at := COALESCE(v_batch_rec.transferred_at, v_order.settled_at, v_now);
    v_next_batch_ref := COALESCE(v_batch_rec.batch_ref, v_order.settlement_batch_ref);
    v_next_fin_status := CASE
      WHEN COALESCE(v_order.external_payment_status, '') = 'refunded' THEN 'refunded'
      ELSE 'settled'
    END;
    v_next_platform_net := v_confirmed_payout;
  ELSIF v_confirmed_payout IS NOT NULL THEN
    v_next_settled_at := v_order.settled_at;
    v_next_batch_ref := v_order.settlement_batch_ref;
    v_next_fin_status := COALESCE(v_order.financial_reconciliation_status, 'settled');
    v_next_platform_net := v_confirmed_payout;
  ELSE
    v_next_settled_at := v_order.settled_at;
    v_next_batch_ref := v_order.settlement_batch_ref;
    -- Nunca rebaixa status já liquidado; repasse demonstrado mantém `pending_settlement` até liquidação bancária
    v_next_fin_status := COALESCE(v_order.financial_reconciliation_status, 'pending_settlement');
    v_next_platform_net := v_order.platform_net_cents;
  END IF;

  v_next_platform_fee := COALESCE(v_platform_commission, v_order.platform_fee_cents);

  v_next_snapshot := CASE
    WHEN jsonb_typeof(v_order.external_financial_snapshot) = 'object' THEN v_order.external_financial_snapshot
    ELSE '{}'::jsonb
  END;
  IF jsonb_typeof(p_payload->'financialSnapshotPatch') = 'object' THEN
    v_next_snapshot := v_next_snapshot || (p_payload->'financialSnapshotPatch');
  END IF;
  v_next_snapshot := v_next_snapshot || jsonb_strip_nulls(
    jsonb_build_object(
      'platformCommissionCents', v_platform_commission,
      'logisticsCostCents', v_platform_logistics,
      'paymentProcessingFeeCents', v_payment_processing_fee,
      'platformAdjustmentsCents', v_platform_adjustments,
      'demonstratedPayoutCents', v_demonstrated_payout,
      'confirmedPayoutCents', v_confirmed_payout,
      'settlementBatchRef', v_next_batch_ref,
      'settledAt', v_next_settled_at,
      'reconciliationStatus', v_next_fin_status,
      'lastFinancialReconciledAt', v_now
    )
  );

  -- Update estritamente financeiro (jamais toca operational_status, itens, totais comerciais, estoque ou caixa)
  UPDATE public.orders
  SET platform_commission_cents = v_platform_commission,
      platform_fee_cents = v_next_platform_fee,
      platform_logistics_cost_cents = v_platform_logistics,
      payment_processing_fee_cents = v_payment_processing_fee,
      platform_adjustments_cents = v_platform_adjustments,
      merchant_item_discount_cents = v_merchant_item_discount,
      platform_item_discount_cents = v_platform_item_discount,
      merchant_delivery_subsidy_cents = v_merchant_delivery_subsidy,
      platform_delivery_subsidy_cents = v_platform_delivery_subsidy,
      store_charged_delivery_price_cents = v_store_charged_delivery,
      service_fee_cents = v_service_fee,
      merchant_funded_discount_cents = v_merchant_total_discount,
      platform_funded_discount_cents = v_platform_total_discount,
      demonstrated_payout_cents = v_demonstrated_payout,
      confirmed_payout_cents = v_confirmed_payout,
      platform_net_cents = v_next_platform_net,
      settlement_batch_ref = v_next_batch_ref,
      settled_at = v_next_settled_at,
      financial_reconciliation_status = v_next_fin_status,
      financial_provenance = v_prov,
      external_financial_snapshot = v_next_snapshot,
      updated_at = v_now
  WHERE id = v_order.id
    AND tenant_id = p_tenant_id
    AND store_id = p_store_id;

  IF v_has_ext_order THEN
    UPDATE public.integration_external_orders
    SET platform_commission_cents = v_platform_commission,
        platform_fee_cents = COALESCE(v_ext_order.platform_fee_cents, v_platform_commission),
        platform_logistics_cost_cents = v_platform_logistics,
        payment_processing_fee_cents = v_payment_processing_fee,
        platform_adjustments_cents = v_platform_adjustments,
        merchant_item_discount_cents = v_merchant_item_discount,
        platform_item_discount_cents = v_platform_item_discount,
        merchant_delivery_subsidy_cents = v_merchant_delivery_subsidy,
        platform_delivery_subsidy_cents = v_platform_delivery_subsidy,
        store_charged_delivery_price_cents = v_store_charged_delivery,
        service_fee_cents = v_service_fee,
        platform_discount_cents = COALESCE(v_platform_total_discount, v_ext_order.platform_discount_cents),
        demonstrated_payout_cents = v_demonstrated_payout,
        confirmed_payout_cents = v_confirmed_payout,
        net_transfer_cents = v_next_platform_net,
        settlement_batch_ref = v_next_batch_ref,
        settled_at = v_next_settled_at,
        financial_provenance = v_prov,
        financial_snapshot = v_next_snapshot,
        updated_at = v_now
    WHERE id = v_ext_order.id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id;
  END IF;

  RETURN jsonb_build_object(
    'orderId', v_order.id,
    'externalOrderId', p_external_order_id,
    'provider', p_provider,
    'appliedCount', v_applied_count,
    'skippedCount', v_skipped_count,
    'financialReconciliationStatus', v_next_fin_status,
    'confirmedPayoutCents', v_confirmed_payout,
    'demonstratedPayoutCents', v_demonstrated_payout,
    'decisions', v_decisions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_external_order_financials(uuid, uuid, text, text, jsonb) TO service_role;

COMMIT;
