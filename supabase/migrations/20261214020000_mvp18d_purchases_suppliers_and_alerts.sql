-- ============================================================================
-- Migration 20261214020000: MVP-18D — Compras, Fornecedores, Reposição e Central de Notificações
-- Reutiliza InventoryModule (MVP-18A/B/C), FinanceModule (MVP-10.6/DRE) e NotificationsModule (MVP-10.3/16B/21A).
-- Aditiva, fail-closed, compatível com supabase_admin e ordem paralela das migrations da PR #75.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Apresentações com decomposição em embalagens internas (ex.: caixa 27 x 395 g)
-- ============================================================================
ALTER TABLE public.inventory_ingredient_presentations
  ADD COLUMN IF NOT EXISTS pack_count numeric(12,4) NULL CHECK (pack_count IS NULL OR pack_count > 0),
  ADD COLUMN IF NOT EXISTS pack_unit_amount numeric(20,6) NULL CHECK (pack_unit_amount IS NULL OR pack_unit_amount > 0),
  ADD COLUMN IF NOT EXISTS pack_unit text NULL CHECK (pack_unit IS NULL OR pack_unit IN ('g', 'kg', 'ml', 'l', 'unit'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inventory_ingredient_presentations'::regclass
      AND conname = 'inventory_presentations_pack_triple_chk'
  ) THEN
    ALTER TABLE public.inventory_ingredient_presentations
      ADD CONSTRAINT inventory_presentations_pack_triple_chk
      CHECK (
        (pack_count IS NULL AND pack_unit_amount IS NULL AND pack_unit IS NULL)
        OR (pack_count IS NOT NULL AND pack_unit_amount IS NOT NULL AND pack_unit IS NOT NULL)
      );
  END IF;
END $$;

-- ============================================================================
-- 2. Estoque desejado opcional por loja/item
-- ============================================================================
ALTER TABLE public.inventory_store_balances
  ADD COLUMN IF NOT EXISTS desired_qty_milli bigint NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inventory_store_balances'::regclass
      AND conname = 'inventory_store_balances_desired_range_chk'
  ) THEN
    ALTER TABLE public.inventory_store_balances
      ADD CONSTRAINT inventory_store_balances_desired_range_chk
      CHECK (desired_qty_milli IS NULL OR (desired_qty_milli > 0 AND desired_qty_milli <= 1000000000000000));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.inventory_store_balances'::regclass
      AND conname = 'inventory_store_balances_desired_gt_min_chk'
  ) THEN
    ALTER TABLE public.inventory_store_balances
      ADD CONSTRAINT inventory_store_balances_desired_gt_min_chk
      CHECK (desired_qty_milli IS NULL OR desired_qty_milli > min_qty_milli);
  END IF;
END $$;

-- ============================================================================
-- 3. Fornecedores (biblioteca compartilhada por tenant, histórico isolado por loja)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.inventory_suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  trade_name text NOT NULL CHECK (char_length(pg_catalog.btrim(trade_name)) BETWEEN 2 AND 160),
  legal_name text NULL CHECK (legal_name IS NULL OR char_length(pg_catalog.btrim(legal_name)) <= 200),
  tax_id text NULL CHECK (tax_id IS NULL OR char_length(pg_catalog.btrim(tax_id)) BETWEEN 11 AND 20),
  category text NULL CHECK (category IS NULL OR char_length(pg_catalog.btrim(category)) <= 80),
  phone text NULL CHECK (phone IS NULL OR char_length(pg_catalog.btrim(phone)) <= 32),
  whatsapp text NULL CHECK (whatsapp IS NULL OR char_length(pg_catalog.btrim(whatsapp)) <= 32),
  email text NULL CHECK (email IS NULL OR char_length(pg_catalog.btrim(email)) <= 160),
  address_text text NULL CHECK (address_text IS NULL OR char_length(address_text) <= 300),
  typical_lead_time_days integer NULL CHECK (typical_lead_time_days IS NULL OR typical_lead_time_days BETWEEN 0 AND 365),
  payment_terms text NULL CHECK (payment_terms IS NULL OR char_length(payment_terms) <= 240),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  active boolean NOT NULL DEFAULT true,
  archived_at timestamptz NULL,
  archived_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_suppliers_active_name_uidx
  ON public.inventory_suppliers (tenant_id, lower(pg_catalog.btrim(trade_name)))
  WHERE active = true;

CREATE INDEX IF NOT EXISTS inventory_suppliers_tenant_active_idx
  ON public.inventory_suppliers (tenant_id, active, trade_name);

-- ============================================================================
-- 4. Compras de estoque e itens com snapshots históricos imutáveis
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.inventory_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  supplier_id uuid NULL,
  supplier_name_snapshot text NULL CHECK (supplier_name_snapshot IS NULL OR char_length(pg_catalog.btrim(supplier_name_snapshot)) BETWEEN 1 AND 160),
  supplier_tax_id_snapshot text NULL,
  supplier_snapshot jsonb NULL,
  purchase_date date NOT NULL,
  document_ref text NULL CHECK (document_ref IS NULL OR char_length(document_ref) <= 120),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'corrected', 'canceled')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  items_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (items_subtotal_cents >= 0 AND items_subtotal_cents <= 100000000000),
  item_discounts_cents bigint NOT NULL DEFAULT 0 CHECK (item_discounts_cents >= 0),
  general_discount_cents bigint NOT NULL DEFAULT 0 CHECK (general_discount_cents >= 0),
  freight_cents bigint NOT NULL DEFAULT 0 CHECK (freight_cents >= 0),
  other_expenses_cents bigint NOT NULL DEFAULT 0 CHECK (other_expenses_cents >= 0),
  total_cost_cents bigint NOT NULL DEFAULT 0 CHECK (total_cost_cents >= 0 AND total_cost_cents <= 100000000000),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  financial_mode text NOT NULL DEFAULT 'inventory_only' CHECK (financial_mode IN ('inventory_only', 'payable_open', 'payable_paid')),
  payable_id uuid NULL,
  due_date date NULL,
  payment_method text NULL CHECK (payment_method IS NULL OR payment_method IN ('cash', 'pix', 'card', 'bank_transfer', 'boleto', 'other')),
  payment_proof_ref text NULL CHECK (payment_proof_ref IS NULL OR char_length(payment_proof_ref) <= 160),
  idempotency_key uuid NULL,
  request_hash text NULL,
  confirmed_at timestamptz NULL,
  confirmed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  canceled_at timestamptz NULL,
  canceled_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 300),
  corrected_at timestamptz NULL,
  corrected_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  correction_reason text NULL CHECK (correction_reason IS NULL OR char_length(correction_reason) <= 500),
  correction_snapshot jsonb NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES public.inventory_suppliers(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, store_id, payable_id) REFERENCES public.finance_payables(tenant_id, store_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, store_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS inventory_purchases_idempotency_uidx
  ON public.inventory_purchases (tenant_id, store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS inventory_purchases_payable_uidx
  ON public.inventory_purchases (tenant_id, store_id, payable_id)
  WHERE payable_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS inventory_purchases_store_status_date_idx
  ON public.inventory_purchases (tenant_id, store_id, status, purchase_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS inventory_purchases_supplier_store_idx
  ON public.inventory_purchases (tenant_id, supplier_id, store_id, purchase_date DESC)
  WHERE supplier_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.inventory_purchase_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  purchase_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  ingredient_name_snapshot text NOT NULL,
  reference_unit text NOT NULL CHECK (reference_unit IN ('g', 'kg', 'ml', 'l', 'unit')),
  presentation_id uuid NULL,
  presentation_snapshot jsonb NULL,
  input_quantity numeric(20,6) NOT NULL CHECK (input_quantity > 0),
  input_unit text NOT NULL CHECK (input_unit IN ('g', 'kg', 'ml', 'l', 'unit')),
  base_qty_milli bigint NOT NULL CHECK (base_qty_milli > 0 AND base_qty_milli <= 1000000000000000),
  pricing_mode text NOT NULL CHECK (pricing_mode IN ('unit_price', 'line_total')),
  entered_unit_price_cents numeric(24,6) NOT NULL CHECK (entered_unit_price_cents >= 0),
  gross_line_cents bigint NOT NULL CHECK (gross_line_cents >= 0),
  item_discount_cents bigint NOT NULL DEFAULT 0 CHECK (item_discount_cents >= 0 AND item_discount_cents <= gross_line_cents),
  net_supplier_cents bigint NOT NULL CHECK (net_supplier_cents >= 0),
  allocated_general_discount_cents bigint NOT NULL DEFAULT 0 CHECK (allocated_general_discount_cents >= 0),
  allocated_freight_cents bigint NOT NULL DEFAULT 0 CHECK (allocated_freight_cents >= 0),
  allocated_other_expenses_cents bigint NOT NULL DEFAULT 0 CHECK (allocated_other_expenses_cents >= 0),
  allocated_total_cost_cents bigint NOT NULL CHECK (allocated_total_cost_cents >= 0),
  effective_unit_cost_cents numeric(24,6) NOT NULL CHECK (effective_unit_cost_cents >= 0),
  effective_presentation_cost_cents numeric(24,6) NULL CHECK (effective_presentation_cost_cents IS NULL OR effective_presentation_cost_cents >= 0),
  movement_id uuid NULL,
  pre_balance_version bigint NULL,
  pre_qty_milli bigint NULL,
  pre_known_cost_qty_milli bigint NULL,
  pre_known_value_cents numeric(24,6) NULL,
  post_balance_version bigint NULL,
  negative_absorbed_qty_milli bigint NOT NULL DEFAULT 0 CHECK (negative_absorbed_qty_milli >= 0),
  negative_absorbed_value_cents numeric(24,6) NOT NULL DEFAULT 0 CHECK (negative_absorbed_value_cents >= 0),
  landed_known_qty_milli bigint NOT NULL DEFAULT 0 CHECK (landed_known_qty_milli >= 0),
  landed_known_value_cents numeric(24,6) NOT NULL DEFAULT 0 CHECK (landed_known_value_cents >= 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id, purchase_id) REFERENCES public.inventory_purchases(tenant_id, store_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, ingredient_id) REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, presentation_id) REFERENCES public.inventory_ingredient_presentations(tenant_id, id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, store_id, id)
);

CREATE INDEX IF NOT EXISTS inventory_purchase_items_purchase_idx
  ON public.inventory_purchase_items (tenant_id, store_id, purchase_id, sort_order);

CREATE INDEX IF NOT EXISTS inventory_purchase_items_ingredient_history_idx
  ON public.inventory_purchase_items (tenant_id, store_id, ingredient_id, created_at DESC);

-- ============================================================================
-- 5. Vínculo inequívoco Financeiro <-> Compras e proteção contra edição manual incompatível
-- ============================================================================
ALTER TABLE public.finance_payables
  ADD COLUMN IF NOT EXISTS purchase_id uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.finance_payables'::regclass
      AND conname = 'finance_payables_purchase_fk'
  ) THEN
    ALTER TABLE public.finance_payables
      ADD CONSTRAINT finance_payables_purchase_fk
      FOREIGN KEY (tenant_id, store_id, purchase_id)
      REFERENCES public.inventory_purchases(tenant_id, store_id, id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS finance_payables_purchase_uidx
  ON public.finance_payables (tenant_id, store_id, purchase_id)
  WHERE purchase_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.finance_payables_purchase_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('app.inventory_purchase_internal', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF OLD.purchase_id IS NOT NULL THEN
    IF NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
       OR NEW.category_id IS DISTINCT FROM OLD.category_id
       OR NEW.store_id IS DISTINCT FROM OLD.store_id
       OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
       OR NEW.purchase_id IS DISTINCT FROM OLD.purchase_id
       OR NEW.competence_date IS DISTINCT FROM OLD.competence_date
       OR NEW.status = 'canceled' THEN
      RAISE EXCEPTION 'payable_linked_to_purchase_immutable' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.purchase_id IS NOT NULL THEN
    RAISE EXCEPTION 'payable_purchase_link_internal_only' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS finance_payables_purchase_guard_trg ON public.finance_payables;
CREATE TRIGGER finance_payables_purchase_guard_trg
  BEFORE UPDATE ON public.finance_payables
  FOR EACH ROW EXECUTE FUNCTION public.finance_payables_purchase_guard();

-- ============================================================================
-- 6. Extensão de inventory_movements para compras e correções compensatórias
-- ============================================================================
ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS purchase_id uuid NULL,
  ADD COLUMN IF NOT EXISTS purchase_item_id uuid NULL;

ALTER TABLE public.inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_movement_type_chk;
ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_movement_type_chk CHECK (
    movement_type IN (
      'entry', 'adjustment', 'loss', 'manual_out', 'order_consumption', 'order_reversal',
      'opening', 'physical_count', 'valuation_correction',
      'production_consumption', 'production_output', 'production_correction',
      'purchase_entry', 'purchase_correction'
    )
  );

ALTER TABLE public.inventory_movements
  DROP CONSTRAINT IF EXISTS inventory_movements_source_chk;
ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_source_chk CHECK (
    source IS NULL OR source IN ('manual', 'order', 'opening', 'count', 'valuation', 'production', 'purchase')
  );

CREATE INDEX IF NOT EXISTS inventory_movements_purchase_idx
  ON public.inventory_movements (tenant_id, store_id, purchase_id)
  WHERE purchase_id IS NOT NULL;

-- Atualizar trigger de proteção de apresentações para considerar inventory_purchase_items e pack_*
CREATE OR REPLACE FUNCTION public.inventory_presentations_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_family text;
BEGIN
  SELECT unit_family INTO v_family
  FROM public.inventory_ingredients
  WHERE tenant_id = NEW.tenant_id AND id = NEW.ingredient_id;
  IF v_family IS NULL THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF public.inventory_unit_family(NEW.content_unit) <> v_family THEN
    RAISE EXCEPTION 'incompatible_unit_family' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.ingredient_id IS DISTINCT FROM OLD.ingredient_id THEN
      RAISE EXCEPTION 'presentation_scope_immutable' USING ERRCODE = 'P0001';
    END IF;
    IF (NEW.content_amount IS DISTINCT FROM OLD.content_amount
        OR NEW.content_unit IS DISTINCT FROM OLD.content_unit
        OR NEW.base_qty_milli IS DISTINCT FROM OLD.base_qty_milli
        OR NEW.pack_count IS DISTINCT FROM OLD.pack_count
        OR NEW.pack_unit_amount IS DISTINCT FROM OLD.pack_unit_amount
        OR NEW.pack_unit IS DISTINCT FROM OLD.pack_unit)
       AND (EXISTS (SELECT 1 FROM public.inventory_movements WHERE presentation_id = OLD.id)
            OR EXISTS (SELECT 1 FROM public.inventory_openings WHERE presentation_id = OLD.id)
            OR EXISTS (SELECT 1 FROM public.inventory_purchase_items WHERE presentation_id = OLD.id)) THEN
      RAISE EXCEPTION 'presentation_content_locked' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.active IS DISTINCT FROM OLD.active THEN
      NEW.archived_at := CASE WHEN NEW.active THEN NULL ELSE COALESCE(NEW.archived_at, now()) END;
    END IF;
    NEW.updated_at := now();
  ELSIF NEW.active = false AND NEW.archived_at IS NULL THEN
    NEW.archived_at := now();
  END IF;
  IF NEW.pack_count IS NOT NULL AND pg_catalog.current_setting('app.mvp18d_pres_v2', true) <> 'on' THEN
    IF public.inventory_unit_family(NEW.pack_unit) <> v_family THEN
      RAISE EXCEPTION 'incompatible_unit_family' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.base_qty_milli::numeric <> NEW.pack_count * NEW.pack_unit_amount * public.inventory_unit_factor_milli(NEW.pack_unit)::numeric THEN
      RAISE EXCEPTION 'invalid_pack_equivalence' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Garantir também que preparos produzidos internamente não aceitem entrada por purchase_entry
CREATE OR REPLACE FUNCTION public.inventory_prepared_manual_entry_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.movement_type IN ('entry', 'purchase_entry')
     AND EXISTS (SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id = NEW.tenant_id AND ingredient_id = NEW.ingredient_id) THEN
    RAISE EXCEPTION 'prepared_stock_requires_production_or_opening' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.movement_type <> 'order_reversal' AND EXISTS (
    SELECT 1 FROM public.inventory_preparation_stock_items i
    LEFT JOIN public.inventory_preparation_store_modes m
      ON m.tenant_id = i.tenant_id AND m.preparation_id = i.preparation_id AND m.store_id = NEW.store_id
    WHERE i.tenant_id = NEW.tenant_id AND i.ingredient_id = NEW.ingredient_id AND coalesce(m.mode, 'virtual') <> 'physical'
  ) THEN
    RAISE EXCEPTION 'preparation_physical_mode_required' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

-- Guards de fornecedores e compras
CREATE OR REPLACE FUNCTION public.inventory_suppliers_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM public.inventory_purchases WHERE tenant_id = OLD.tenant_id AND supplier_id = OLD.id) THEN
      RAISE EXCEPTION 'supplier_has_purchase_history' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'supplier_scope_immutable' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.active IS DISTINCT FROM OLD.active THEN
      NEW.archived_at := CASE WHEN NEW.active THEN NULL ELSE COALESCE(NEW.archived_at, now()) END;
    END IF;
    NEW.updated_at := now();
  ELSIF NEW.active = false AND NEW.archived_at IS NULL THEN
    NEW.archived_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_suppliers_guard_trg ON public.inventory_suppliers;
CREATE TRIGGER inventory_suppliers_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_suppliers
  FOR EACH ROW EXECUTE FUNCTION public.inventory_suppliers_guard();

CREATE OR REPLACE FUNCTION public.inventory_purchases_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
      RAISE EXCEPTION 'purchase_scope_immutable' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status IN ('corrected', 'canceled') THEN
      RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'confirmed' THEN
      IF NOT (NEW.status = 'corrected' AND pg_catalog.current_setting('app.inventory_purchase_internal', true) = 'on') THEN
        RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_purchases_guard_trg ON public.inventory_purchases;
CREATE TRIGGER inventory_purchases_guard_trg
  BEFORE UPDATE OR DELETE ON public.inventory_purchases
  FOR EACH ROW EXECUTE FUNCTION public.inventory_purchases_guard();

CREATE OR REPLACE FUNCTION public.inventory_purchase_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_purchase_status text;
  v_kind text;
  v_unit text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO v_purchase_status FROM public.inventory_purchases WHERE id = OLD.purchase_id;
    IF v_purchase_status <> 'draft' THEN
      RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;

  SELECT status INTO v_purchase_status
  FROM public.inventory_purchases
  WHERE tenant_id = NEW.tenant_id AND store_id = NEW.store_id AND id = NEW.purchase_id;
  IF v_purchase_status IS NULL THEN
    RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_purchase_status <> 'draft'
     AND NOT (TG_OP = 'UPDATE' AND pg_catalog.current_setting('app.inventory_purchase_internal', true) = 'on') THEN
    RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
  END IF;

  SELECT item_kind, unit INTO v_kind, v_unit
  FROM public.inventory_ingredients
  WHERE tenant_id = NEW.tenant_id AND id = NEW.ingredient_id;
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_kind = 'prepared' OR EXISTS (
    SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id = NEW.tenant_id AND ingredient_id = NEW.ingredient_id
  ) THEN
    RAISE EXCEPTION 'prepared_item_cannot_be_purchased' USING ERRCODE = 'P0001';
  END IF;
  IF public.inventory_unit_family(NEW.input_unit) <> public.inventory_unit_family(v_unit) THEN
    RAISE EXCEPTION 'incompatible_unit_family' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS inventory_purchase_items_guard_trg ON public.inventory_purchase_items;
CREATE TRIGGER inventory_purchase_items_guard_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_purchase_items
  FOR EACH ROW EXECUTE FUNCTION public.inventory_purchase_items_guard();

-- Patchear inventory_post_movement (preservando assinatura de 18 args) para aceitar contexto de compra no INSERT
DO $do$
DECLARE
  body text;
  original text;
BEGIN
  SELECT pg_get_functiondef('public.inventory_post_movement(uuid,uuid,uuid,text,bigint,text,numeric,uuid,uuid,text,bigint,text,uuid,numeric,uuid,uuid,boolean,bigint)'::regprocedure) INTO body;
  body := replace(body, chr(13), '');
  original := body;
  IF position('purchase_id, purchase_item_id' IN body) = 0 THEN
    body := replace(
      body,
      E'    source, balance_version\n  ) VALUES (',
      E'    source, balance_version, purchase_id, purchase_item_id\n  ) VALUES ('
    );
    body := replace(
      body,
      E'    p_source, v_ver\n  )\n  RETURNING * INTO v_mov;',
      E'    p_source, v_ver,\n    NULLIF(pg_catalog.current_setting(''app.mvp18d_purchase_id'', true), '''')::uuid,\n    NULLIF(pg_catalog.current_setting(''app.mvp18d_purchase_item_id'', true), '''')::uuid\n  )\n  RETURNING * INTO v_mov;'
    );
    IF body = original OR position('app.mvp18d_purchase_id' IN body) = 0 THEN
      RAISE EXCEPTION 'mvp18d_inventory_post_movement_patch_failed';
    END IF;
    EXECUTE body;
  END IF;
END
$do$;

-- ============================================================================
-- 7. RPCs de Apresentação com Embalagens Aninhadas, Estoque Desejado e Alocação
-- ============================================================================
CREATE OR REPLACE FUNCTION public.upsert_inventory_presentation_v2(
  p_tenant_id uuid,
  p_ingredient_id uuid,
  p_presentation_id uuid,
  p_name text,
  p_kind text,
  p_content_amount numeric,
  p_content_unit text,
  p_pack_count numeric,
  p_pack_unit_amount numeric,
  p_pack_unit text,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res jsonb;
  v_pres_id uuid;
  v_base bigint;
  v_pack_base numeric;
BEGIN
  PERFORM pg_catalog.set_config('app.mvp18d_pres_v2', 'on', true);
  v_res := public.upsert_inventory_presentation(
    p_tenant_id, p_ingredient_id, p_presentation_id, p_name, p_kind, p_content_amount, p_content_unit, p_actor
  );
  PERFORM pg_catalog.set_config('app.mvp18d_pres_v2', '', true);
  v_pres_id := (v_res->>'id')::uuid;
  v_base := (v_res->>'baseQtyMilli')::bigint;

  IF p_pack_count IS NOT NULL OR p_pack_unit_amount IS NOT NULL OR p_pack_unit IS NOT NULL THEN
    IF p_pack_count IS NULL OR p_pack_unit_amount IS NULL OR p_pack_unit IS NULL
       OR p_pack_count <= 0 OR p_pack_unit_amount <= 0 THEN
      RAISE EXCEPTION 'invalid_pack_equivalence' USING ERRCODE = 'P0001';
    END IF;
    v_pack_base := p_pack_count * p_pack_unit_amount * public.inventory_unit_factor_milli(p_pack_unit)::numeric;
    IF v_pack_base <> v_base::numeric THEN
      RAISE EXCEPTION 'invalid_pack_equivalence' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  UPDATE public.inventory_ingredient_presentations
  SET pack_count = p_pack_count,
      pack_unit_amount = p_pack_unit_amount,
      pack_unit = p_pack_unit
  WHERE tenant_id = p_tenant_id AND id = v_pres_id;

  RETURN v_res || pg_catalog.jsonb_build_object(
    'packCount', p_pack_count,
    'packUnitAmount', p_pack_unit_amount,
    'packUnit', p_pack_unit
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_inventory_store_thresholds(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_min_qty_milli bigint,
  p_desired_qty_milli bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ing public.inventory_ingredients%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
BEGIN
  IF p_min_qty_milli IS NULL OR p_min_qty_milli < 0 OR p_min_qty_milli > 1000000000000000 THEN
    RAISE EXCEPTION 'invalid_min_qty' USING ERRCODE = 'P0001';
  END IF;
  IF p_desired_qty_milli IS NOT NULL THEN
    IF p_desired_qty_milli <= 0 OR p_desired_qty_milli > 1000000000000000 OR p_desired_qty_milli <= p_min_qty_milli THEN
      RAISE EXCEPTION 'desired_qty_must_exceed_min' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  SELECT * INTO v_ing FROM public.inventory_ingredients WHERE tenant_id = p_tenant_id AND id = p_ingredient_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE tenant_id = p_tenant_id AND id = p_store_id AND status <> 'archived') THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli, desired_qty_milli)
  VALUES (p_tenant_id, p_store_id, p_ingredient_id, 0, p_min_qty_milli, p_desired_qty_milli)
  ON CONFLICT (store_id, ingredient_id) DO UPDATE
    SET min_qty_milli = EXCLUDED.min_qty_milli,
        desired_qty_milli = EXCLUDED.desired_qty_milli,
        updated_at = now()
  RETURNING * INTO v_bal;

  RETURN pg_catalog.jsonb_build_object(
    'ingredientId', p_ingredient_id,
    'minQtyMilli', v_bal.min_qty_milli,
    'desiredQtyMilli', v_bal.desired_qty_milli,
    'unit', v_ing.unit,
    'version', v_bal.version
  );
END;
$$;

-- Alocador determinístico por maior resto (com desempate determinístico por índice 1..N)
CREATE OR REPLACE FUNCTION public.inventory_allocate_amount(
  p_weights bigint[],
  p_amount bigint
) RETURNS bigint[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_n integer := COALESCE(pg_catalog.array_length(p_weights, 1), 0);
  v_total_weight numeric := 0;
  v_result bigint[];
  v_remainders numeric[];
  v_assigned bigint := 0;
  v_rem bigint;
  i integer;
  k integer;
  v_best_idx integer;
  v_best_rem numeric;
  v_floor_val bigint;
  v_exact numeric;
BEGIN
  IF v_n = 0 THEN
    RETURN ARRAY[]::bigint[];
  END IF;
  v_result := pg_catalog.array_fill(0::bigint, ARRAY[v_n]);
  v_remainders := pg_catalog.array_fill(0::numeric, ARRAY[v_n]);
  IF COALESCE(p_amount, 0) <= 0 THEN
    RETURN v_result;
  END IF;

  FOR i IN 1..v_n LOOP
    IF COALESCE(p_weights[i], 0) > 0 THEN
      v_total_weight := v_total_weight + p_weights[i]::numeric;
    END IF;
  END LOOP;

  IF v_total_weight <= 0 THEN
    -- Peso igual quando todos os pesos são zero (ex.: compra de subtotal zero com frete)
    FOR i IN 1..v_n LOOP
      v_exact := p_amount::numeric / v_n::numeric;
      v_floor_val := FLOOR(v_exact)::bigint;
      v_result[i] := v_floor_val;
      v_remainders[i] := v_exact - v_floor_val::numeric;
      v_assigned := v_assigned + v_floor_val;
    END LOOP;
  ELSE
    FOR i IN 1..v_n LOOP
      IF COALESCE(p_weights[i], 0) > 0 THEN
        v_exact := p_amount::numeric * p_weights[i]::numeric / v_total_weight;
        v_floor_val := FLOOR(v_exact)::bigint;
        v_result[i] := v_floor_val;
        v_remainders[i] := v_exact - v_floor_val::numeric;
        v_assigned := v_assigned + v_floor_val;
      ELSE
        v_result[i] := 0;
        v_remainders[i] := -1;
      END IF;
    END LOOP;
  END IF;

  v_rem := p_amount - v_assigned;
  FOR k IN 1..GREATEST(0, v_rem::integer) LOOP
    v_best_idx := NULL;
    v_best_rem := -2;
    FOR i IN 1..v_n LOOP
      IF v_remainders[i] > v_best_rem THEN
        v_best_rem := v_remainders[i];
        v_best_idx := i;
      END IF;
    END LOOP;
    IF v_best_idx IS NULL THEN EXIT; END IF;
    v_result[v_best_idx] := v_result[v_best_idx] + 1;
    v_remainders[v_best_idx] := -2;
  END LOOP;

  RETURN v_result;
END;
$$;

-- Helper para serializar compra + itens completos
CREATE OR REPLACE FUNCTION public.inventory_purchase_json(p_purchase_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'id', p.id,
    'tenantId', p.tenant_id,
    'storeId', p.store_id,
    'supplierId', p.supplier_id,
    'supplierName', p.supplier_name_snapshot,
    'supplierTaxId', p.supplier_tax_id_snapshot,
    'supplierSnapshot', p.supplier_snapshot,
    'purchaseDate', p.purchase_date,
    'documentRef', p.document_ref,
    'status', p.status,
    'revision', p.revision,
    'itemsSubtotalCents', p.items_subtotal_cents,
    'itemDiscountsCents', p.item_discounts_cents,
    'generalDiscountCents', p.general_discount_cents,
    'freightCents', p.freight_cents,
    'otherExpensesCents', p.other_expenses_cents,
    'totalCostCents', p.total_cost_cents,
    'notes', p.notes,
    'financialMode', p.financial_mode,
    'payableId', p.payable_id,
    'dueDate', p.due_date,
    'paymentMethod', p.payment_method,
    'paymentProofRef', p.payment_proof_ref,
    'confirmedAt', p.confirmed_at,
    'confirmedBy', p.confirmed_by,
    'canceledAt', p.canceled_at,
    'cancelReason', p.cancel_reason,
    'correctedAt', p.corrected_at,
    'correctionReason', p.correction_reason,
    'createdAt', p.created_at,
    'updatedAt', p.updated_at,
    'items', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', i.id,
        'ingredientId', i.ingredient_id,
        'ingredientName', i.ingredient_name_snapshot,
        'referenceUnit', i.reference_unit,
        'presentationId', i.presentation_id,
        'presentationSnapshot', i.presentation_snapshot,
        'inputQuantity', i.input_quantity,
        'inputUnit', i.input_unit,
        'baseQtyMilli', i.base_qty_milli,
        'pricingMode', i.pricing_mode,
        'enteredUnitPriceCents', i.entered_unit_price_cents,
        'grossLineCents', i.gross_line_cents,
        'itemDiscountCents', i.item_discount_cents,
        'netSupplierCents', i.net_supplier_cents,
        'allocatedGeneralDiscountCents', i.allocated_general_discount_cents,
        'allocatedFreightCents', i.allocated_freight_cents,
        'allocatedOtherExpensesCents', i.allocated_other_expenses_cents,
        'allocatedTotalCostCents', i.allocated_total_cost_cents,
        'effectiveUnitCostCents', i.effective_unit_cost_cents,
        'effectivePresentationCostCents', i.effective_presentation_cost_cents,
        'movementId', i.movement_id,
        'negativeAbsorbedQtyMilli', i.negative_absorbed_qty_milli,
        'negativeAbsorbedValueCents', i.negative_absorbed_value_cents,
        'landedKnownQtyMilli', i.landed_known_qty_milli,
        'landedKnownValueCents', i.landed_known_value_cents
      ) ORDER BY i.sort_order, i.id)
      FROM public.inventory_purchase_items i
      WHERE i.purchase_id = p.id
    ), '[]'::jsonb)
  )
  FROM public.inventory_purchases p
  WHERE p.id = p_purchase_id;
$$;

-- ============================================================================
-- 8. RPCs de Compras: Rascunho, Cancelamento de Rascunho, Confirmação Atômica e Correção
-- ============================================================================
CREATE OR REPLACE FUNCTION public.save_inventory_purchase_draft(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor uuid,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purchase_id uuid := NULLIF(p_payload->>'purchaseId', '')::uuid;
  v_expected_rev bigint := NULLIF(p_payload->>'expectedRevision', '')::bigint;
  v_supplier_id uuid := NULLIF(p_payload->>'supplierId', '')::uuid;
  v_supplier public.inventory_suppliers%ROWTYPE;
  v_sup_name text := NULLIF(pg_catalog.btrim(p_payload->>'supplierName'), '');
  v_sup_tax text := NULL;
  v_sup_snap jsonb := NULL;
  v_purchase_date date := (p_payload->>'purchaseDate')::date;
  v_document_ref text := NULLIF(pg_catalog.btrim(p_payload->>'documentRef'), '');
  v_notes text := NULLIF(pg_catalog.btrim(p_payload->>'notes'), '');
  v_general_disc bigint := COALESCE((p_payload->>'generalDiscountCents')::bigint, 0);
  v_freight bigint := COALESCE((p_payload->>'freightCents')::bigint, 0);
  v_other_exp bigint := COALESCE((p_payload->>'otherExpensesCents')::bigint, 0);
  v_fin_mode text := COALESCE(NULLIF(p_payload->>'financialMode', ''), 'inventory_only');
  v_due_date date := NULLIF(p_payload->>'dueDate', '')::date;
  v_pay_method text := NULLIF(p_payload->>'paymentMethod', '');
  v_pay_proof text := NULLIF(pg_catalog.btrim(p_payload->>'paymentProofRef'), '');
  v_items jsonb := p_payload->'items';
  v_existing public.inventory_purchases%ROWTYPE;
  v_n integer;
  v_idx integer := 0;
  v_it jsonb;
  v_ing public.inventory_ingredients%ROWTYPE;
  v_pres public.inventory_ingredient_presentations%ROWTYPE;
  v_pres_id uuid;
  v_pres_snap jsonb;
  v_input_qty numeric;
  v_input_unit text;
  v_base_qty bigint;
  v_pricing_mode text;
  v_gross bigint;
  v_item_disc bigint;
  v_net bigint;
  v_entered_unit numeric;
  v_weights bigint[] := ARRAY[]::bigint[];
  v_grosses bigint[] := ARRAY[]::bigint[];
  v_item_discs bigint[] := ARRAY[]::bigint[];
  v_nets bigint[] := ARRAY[]::bigint[];
  v_base_qtys bigint[] := ARRAY[]::bigint[];
  v_ing_ids uuid[] := ARRAY[]::uuid[];
  v_ing_names text[] := ARRAY[]::text[];
  v_ref_units text[] := ARRAY[]::text[];
  v_pres_ids uuid[] := ARRAY[]::uuid[];
  v_pres_snaps jsonb[] := ARRAY[]::jsonb[];
  v_in_qtys numeric[] := ARRAY[]::numeric[];
  v_in_units text[] := ARRAY[]::text[];
  v_p_modes text[] := ARRAY[]::text[];
  v_e_prices numeric[] := ARRAY[]::numeric[];
  v_alloc_disc bigint[];
  v_alloc_freight bigint[];
  v_alloc_other bigint[];
  v_subtotal bigint := 0;
  v_total_item_disc bigint := 0;
  v_total_net bigint := 0;
  v_final_total bigint := 0;
  v_item_total bigint;
  v_eff_unit numeric;
  v_eff_pres numeric;
  v_factor bigint;
  i integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE tenant_id = p_tenant_id AND id = p_store_id AND status <> 'archived') THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_purchase_date IS NULL THEN
    RAISE EXCEPTION 'invalid_purchase_date' USING ERRCODE = 'P0001';
  END IF;
  IF v_general_disc < 0 OR v_freight < 0 OR v_other_exp < 0 THEN
    RAISE EXCEPTION 'invalid_purchase_amounts' USING ERRCODE = 'P0001';
  END IF;
  IF v_fin_mode NOT IN ('inventory_only', 'payable_open', 'payable_paid') THEN
    RAISE EXCEPTION 'invalid_financial_mode' USING ERRCODE = 'P0001';
  END IF;
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' THEN
    RAISE EXCEPTION 'purchase_items_required' USING ERRCODE = 'P0001';
  END IF;
  v_n := jsonb_array_length(v_items);
  IF v_n < 1 OR v_n > 200 THEN
    RAISE EXCEPTION 'purchase_items_count_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF v_supplier_id IS NOT NULL THEN
    SELECT * INTO v_supplier FROM public.inventory_suppliers WHERE tenant_id = p_tenant_id AND id = v_supplier_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'supplier_not_found' USING ERRCODE = 'P0001';
    END IF;
    v_sup_name := v_supplier.trade_name;
    v_sup_tax := v_supplier.tax_id;
    v_sup_snap := pg_catalog.jsonb_build_object(
      'id', v_supplier.id,
      'tradeName', v_supplier.trade_name,
      'legalName', v_supplier.legal_name,
      'taxId', v_supplier.tax_id,
      'category', v_supplier.category,
      'phone', v_supplier.phone,
      'whatsapp', v_supplier.whatsapp,
      'email', v_supplier.email,
      'paymentTerms', v_supplier.payment_terms
    );
  END IF;

  IF v_purchase_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.inventory_purchases
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_purchase_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF v_existing.status <> 'draft' THEN
      RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
    END IF;
    IF v_expected_rev IS NOT NULL AND v_existing.revision <> v_expected_rev THEN
      RAISE EXCEPTION 'purchase_revision_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  FOR v_it IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    v_idx := v_idx + 1;
    SELECT * INTO v_ing FROM public.inventory_ingredients WHERE tenant_id = p_tenant_id AND id = (v_it->>'ingredientId')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF NOT v_ing.active THEN
      RAISE EXCEPTION 'ingredient_inactive' USING ERRCODE = 'P0001';
    END IF;
    IF v_ing.item_kind = 'prepared' OR EXISTS (
      SELECT 1 FROM public.inventory_preparation_stock_items WHERE tenant_id = p_tenant_id AND ingredient_id = v_ing.id
    ) THEN
      RAISE EXCEPTION 'prepared_item_cannot_be_purchased' USING ERRCODE = 'P0001';
    END IF;

    v_pres_id := NULLIF(v_it->>'presentationId', '')::uuid;
    v_input_qty := (v_it->>'quantity')::numeric;
    IF v_input_qty IS NULL OR v_input_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_purchase_quantity' USING ERRCODE = 'P0001';
    END IF;

    IF v_pres_id IS NOT NULL THEN
      SELECT * INTO v_pres FROM public.inventory_ingredient_presentations
      WHERE tenant_id = p_tenant_id AND ingredient_id = v_ing.id AND id = v_pres_id;
      IF NOT FOUND OR NOT v_pres.active THEN
        RAISE EXCEPTION 'presentation_not_found' USING ERRCODE = 'P0001';
      END IF;
      v_input_unit := v_pres.content_unit;
      IF (v_input_qty * v_pres.base_qty_milli::numeric) <> TRUNC(v_input_qty * v_pres.base_qty_milli::numeric) THEN
        RAISE EXCEPTION 'invalid_quantity_precision' USING ERRCODE = 'P0001';
      END IF;
      v_base_qty := (v_input_qty * v_pres.base_qty_milli::numeric)::bigint;
      v_pres_snap := pg_catalog.jsonb_build_object(
        'id', v_pres.id,
        'name', v_pres.name,
        'kind', v_pres.kind,
        'contentAmount', v_pres.content_amount,
        'contentUnit', v_pres.content_unit,
        'baseQtyMilli', v_pres.base_qty_milli,
        'packCount', v_pres.pack_count,
        'packUnitAmount', v_pres.pack_unit_amount,
        'packUnit', v_pres.pack_unit
      );
    ELSE
      v_input_unit := COALESCE(NULLIF(v_it->>'unit', ''), v_ing.unit);
      IF public.inventory_unit_family(v_input_unit) <> v_ing.unit_family THEN
        RAISE EXCEPTION 'incompatible_unit_family' USING ERRCODE = 'P0001';
      END IF;
      v_base_qty := public.inventory_presentation_base_qty(v_input_qty, v_input_unit);
      v_pres_snap := NULL;
    END IF;

    IF v_base_qty IS NULL OR v_base_qty <= 0 OR v_base_qty > 1000000000000000 THEN
      RAISE EXCEPTION 'inventory_quantity_out_of_range' USING ERRCODE = 'P0001';
    END IF;

    v_pricing_mode := COALESCE(NULLIF(v_it->>'pricingMode', ''), 'line_total');
    v_item_disc := COALESCE((v_it->>'itemDiscountCents')::bigint, 0);
    IF v_pricing_mode = 'unit_price' THEN
      v_entered_unit := COALESCE((v_it->>'unitPriceCents')::numeric, 0);
      IF v_entered_unit < 0 THEN RAISE EXCEPTION 'invalid_purchase_amounts' USING ERRCODE = 'P0001'; END IF;
      v_gross := ROUND(v_entered_unit * v_input_qty)::bigint;
    ELSIF v_pricing_mode = 'line_total' THEN
      v_gross := COALESCE((v_it->>'totalCents')::bigint, 0);
      IF v_gross < 0 THEN RAISE EXCEPTION 'invalid_purchase_amounts' USING ERRCODE = 'P0001'; END IF;
      v_entered_unit := ROUND(v_gross::numeric / v_input_qty, 6);
    ELSE
      RAISE EXCEPTION 'invalid_pricing_mode' USING ERRCODE = 'P0001';
    END IF;

    IF v_item_disc < 0 OR v_item_disc > v_gross THEN
      RAISE EXCEPTION 'invalid_purchase_amounts' USING ERRCODE = 'P0001';
    END IF;
    v_net := v_gross - v_item_disc;

    v_subtotal := v_subtotal + v_gross;
    v_total_item_disc := v_total_item_disc + v_item_disc;
    v_total_net := v_total_net + v_net;

    v_ing_ids := v_ing_ids || v_ing.id;
    v_ing_names := v_ing_names || v_ing.name;
    v_ref_units := v_ref_units || v_ing.unit;
    v_pres_ids := v_pres_ids || v_pres_id;
    v_pres_snaps := v_pres_snaps || v_pres_snap;
    v_in_qtys := v_in_qtys || v_input_qty;
    v_in_units := v_in_units || v_input_unit;
    v_base_qtys := v_base_qtys || v_base_qty;
    v_p_modes := v_p_modes || v_pricing_mode;
    v_e_prices := v_e_prices || v_entered_unit;
    v_grosses := v_grosses || v_gross;
    v_item_discs := v_item_discs || v_item_disc;
    v_nets := v_nets || v_net;
    v_weights := v_weights || v_net;
  END LOOP;

  IF v_general_disc > v_total_net THEN
    RAISE EXCEPTION 'general_discount_exceeds_subtotal' USING ERRCODE = 'P0001';
  END IF;

  v_final_total := v_total_net - v_general_disc + v_freight + v_other_exp;
  IF v_final_total < 0 OR v_final_total > 100000000000 THEN
    RAISE EXCEPTION 'invalid_purchase_amounts' USING ERRCODE = 'P0001';
  END IF;

  v_alloc_disc := public.inventory_allocate_amount(v_weights, v_general_disc);
  v_alloc_freight := public.inventory_allocate_amount(v_weights, v_freight);
  v_alloc_other := public.inventory_allocate_amount(v_weights, v_other_exp);

  PERFORM pg_catalog.set_config('app.inventory_purchase_internal', 'on', true);

  IF v_purchase_id IS NULL THEN
    INSERT INTO public.inventory_purchases (
      tenant_id, store_id, supplier_id, supplier_name_snapshot, supplier_tax_id_snapshot, supplier_snapshot,
      purchase_date, document_ref, status, revision, items_subtotal_cents, item_discounts_cents,
      general_discount_cents, freight_cents, other_expenses_cents, total_cost_cents, notes,
      financial_mode, due_date, payment_method, payment_proof_ref, created_by
    ) VALUES (
      p_tenant_id, p_store_id, v_supplier_id, v_sup_name, v_sup_tax, v_sup_snap,
      v_purchase_date, v_document_ref, 'draft', 1, v_subtotal, v_total_item_disc,
      v_general_disc, v_freight, v_other_exp, v_final_total, v_notes,
      v_fin_mode, v_due_date, v_pay_method, v_pay_proof, p_actor
    )
    RETURNING id INTO v_purchase_id;
  ELSE
    UPDATE public.inventory_purchases
    SET supplier_id = v_supplier_id,
        supplier_name_snapshot = v_sup_name,
        supplier_tax_id_snapshot = v_sup_tax,
        supplier_snapshot = v_sup_snap,
        purchase_date = v_purchase_date,
        document_ref = v_document_ref,
        revision = revision + 1,
        items_subtotal_cents = v_subtotal,
        item_discounts_cents = v_total_item_disc,
        general_discount_cents = v_general_disc,
        freight_cents = v_freight,
        other_expenses_cents = v_other_exp,
        total_cost_cents = v_final_total,
        notes = v_notes,
        financial_mode = v_fin_mode,
        due_date = v_due_date,
        payment_method = v_pay_method,
        payment_proof_ref = v_pay_proof
    WHERE id = v_purchase_id;

    DELETE FROM public.inventory_purchase_items WHERE purchase_id = v_purchase_id;
  END IF;

  FOR i IN 1..v_n LOOP
    v_item_total := v_nets[i] - v_alloc_disc[i] + v_alloc_freight[i] + v_alloc_other[i];
    v_factor := public.inventory_unit_factor_milli(v_ref_units[i]);
    v_eff_unit := ROUND(v_item_total::numeric * v_factor::numeric / v_base_qtys[i]::numeric, 6);
    IF v_pres_ids[i] IS NOT NULL THEN
      v_eff_pres := ROUND(v_item_total::numeric / v_in_qtys[i], 6);
    ELSE
      v_eff_pres := NULL;
    END IF;

    INSERT INTO public.inventory_purchase_items (
      tenant_id, store_id, purchase_id, ingredient_id, ingredient_name_snapshot, reference_unit,
      presentation_id, presentation_snapshot, input_quantity, input_unit, base_qty_milli,
      pricing_mode, entered_unit_price_cents, gross_line_cents, item_discount_cents, net_supplier_cents,
      allocated_general_discount_cents, allocated_freight_cents, allocated_other_expenses_cents,
      allocated_total_cost_cents, effective_unit_cost_cents, effective_presentation_cost_cents, sort_order
    ) VALUES (
      p_tenant_id, p_store_id, v_purchase_id, v_ing_ids[i], v_ing_names[i], v_ref_units[i],
      v_pres_ids[i], v_pres_snaps[i], v_in_qtys[i], v_in_units[i], v_base_qtys[i],
      v_p_modes[i], v_e_prices[i], v_grosses[i], v_item_discs[i], v_nets[i],
      v_alloc_disc[i], v_alloc_freight[i], v_alloc_other[i],
      v_item_total, v_eff_unit, v_eff_pres, i
    );
  END LOOP;

  RETURN public.inventory_purchase_json(v_purchase_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_inventory_purchase_draft(
  p_tenant_id uuid,
  p_store_id uuid,
  p_purchase_id uuid,
  p_actor uuid,
  p_reason text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_purchase public.inventory_purchases%ROWTYPE;
BEGIN
  SELECT * INTO v_purchase
  FROM public.inventory_purchases
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_purchase_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_purchase.status <> 'draft' THEN
    RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.inventory_purchases
  SET status = 'canceled',
      canceled_at = now(),
      canceled_by = p_actor,
      cancel_reason = COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'Rascunho cancelado'),
      revision = revision + 1
  WHERE id = p_purchase_id;

  RETURN public.inventory_purchase_json(p_purchase_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_inventory_purchase(
  p_tenant_id uuid,
  p_store_id uuid,
  p_purchase_id uuid,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb DEFAULT NULL,
  p_expected_revision bigint DEFAULT NULL,
  p_allow_finance_posting boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req jsonb;
  v_purchase public.inventory_purchases%ROWTYPE;
  v_existing_idem public.inventory_purchases%ROWTYPE;
  v_item record;
  v_bal_before public.inventory_store_balances%ROWTYPE;
  v_mov jsonb;
  v_mov_id uuid;
  v_post_ver bigint;
  v_cov_qty bigint;
  v_val_moved numeric;
  v_abs_qty bigint;
  v_abs_val numeric;
  v_ing_id uuid;
  v_ing_active boolean;
  v_ing_kind text;
  v_sup_active boolean;
  v_pres_active boolean;
  v_payable_id uuid := NULL;
  v_cat_id uuid;
  v_desc text;
  v_due date;
  v_settle_hash text;
  v_settle_key uuid;
  v_draft jsonb;
  v_res jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(pg_catalog.btrim(p_request_hash), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_required' USING ERRCODE = 'P0001';
  END IF;

  -- Idempotência global de operação de confirmação
  v_req := public.inventory_request_begin(p_tenant_id, p_store_id, 'confirm_purchase', p_idempotency_key, p_request_hash, p_actor);
  IF v_req IS NOT NULL THEN
    RETURN v_req;
  END IF;

  SELECT * INTO v_existing_idem
  FROM public.inventory_purchases
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing_idem.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN public.inventory_purchase_json(v_existing_idem.id) || pg_catalog.jsonb_build_object('replayed', true);
  END IF;

  IF p_purchase_id IS NULL THEN
    IF p_payload IS NULL THEN
      RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF COALESCE(p_payload->>'financialMode', 'inventory_only') IN ('payable_open', 'payable_paid')
       AND NOT COALESCE(p_allow_finance_posting, false) THEN
      RAISE EXCEPTION 'finance_posting_unauthorized' USING ERRCODE = 'P0001';
    END IF;
    v_draft := public.save_inventory_purchase_draft(p_tenant_id, p_store_id, p_actor, p_payload);
    p_purchase_id := (v_draft->>'id')::uuid;
  ELSE
    SELECT * INTO v_purchase
    FROM public.inventory_purchases
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_purchase_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF v_purchase.status <> 'draft' THEN
      RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
    END IF;
    IF p_expected_revision IS NULL THEN
      RAISE EXCEPTION 'purchase_revision_required' USING ERRCODE = 'P0001';
    END IF;
    IF v_purchase.revision <> p_expected_revision THEN
      RAISE EXCEPTION 'purchase_revision_conflict' USING ERRCODE = 'P0001';
    END IF;
    IF p_payload IS NOT NULL THEN
      IF COALESCE(p_payload->>'financialMode', 'inventory_only') IN ('payable_open', 'payable_paid')
         AND NOT COALESCE(p_allow_finance_posting, false) THEN
        RAISE EXCEPTION 'finance_posting_unauthorized' USING ERRCODE = 'P0001';
      END IF;
      v_draft := public.save_inventory_purchase_draft(
        p_tenant_id, p_store_id, p_actor,
        p_payload || pg_catalog.jsonb_build_object('purchaseId', p_purchase_id, 'expectedRevision', p_expected_revision)
      );
    END IF;
  END IF;

  SELECT * INTO v_purchase
  FROM public.inventory_purchases
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_purchase_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_purchase.status <> 'draft' THEN
    RAISE EXCEPTION 'purchase_immutable_after_confirmation' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.inventory_purchase_items WHERE purchase_id = p_purchase_id) THEN
    RAISE EXCEPTION 'purchase_items_required' USING ERRCODE = 'P0001';
  END IF;

  -- Vincula autorização financeira ao modo efetivo sob lock do rascunho
  IF v_purchase.financial_mode IN ('payable_open', 'payable_paid') THEN
    IF NOT COALESCE(p_allow_finance_posting, false) THEN
      RAISE EXCEPTION 'finance_posting_unauthorized' USING ERRCODE = 'P0001';
    END IF;
    IF v_purchase.total_cost_cents <= 0 OR v_purchase.total_cost_cents > 1000000000 THEN
      RAISE EXCEPTION 'invalid_payable_amount_for_purchase' USING ERRCODE = 'P0001';
    END IF;
    IF v_purchase.financial_mode = 'payable_paid' AND v_purchase.payment_method IS NULL THEN
      RAISE EXCEPTION 'payment_method_required' USING ERRCODE = 'P0001';
    END IF;
    IF p_actor IS NULL THEN
      RAISE EXCEPTION 'actor_required' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Revalidação sob lock compartilhado (FOR SHARE) em ordem determinística para impedir arquivamento concorrente
  IF v_purchase.supplier_id IS NOT NULL THEN
    SELECT active INTO v_sup_active
    FROM public.inventory_suppliers
    WHERE tenant_id = p_tenant_id AND id = v_purchase.supplier_id
    FOR SHARE;
    IF NOT FOUND OR NOT COALESCE(v_sup_active, false) THEN
      RAISE EXCEPTION 'supplier_not_found' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  FOR v_item IN
    SELECT * FROM public.inventory_purchase_items
    WHERE purchase_id = p_purchase_id
    ORDER BY ingredient_id ASC, presentation_id ASC NULLS LAST, id ASC
  LOOP
    SELECT active, item_kind INTO v_ing_active, v_ing_kind
    FROM public.inventory_ingredients
    WHERE tenant_id = p_tenant_id AND id = v_item.ingredient_id
    FOR SHARE;
    IF NOT FOUND OR NOT COALESCE(v_ing_active, false) THEN
      RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF v_ing_kind = 'prepared' THEN
      RAISE EXCEPTION 'prepared_item_cannot_be_purchased' USING ERRCODE = 'P0001';
    END IF;
    IF v_item.presentation_id IS NOT NULL THEN
      SELECT active INTO v_pres_active
      FROM public.inventory_ingredient_presentations
      WHERE tenant_id = p_tenant_id AND ingredient_id = v_item.ingredient_id AND id = v_item.presentation_id
      FOR SHARE;
      IF NOT FOUND OR NOT COALESCE(v_pres_active, false) THEN
        RAISE EXCEPTION 'presentation_not_found' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('app.inventory_purchase_internal', 'on', true);

  -- Garante e adquire locks dos saldos em ordem determinística de ingredient_id
  FOR v_ing_id IN
    SELECT DISTINCT ingredient_id
    FROM public.inventory_purchase_items
    WHERE purchase_id = p_purchase_id
    ORDER BY ingredient_id ASC
  LOOP
    INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
    VALUES (p_tenant_id, p_store_id, v_ing_id, 0, 0)
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;

    PERFORM 1 FROM public.inventory_store_balances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = v_ing_id
    FOR UPDATE;
  END LOOP;

  -- Registra entradas transacionais no estoque existente preservando absorção de negativo
  FOR v_item IN
    SELECT * FROM public.inventory_purchase_items
    WHERE purchase_id = p_purchase_id
    ORDER BY sort_order ASC, id ASC
  LOOP
    SELECT * INTO v_bal_before
    FROM public.inventory_store_balances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = v_item.ingredient_id;

    PERFORM pg_catalog.set_config('app.mvp18d_purchase_id', p_purchase_id::text, true);
    PERFORM pg_catalog.set_config('app.mvp18d_purchase_item_id', v_item.id::text, true);

    v_mov := public.inventory_post_movement(
      p_tenant_id, p_store_id, v_item.ingredient_id,
      'purchase_entry', v_item.base_qty_milli,
      COALESCE('Compra recebida' || COALESCE(' · ' || v_purchase.document_ref, ''), 'Compra recebida'),
      v_item.allocated_total_cost_cents::numeric, p_actor,
      NULL, NULL, NULL,
      'purchase', v_item.presentation_id, v_item.input_quantity,
      NULL, NULL, false, NULL
    );

    PERFORM pg_catalog.set_config('app.mvp18d_purchase_id', '', true);
    PERFORM pg_catalog.set_config('app.mvp18d_purchase_item_id', '', true);

    v_mov_id := (v_mov->>'movementId')::uuid;
    SELECT covered_qty_milli, COALESCE(value_delta_cents, 0), balance_version
    INTO v_cov_qty, v_val_moved, v_post_ver
    FROM public.inventory_movements
    WHERE id = v_mov_id;
    v_cov_qty := COALESCE(v_cov_qty, 0);
    v_abs_qty := GREATEST(0, v_item.base_qty_milli - v_cov_qty);
    v_abs_val := GREATEST(0, v_item.allocated_total_cost_cents::numeric - v_val_moved);

    UPDATE public.inventory_purchase_items
    SET movement_id = v_mov_id,
        pre_balance_version = v_bal_before.version,
        pre_qty_milli = v_bal_before.current_qty_milli,
        pre_known_cost_qty_milli = v_bal_before.known_cost_qty_milli,
        pre_known_value_cents = v_bal_before.known_value_cents,
        post_balance_version = v_post_ver,
        negative_absorbed_qty_milli = v_abs_qty,
        negative_absorbed_value_cents = v_abs_val,
        landed_known_qty_milli = v_cov_qty,
        landed_known_value_cents = v_val_moved
    WHERE id = v_item.id;
  END LOOP;

  -- Integração financeira opcional na mesma transação
  IF v_purchase.financial_mode IN ('payable_open', 'payable_paid') THEN
    PERFORM public.ensure_default_finance_categories(p_tenant_id);
    SELECT id INTO v_cat_id
    FROM public.finance_categories
    WHERE tenant_id = p_tenant_id AND code = 'inventory_purchase' AND active = true
    LIMIT 1;
    IF v_cat_id IS NULL THEN
      RAISE EXCEPTION 'finance_inventory_purchase_category_missing' USING ERRCODE = 'P0001';
    END IF;

    v_due := COALESCE(v_purchase.due_date, v_purchase.purchase_date);
    v_desc := 'Compra de estoque' ||
      CASE WHEN v_purchase.document_ref IS NOT NULL THEN ' · Doc ' || v_purchase.document_ref ELSE '' END;

    INSERT INTO public.finance_payables (
      tenant_id, store_id, category_id, supplier_name, description,
      amount_cents, paid_amount_cents, competence_date, due_date,
      payment_method, status, document_ref, notes,
      created_by_user_id, purchase_id
    ) VALUES (
      p_tenant_id, p_store_id, v_cat_id,
      COALESCE(v_purchase.supplier_name_snapshot, 'Compra avulsa de estoque'),
      pg_catalog.left(v_desc, 300),
      v_purchase.total_cost_cents::integer, 0,
      v_purchase.purchase_date, v_due,
      CASE WHEN v_purchase.financial_mode = 'payable_paid' THEN v_purchase.payment_method ELSE NULL END,
      'open', v_purchase.document_ref, v_purchase.notes,
      p_actor, p_purchase_id
    )
    RETURNING id INTO v_payable_id;

    INSERT INTO public.finance_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'payable', v_payable_id, 'create_from_purchase', p_actor,
      pg_catalog.jsonb_build_object(
        'purchaseId', p_purchase_id,
        'amountCents', v_purchase.total_cost_cents,
        'financialMode', v_purchase.financial_mode
      )
    );

    IF v_purchase.financial_mode = 'payable_paid' THEN
      v_settle_key := p_idempotency_key;
      v_settle_hash := pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_payable_id::text || ':' || v_purchase.total_cost_cents::text || ':' || v_purchase.payment_method, 'UTF8')),
        'hex'
      );
      PERFORM public.settle_finance_payable(
        p_tenant_id, p_store_id, v_payable_id,
        v_purchase.total_cost_cents::integer, v_purchase.payment_method,
        now(), v_purchase.payment_proof_ref,
        'Quitação registrada na confirmação da compra',
        p_actor, v_settle_key, v_settle_hash
      );
    END IF;
  END IF;

  UPDATE public.inventory_purchases
  SET status = 'confirmed',
      payable_id = v_payable_id,
      confirmed_at = now(),
      confirmed_by = p_actor,
      idempotency_key = p_idempotency_key,
      request_hash = p_request_hash,
      revision = revision + 1
  WHERE id = p_purchase_id;

  v_res := public.inventory_purchase_json(p_purchase_id) || pg_catalog.jsonb_build_object('replayed', false);
  PERFORM public.inventory_request_finish(p_tenant_id, 'confirm_purchase', p_idempotency_key, v_res);
  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.correct_inventory_purchase(
  p_tenant_id uuid,
  p_store_id uuid,
  p_purchase_id uuid,
  p_actor uuid,
  p_reason text,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req jsonb;
  v_purchase public.inventory_purchases%ROWTYPE;
  v_payable public.finance_payables%ROWTYPE;
  v_item record;
  v_ing_id uuid;
  v_expected_ver bigint;
  v_total_qty_for_ing bigint;
  v_mov public.inventory_movements%ROWTYPE;
  v_comp_mov public.inventory_movements%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_target_qty bigint;
  v_target_known bigint;
  v_target_val numeric(24,6);
  v_removed_val numeric(24,6);
  v_removed_known bigint;
  v_cost_status text;
  v_unit_cents bigint;
  v_total_cents bigint;
  v_factor bigint;
  v_new_ver bigint;
  v_comps jsonb := '[]'::jsonb;
  v_res jsonb;
BEGIN
  IF p_idempotency_key IS NULL OR NULLIF(pg_catalog.btrim(p_request_hash), '') IS NULL THEN
    RAISE EXCEPTION 'idempotency_required' USING ERRCODE = 'P0001';
  END IF;
  IF char_length(pg_catalog.btrim(COALESCE(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = 'P0001';
  END IF;

  v_req := public.inventory_request_begin(p_tenant_id, p_store_id, 'correct_purchase', p_idempotency_key, p_request_hash, p_actor);
  IF v_req IS NOT NULL THEN
    RETURN v_req;
  END IF;

  SELECT * INTO v_purchase
  FROM public.inventory_purchases
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_purchase_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'purchase_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_purchase.status <> 'confirmed' THEN
    RAISE EXCEPTION 'purchase_not_correctable_status' USING ERRCODE = 'P0001';
  END IF;

  -- Lock financeira se houver conta a pagar vinculada
  IF v_purchase.payable_id IS NOT NULL THEN
    SELECT * INTO v_payable
    FROM public.finance_payables
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = v_purchase.payable_id
    FOR UPDATE;
    IF FOUND THEN
      IF v_payable.paid_amount_cents > 0 OR EXISTS (
        SELECT 1 FROM public.finance_payable_settlements WHERE payable_id = v_payable.id
      ) THEN
        RAISE EXCEPTION 'purchase_correction_blocked_financial_settlement' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;

  -- Lock e validação estrita por insumo (suporta múltiplas linhas do mesmo insumo em cadeia contígua)
  FOR v_ing_id IN
    SELECT DISTINCT ingredient_id
    FROM public.inventory_purchase_items
    WHERE purchase_id = p_purchase_id
    ORDER BY ingredient_id ASC
  LOOP
    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = v_ing_id
    FOR UPDATE;

    IF v_bal.id IS NULL THEN
      RAISE EXCEPTION 'purchase_correction_blocked_movement_conflict' USING ERRCODE = 'P0001';
    END IF;

    v_expected_ver := v_bal.version;
    v_total_qty_for_ing := 0;

    FOR v_item IN
      SELECT * FROM public.inventory_purchase_items
      WHERE purchase_id = p_purchase_id AND ingredient_id = v_ing_id
      ORDER BY sort_order DESC, id DESC
    LOOP
      SELECT * INTO v_mov FROM public.inventory_movements WHERE id = v_item.movement_id;
      IF v_mov.id IS NULL
         OR v_item.pre_balance_version IS NULL
         OR v_item.post_balance_version IS NULL
         OR v_item.pre_qty_milli IS NULL
         OR v_item.pre_known_cost_qty_milli IS NULL
         OR v_item.pre_known_value_cents IS NULL THEN
        RAISE EXCEPTION 'purchase_correction_blocked_movement_conflict' USING ERRCODE = 'P0001';
      END IF;

      IF v_item.pre_qty_milli < 0 OR v_mov.qty_before_milli < 0 THEN
        RAISE EXCEPTION 'purchase_correction_blocked_movement_conflict' USING ERRCODE = 'P0001';
      END IF;

      IF v_item.post_balance_version <> v_expected_ver THEN
        RAISE EXCEPTION 'purchase_correction_blocked_after_movement' USING ERRCODE = 'P0001';
      END IF;

      v_expected_ver := v_item.pre_balance_version;
      v_total_qty_for_ing := v_total_qty_for_ing + v_item.base_qty_milli;
    END LOOP;

    IF v_bal.current_qty_milli < v_total_qty_for_ing THEN
      RAISE EXCEPTION 'purchase_correction_blocked_insufficient_balance' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('app.inventory_purchase_internal', 'on', true);

  -- Recomposição exata da quantidade física e valorização em ordem inversa de confirmação
  FOR v_item IN
    SELECT * FROM public.inventory_purchase_items
    WHERE purchase_id = p_purchase_id
    ORDER BY sort_order DESC, id DESC
  LOOP
    SELECT * INTO v_mov FROM public.inventory_movements WHERE id = v_item.movement_id;
    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = v_item.ingredient_id;

    v_target_qty := v_item.pre_qty_milli;
    v_target_known := v_item.pre_known_cost_qty_milli;
    v_target_val := v_item.pre_known_value_cents;

    IF v_bal.current_qty_milli - v_item.base_qty_milli <> v_target_qty
       OR v_target_qty < 0
       OR v_target_known < 0
       OR v_target_val < 0
       OR v_target_known > v_target_qty
       OR (v_target_known = 0 AND v_target_val <> 0) THEN
      RAISE EXCEPTION 'purchase_correction_blocked_movement_conflict' USING ERRCODE = 'P0001';
    END IF;

    v_removed_val := v_bal.known_value_cents - v_target_val;
    v_removed_known := v_bal.known_cost_qty_milli - v_target_known;
    IF v_removed_val < 0 OR v_removed_known < 0 THEN
      RAISE EXCEPTION 'purchase_correction_blocked_movement_conflict' USING ERRCODE = 'P0001';
    END IF;

    v_factor := public.inventory_unit_factor_milli(v_item.reference_unit);
    IF v_removed_known = v_item.base_qty_milli THEN
      v_cost_status := 'known';
      v_total_cents := ROUND(v_removed_val)::bigint;
      v_unit_cents := ROUND(v_removed_val * v_factor::numeric / v_removed_known::numeric)::bigint;
    ELSIF v_removed_known > 0 THEN
      v_cost_status := 'partial';
      v_total_cents := ROUND(v_removed_val)::bigint;
      v_unit_cents := ROUND(v_removed_val * v_factor::numeric / v_removed_known::numeric)::bigint;
    ELSE
      v_cost_status := 'unknown';
      v_total_cents := NULL;
      v_unit_cents := NULL;
    END IF;

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_target_qty,
        known_cost_qty_milli = v_target_known,
        known_value_cents = v_target_val,
        valuation_updated_at = now(),
        updated_at = now()
    WHERE id = v_bal.id
    RETURNING version INTO v_new_ver;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli,
      unit_cost_cents, total_cost_cents, reason, actor_user_id, idempotency_key, request_hash,
      qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
      covered_qty_milli, presentation_id, presentation_qty, count_session_id, reference_movement_id,
      source, balance_version, purchase_id, purchase_item_id
    ) VALUES (
      p_tenant_id, p_store_id, v_item.ingredient_id, 'purchase_correction', -v_item.base_qty_milli, v_target_qty,
      v_unit_cents, v_total_cents, 'Correção compensatória de compra: ' || pg_catalog.btrim(p_reason), p_actor, NULL, NULL,
      v_bal.current_qty_milli, v_cost_status, -v_removed_val, v_target_val, v_target_known,
      v_removed_known, v_item.presentation_id, v_item.input_quantity, NULL, v_mov.id,
      'purchase', v_new_ver, p_purchase_id, v_item.id
    )
    RETURNING * INTO v_comp_mov;

    v_comps := v_comps || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'movementId', v_comp_mov.id,
        'ingredientId', v_comp_mov.ingredient_id,
        'qtyDeltaMilli', v_comp_mov.qty_delta_milli,
        'balanceAfterMilli', v_comp_mov.balance_after_milli,
        'knownQtyAfterMilli', v_comp_mov.known_qty_after_milli,
        'valueAfterCents', v_comp_mov.value_after_cents,
        'balanceVersion', v_comp_mov.balance_version
      )
    );
  END LOOP;

  IF v_purchase.payable_id IS NOT NULL AND v_payable.status <> 'canceled' THEN
    UPDATE public.finance_payables
    SET status = 'canceled',
        canceled_at = now(),
        canceled_by_user_id = p_actor,
        cancel_reason = 'Compra compensada: ' || pg_catalog.btrim(p_reason)
    WHERE id = v_purchase.payable_id;

    INSERT INTO public.finance_audit_logs (
      tenant_id, store_id, entity_type, entity_id, action, actor_user_id, payload_json
    ) VALUES (
      p_tenant_id, p_store_id, 'payable', v_purchase.payable_id, 'cancel_from_purchase_correction', p_actor,
      pg_catalog.jsonb_build_object('purchaseId', p_purchase_id, 'reason', pg_catalog.btrim(p_reason))
    );
  END IF;

  UPDATE public.inventory_purchases
  SET status = 'corrected',
      corrected_at = now(),
      corrected_by = p_actor,
      correction_reason = pg_catalog.btrim(p_reason),
      correction_snapshot = pg_catalog.jsonb_build_object('movements', v_comps),
      revision = revision + 1
  WHERE id = p_purchase_id;

  v_res := public.inventory_purchase_json(p_purchase_id) || pg_catalog.jsonb_build_object('replayed', false);
  PERFORM public.inventory_request_finish(p_tenant_id, 'correct_purchase', p_idempotency_key, v_res);
  RETURN v_res;
END;
$$;

-- ============================================================================
-- 9. Central de Notificações Otimizada, Limites Configuráveis e Alertas de Estoque
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.store_operational_alert_settings (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  acceptance_delay_minutes integer NOT NULL DEFAULT 2 CHECK (acceptance_delay_minutes BETWEEN 1 AND 120),
  courier_pickup_delay_minutes integer NOT NULL DEFAULT 5 CHECK (courier_pickup_delay_minutes BETWEEN 1 AND 180),
  preparation_delay_tolerance_minutes integer NOT NULL DEFAULT 5 CHECK (preparation_delay_tolerance_minutes BETWEEN 0 AND 120),
  default_preparation_minutes integer NOT NULL DEFAULT 25 CHECK (default_preparation_minutes BETWEEN 5 AND 240),
  inventory_alerts_enabled boolean NOT NULL DEFAULT true,
  delay_alerts_enabled boolean NOT NULL DEFAULT true,
  printing_alerts_enabled boolean NOT NULL DEFAULT true,
  delays_monitoring_started_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

INSERT INTO public.store_operational_alert_settings (tenant_id, store_id, delays_monitoring_started_at)
SELECT tenant_id, id, now()
FROM public.stores
ON CONFLICT (tenant_id, store_id) DO NOTHING;

CREATE OR REPLACE TRIGGER trigger_store_operational_alert_settings_updated_at
  BEFORE UPDATE ON public.store_operational_alert_settings
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.inventory_alert_reconcile_queue (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, store_id, ingredient_id)
);

-- Timestamps autoritativos de etapas do pedido para cálculo de atrasos sem tab aberta
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS preparing_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS ready_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS estimated_prep_minutes integer NULL CHECK (estimated_prep_minutes IS NULL OR estimated_prep_minutes BETWEEN 1 AND 360);

CREATE INDEX IF NOT EXISTS orders_store_active_delay_scan_idx
  ON public.orders (tenant_id, store_id, operational_status, created_at)
  WHERE operational_status IN ('pending', 'accepted', 'preparing', 'ready');

CREATE OR REPLACE FUNCTION public.orders_capture_stage_timestamps()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.operational_status IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered') AND NEW.accepted_at IS NULL THEN
      NEW.accepted_at := v_now;
    END IF;
    IF NEW.operational_status IN ('preparing', 'ready', 'dispatched', 'delivered') AND NEW.preparing_at IS NULL THEN
      NEW.preparing_at := v_now;
    END IF;
    IF NEW.operational_status IN ('ready', 'dispatched', 'delivered') AND NEW.ready_at IS NULL THEN
      NEW.ready_at := v_now;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.operational_status IS DISTINCT FROM NEW.operational_status THEN
    IF NEW.operational_status IN ('accepted', 'preparing', 'ready', 'dispatched', 'delivered') AND NEW.accepted_at IS NULL THEN
      NEW.accepted_at := v_now;
    END IF;
    IF NEW.operational_status IN ('preparing', 'ready', 'dispatched', 'delivered') AND NEW.preparing_at IS NULL THEN
      NEW.preparing_at := v_now;
    END IF;
    IF NEW.operational_status IN ('ready', 'dispatched', 'delivered') AND NEW.ready_at IS NULL THEN
      NEW.ready_at := v_now;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_orders_capture_stage_timestamps ON public.orders;
CREATE TRIGGER trigger_orders_capture_stage_timestamps
  BEFORE INSERT OR UPDATE OF operational_status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.orders_capture_stage_timestamps();

-- Evolução de operational_notifications para separar eventos imediatos vs pendências operacionais no sino
ALTER TABLE public.operational_notifications
  ADD COLUMN IF NOT EXISTS is_bell_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS module_key text NULL CHECK (module_key IS NULL OR module_key IN ('orders', 'inventory', 'integrations', 'printing')),
  ADD COLUMN IF NOT EXISTS ingredient_id uuid NULL,
  ADD COLUMN IF NOT EXISTS print_job_id uuid NULL;

ALTER TABLE public.operational_notifications
  DROP CONSTRAINT IF EXISTS operational_notifications_event_type_check;
ALTER TABLE public.operational_notifications
  ADD CONSTRAINT operational_notifications_event_type_check CHECK (
    event_type IN (
      'order.created',
      'order.canceled',
      'order.ready',
      'courier.arrived_at_store',
      'integration.degraded',
      'integration.recovered',
      'inventory.low_stock',
      'inventory.out_of_stock',
      'inventory.negative_stock',
      'inventory.production_needed',
      'order.acceptance_delayed',
      'order.preparation_delayed',
      'courier.waiting_pickup_delayed',
      'printing.job_failed'
    )
  );

ALTER TABLE public.operational_notifications
  DROP CONSTRAINT IF EXISTS operational_notifications_origin_check;
ALTER TABLE public.operational_notifications
  ADD CONSTRAINT operational_notifications_origin_check CHECK (
    origin IN ('storefront', 'pos', '99food', 'ifood', 'system', 'inventory', 'printing')
  );

-- Backfill conservador: pedidos normais recebidos/prontos e recuperação não poluem o sino
UPDATE public.operational_notifications
SET is_bell_pending = CASE
      WHEN event_type IN ('courier.arrived_at_store', 'integration.degraded', 'order.canceled') THEN true
      ELSE false
    END,
    module_key = COALESCE(module_key, CASE
      WHEN event_type IN ('integration.degraded', 'integration.recovered') THEN 'integrations'
      ELSE 'orders'
    END)
WHERE module_key IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS operational_notifications_active_scope_uidx
  ON public.operational_notifications (tenant_id, store_id, dedupe_scope_key)
  WHERE dedupe_scope_key IS NOT NULL AND operational_state <> 'resolved';

CREATE INDEX IF NOT EXISTS operational_notifications_bell_idx
  ON public.operational_notifications (tenant_id, store_id, is_bell_pending, operational_state, priority, occurred_at DESC);

-- Helper para criar configuracoes padrao ao criar loja nova
CREATE OR REPLACE FUNCTION public.ensure_store_alert_settings_on_store_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.store_operational_alert_settings (tenant_id, store_id, delays_monitoring_started_at)
  VALUES (NEW.tenant_id, NEW.id, now())
  ON CONFLICT (tenant_id, store_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_stores_init_alert_settings ON public.stores;
CREATE TRIGGER trigger_stores_init_alert_settings
  AFTER INSERT ON public.stores
  FOR EACH ROW EXECUTE FUNCTION public.ensure_store_alert_settings_on_store_insert();

-- Sincronização deduplicada de alertas de estoque por (tenant_id, store_id, ingredient_id)
CREATE OR REPLACE FUNCTION public.sync_inventory_stock_alert_item(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_settings public.store_operational_alert_settings%ROWTYPE;
  v_ing public.inventory_ingredients%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_prep_link public.inventory_preparation_stock_items%ROWTYPE;
  v_prep_mode text;
  v_stockable boolean := false;
  v_event text := NULL;
  v_prio text := NULL;
  v_title text := NULL;
  v_msg text := NULL;
  v_target text := '/inventory';
  v_scope text := 'inventory_alert:' || p_store_id::text || ':' || p_ingredient_id::text;
  v_existing public.operational_notifications%ROWTYPE;
  v_now timestamptz := now();
  v_qty_display numeric;
  v_min_display numeric;
  v_factor bigint;
  v_meta jsonb;
  v_rank_new integer;
  v_rank_old integer;
BEGIN
  SELECT * INTO v_settings
  FROM public.store_operational_alert_settings
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id;

  SELECT * INTO v_ing
  FROM public.inventory_ingredients
  WHERE tenant_id = p_tenant_id AND id = p_ingredient_id;

  SELECT * INTO v_bal
  FROM public.inventory_store_balances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id;

  SELECT * INTO v_prep_link
  FROM public.inventory_preparation_stock_items
  WHERE tenant_id = p_tenant_id AND ingredient_id = p_ingredient_id;

  IF v_prep_link.preparation_id IS NOT NULL THEN
    SELECT mode INTO v_prep_mode
    FROM public.inventory_preparation_store_modes
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND preparation_id = v_prep_link.preparation_id;
  END IF;

  IF v_ing.id IS NOT NULL AND v_bal.id IS NOT NULL AND v_ing.active
     AND COALESCE(v_settings.inventory_alerts_enabled, true) THEN
    IF v_ing.item_kind = 'prepared' OR v_prep_link.preparation_id IS NOT NULL THEN
      v_stockable := (COALESCE(v_prep_mode, 'virtual') = 'physical');
      v_target := '/inventory?tab=production';
    ELSE
      v_stockable := true;
      v_target := '/inventory?tab=replenishment';
    END IF;
  END IF;

  IF v_stockable THEN
    v_factor := public.inventory_unit_factor_milli(v_ing.unit);
    v_qty_display := ROUND(v_bal.current_qty_milli::numeric / v_factor::numeric, 3);
    v_min_display := ROUND(v_bal.min_qty_milli::numeric / v_factor::numeric, 3);

    IF v_bal.current_qty_milli < 0 THEN
      v_event := 'inventory.negative_stock';
      v_prio := 'critical';
      v_title := 'Saldo negativo: ' || v_ing.name;
      v_msg := 'Saldo em ' || v_qty_display::text || ' ' || v_ing.unit ||
        CASE WHEN v_ing.item_kind = 'prepared' THEN ' — produção ou inventário necessário.' ELSE ' — regularize o estoque.' END;
    ELSIF v_bal.current_qty_milli = 0 THEN
      IF v_ing.item_kind = 'prepared' OR v_prep_link.preparation_id IS NOT NULL THEN
        v_event := 'inventory.production_needed';
        v_prio := 'high';
        v_title := 'Produção necessária (zerado): ' || v_ing.name;
        v_msg := 'Preparo físico zerado nesta unidade (mínimo ' || v_min_display::text || ' ' || v_ing.unit || ').';
      ELSE
        v_event := 'inventory.out_of_stock';
        v_prio := 'high';
        v_title := 'Estoque zerado: ' || v_ing.name;
        v_msg := 'Saldo zerado nesta unidade (mínimo ' || v_min_display::text || ' ' || v_ing.unit || ').';
      END IF;
    ELSIF v_bal.min_qty_milli > 0 AND v_bal.current_qty_milli <= v_bal.min_qty_milli THEN
      IF v_ing.item_kind = 'prepared' OR v_prep_link.preparation_id IS NOT NULL THEN
        v_event := 'inventory.production_needed';
        v_prio := 'medium';
        v_title := 'Produção recomendada: ' || v_ing.name;
        v_msg := 'Saldo em ' || v_qty_display::text || ' ' || v_ing.unit || ' (mínimo ' || v_min_display::text || ' ' || v_ing.unit || ').';
      ELSE
        v_event := 'inventory.low_stock';
        v_prio := 'medium';
        v_title := 'Estoque baixo: ' || v_ing.name;
        v_msg := 'Saldo em ' || v_qty_display::text || ' ' || v_ing.unit || ' (mínimo ' || v_min_display::text || ' ' || v_ing.unit || ').';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.operational_notifications
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    AND dedupe_scope_key = v_scope
    AND operational_state <> 'resolved'
  FOR UPDATE;

  IF v_event IS NULL THEN
    IF FOUND THEN
      UPDATE public.operational_notifications
      SET operational_state = 'resolved',
          resolved_at = COALESCE(resolved_at, v_now),
          resolved_reason = CASE
            WHEN v_ing.id IS NULL OR NOT v_ing.active THEN 'ingredient_archived'
            WHEN NOT v_stockable THEN 'item_not_stockable_in_store'
            ELSE 'stock_recovered'
          END,
          updated_at = v_now
      WHERE id = v_existing.id;
    END IF;
    RETURN;
  END IF;

  v_meta := pg_catalog.jsonb_build_object(
    'ingredientId', p_ingredient_id,
    'unit', v_ing.unit,
    'itemKind', v_ing.item_kind,
    'currentQtyMilli', v_bal.current_qty_milli,
    'minQtyMilli', v_bal.min_qty_milli,
    'desiredQtyMilli', v_bal.desired_qty_milli
  );

  IF FOUND THEN
    v_rank_old := CASE v_existing.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END;
    v_rank_new := CASE v_prio WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END;

    IF v_existing.event_type IS DISTINCT FROM v_event OR v_rank_new > v_rank_old THEN
      UPDATE public.operational_notifications
      SET event_type = v_event,
          priority = v_prio,
          title = v_title,
          message = v_msg,
          target_path = v_target,
          metadata_sanitized = v_meta,
          operational_state = 'active',
          acknowledged_at = NULL,
          acknowledged_by_user_id = NULL,
          occurred_at = v_now,
          updated_at = v_now
      WHERE id = v_existing.id;
    ELSIF v_existing.metadata_sanitized IS DISTINCT FROM v_meta OR v_existing.title IS DISTINCT FROM v_title THEN
      -- Atualização silenciosa sem gerar nova ocorrência nem duplicar alerta enquanto a situação permanece igual
      UPDATE public.operational_notifications
      SET title = v_title,
          message = v_msg,
          target_path = v_target,
          metadata_sanitized = v_meta,
          updated_at = v_now
      WHERE id = v_existing.id;
    END IF;
  ELSE
    INSERT INTO public.operational_notifications (
      tenant_id, store_id, event_type, origin, priority,
      title, message, target_path, idempotency_key, dedupe_scope_key,
      operational_state, requires_acknowledgment, metadata_sanitized,
      occurred_at, expires_at, is_bell_pending, module_key, ingredient_id
    ) VALUES (
      p_tenant_id, p_store_id, v_event, 'inventory', v_prio,
      v_title, v_msg, v_target, v_scope || ':' || gen_random_uuid()::text, v_scope,
      'active', true, v_meta,
      v_now, NULL, true, 'inventory', p_ingredient_id
    );
  END IF;
END;
$$;

-- Trigger durável que nunca aborta movimentações/aberturas/pedidos em caso de falha de notificação
CREATE OR REPLACE FUNCTION public.trigger_sync_inventory_stock_alert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_store record;
  v_err text;
BEGIN
  IF TG_TABLE_NAME = 'inventory_store_balances' THEN
    BEGIN
      PERFORM public.sync_inventory_stock_alert_item(NEW.tenant_id, NEW.store_id, NEW.ingredient_id);
      DELETE FROM public.inventory_alert_reconcile_queue
      WHERE tenant_id = NEW.tenant_id AND store_id = NEW.store_id AND ingredient_id = NEW.ingredient_id;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      INSERT INTO public.inventory_alert_reconcile_queue (tenant_id, store_id, ingredient_id, attempts, last_error)
      VALUES (NEW.tenant_id, NEW.store_id, NEW.ingredient_id, 1, pg_catalog.left(v_err, 300))
      ON CONFLICT (tenant_id, store_id, ingredient_id) DO UPDATE
        SET attempts = public.inventory_alert_reconcile_queue.attempts + 1,
            last_error = EXCLUDED.last_error,
            updated_at = now();
    END;
  ELSIF TG_TABLE_NAME = 'inventory_ingredients' THEN
    IF NEW.active IS DISTINCT FROM OLD.active
       OR NEW.item_kind IS DISTINCT FROM OLD.item_kind
       OR NEW.name IS DISTINCT FROM OLD.name THEN
      FOR v_store IN
        SELECT store_id FROM public.inventory_store_balances
        WHERE tenant_id = NEW.tenant_id AND ingredient_id = NEW.id
      LOOP
        BEGIN
          PERFORM public.sync_inventory_stock_alert_item(NEW.tenant_id, v_store.store_id, NEW.id);
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
          INSERT INTO public.inventory_alert_reconcile_queue (tenant_id, store_id, ingredient_id, attempts, last_error)
          VALUES (NEW.tenant_id, v_store.store_id, NEW.id, 1, pg_catalog.left(v_err, 300))
          ON CONFLICT (tenant_id, store_id, ingredient_id) DO UPDATE
            SET attempts = public.inventory_alert_reconcile_queue.attempts + 1,
                last_error = EXCLUDED.last_error,
                updated_at = now();
        END;
      END LOOP;
    END IF;
  ELSIF TG_TABLE_NAME = 'inventory_preparation_store_modes' THEN
    DECLARE
      v_ing_id uuid;
    BEGIN
      SELECT ingredient_id INTO v_ing_id
      FROM public.inventory_preparation_stock_items
      WHERE tenant_id = NEW.tenant_id AND preparation_id = NEW.preparation_id;
      IF v_ing_id IS NOT NULL THEN
        BEGIN
          PERFORM public.sync_inventory_stock_alert_item(NEW.tenant_id, NEW.store_id, v_ing_id);
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
          INSERT INTO public.inventory_alert_reconcile_queue (tenant_id, store_id, ingredient_id, attempts, last_error)
          VALUES (NEW.tenant_id, NEW.store_id, v_ing_id, 1, pg_catalog.left(v_err, 300))
          ON CONFLICT (tenant_id, store_id, ingredient_id) DO UPDATE
            SET attempts = public.inventory_alert_reconcile_queue.attempts + 1,
                last_error = EXCLUDED.last_error,
                updated_at = now();
        END;
      END IF;
    END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_inventory_balances_sync_alert ON public.inventory_store_balances;
CREATE TRIGGER trigger_inventory_balances_sync_alert
  AFTER INSERT OR UPDATE OF current_qty_milli, min_qty_milli, desired_qty_milli ON public.inventory_store_balances
  FOR EACH ROW EXECUTE FUNCTION public.trigger_sync_inventory_stock_alert();

DROP TRIGGER IF EXISTS trigger_inventory_ingredients_sync_alert ON public.inventory_ingredients;
CREATE TRIGGER trigger_inventory_ingredients_sync_alert
  AFTER UPDATE OF active, item_kind, name ON public.inventory_ingredients
  FOR EACH ROW EXECUTE FUNCTION public.trigger_sync_inventory_stock_alert();

DROP TRIGGER IF EXISTS trigger_inventory_prep_modes_sync_alert ON public.inventory_preparation_store_modes;
CREATE TRIGGER trigger_inventory_prep_modes_sync_alert
  AFTER INSERT OR UPDATE OF mode ON public.inventory_preparation_store_modes
  FOR EACH ROW EXECUTE FUNCTION public.trigger_sync_inventory_stock_alert();

-- Trigger confiável de falhas de impressão (apenas status = 'failed' em print_jobs)
CREATE OR REPLACE FUNCTION public.sync_print_job_operational_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_settings public.store_operational_alert_settings%ROWTYPE;
  v_now timestamptz := now();
  v_scope text := 'printing_job_failed:' || NEW.id::text;
BEGIN
  IF NEW.status = 'failed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'failed') THEN
    SELECT * INTO v_settings
    FROM public.store_operational_alert_settings
    WHERE tenant_id = NEW.tenant_id AND store_id = NEW.store_id;

    IF COALESCE(v_settings.printing_alerts_enabled, true) THEN
      INSERT INTO public.operational_notifications (
        tenant_id, store_id, event_type, origin, priority, order_id,
        title, message, target_path, idempotency_key, dedupe_scope_key,
        operational_state, requires_acknowledgment, metadata_sanitized,
        occurred_at, expires_at, is_bell_pending, module_key, print_job_id
      ) VALUES (
        NEW.tenant_id, NEW.store_id, 'printing.job_failed', 'printing', 'high', NEW.order_id,
        'Falha na impressão térmica',
        'Erro ao imprimir (' || COALESCE(NEW.last_error_code, 'PRINT_FAILED') || '). Reenvie pela fila de impressão.',
        '/settings/printing',
        v_scope || ':' || COALESCE(NEW.attempt_count, 0)::text, v_scope,
        'active', true,
        pg_catalog.jsonb_build_object(
          'printJobId', NEW.id,
          'destination', NEW.destination,
          'documentType', NEW.document_type,
          'errorCode', NEW.last_error_code
        ),
        v_now, v_now + interval '7 days', true, 'printing', NEW.id
      )
      ON CONFLICT DO NOTHING;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'failed' AND NEW.status IN ('pending', 'processing', 'completed', 'canceled') THEN
    UPDATE public.operational_notifications
    SET operational_state = 'resolved',
        resolved_at = COALESCE(resolved_at, v_now),
        resolved_reason = 'print_job_' || NEW.status,
        updated_at = v_now
    WHERE tenant_id = NEW.tenant_id
      AND store_id = NEW.store_id
      AND dedupe_scope_key = v_scope
      AND operational_state <> 'resolved';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_print_jobs_sync_operational_notifications ON public.print_jobs;
CREATE TRIGGER trigger_print_jobs_sync_operational_notifications
  AFTER INSERT OR UPDATE OF status ON public.print_jobs
  FOR EACH ROW EXECUTE FUNCTION public.sync_print_job_operational_notification();

-- Patchear sync_order_operational_notifications para classificar is_bell_pending/module_key e resolver atrasos ao avançar status
DO $do$
DECLARE
  body text;
  original text;
BEGIN
  SELECT pg_get_functiondef('public.sync_order_operational_notifications()'::regprocedure) INTO body;
  body := replace(body, chr(13), '');
  original := body;

  -- order.created e order.ready são eventos de som/push/dispositivo, não poluem o sino
  body := replace(
    body,
    E'      ''order.created'',\n      v_origin,',
    E'      ''order.created'',\n      v_origin,'
  );
  body := replace(
    body,
    E'      occurred_at,\n      expires_at\n    ) VALUES (\n      NEW.tenant_id,\n      NEW.store_id,\n      ''order.created'',',
    E'      occurred_at,\n      expires_at,\n      is_bell_pending,\n      module_key\n    ) VALUES (\n      NEW.tenant_id,\n      NEW.store_id,\n      ''order.created'','
  );
  body := replace(
    body,
    E'      COALESCE(NEW.created_at, v_now),\n      v_now + interval ''7 days''\n    )\n    ON CONFLICT',
    E'      COALESCE(NEW.created_at, v_now),\n      v_now + interval ''7 days'',\n      false,\n      ''orders''\n    )\n    ON CONFLICT'
  );
  body := replace(
    body,
    E'        occurred_at,\n        expires_at\n      ) VALUES (\n        NEW.tenant_id,\n        NEW.store_id,\n        ''order.ready'',',
    E'        occurred_at,\n        expires_at,\n        is_bell_pending,\n        module_key\n      ) VALUES (\n        NEW.tenant_id,\n        NEW.store_id,\n        ''order.ready'','
  );
  body := replace(
    body,
    E'        v_now,\n        v_now + interval ''7 days''\n      )\n      ON CONFLICT',
    E'        v_now,\n        v_now + interval ''7 days'',\n        false,\n        ''orders''\n      )\n      ON CONFLICT'
  );
  body := replace(
    body,
    E'        occurred_at,\n        expires_at\n      ) VALUES (\n        NEW.tenant_id,\n        NEW.store_id,\n        ''order.canceled'',',
    E'        occurred_at,\n        expires_at,\n        is_bell_pending,\n        module_key\n      ) VALUES (\n        NEW.tenant_id,\n        NEW.store_id,\n        ''order.canceled'','
  );
  body := replace(
    body,
    E'        v_now,\n        v_now + interval ''7 days''\n      )\n      ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;\n    END IF;\n  END IF;',
    E'        v_now,\n        v_now + interval ''7 days'',\n        (OLD.operational_status <> ''pending''),\n        ''orders''\n      )\n      ON CONFLICT (tenant_id, store_id, idempotency_key) DO NOTHING;\n    END IF;\n  END IF;'
  );
  -- Auto-resolve order delays ao sair do estado correspondente
  body := replace(
    body,
    E'        AND event_type = ''order.created''\n        AND operational_state <> ''resolved'';',
    E'        AND event_type IN (''order.created'', ''order.acceptance_delayed'')\n        AND operational_state <> ''resolved'';'
  );
  body := replace(
    body,
    E'    IF NEW.operational_status = ''ready'' THEN',
    E'    IF NEW.operational_status IN (''ready'', ''dispatched'', ''delivered'', ''canceled'') THEN\n      UPDATE public.operational_notifications\n      SET operational_state = ''resolved'',\n          resolved_at = COALESCE(resolved_at, v_now),\n          resolved_reason = COALESCE(resolved_reason, ''status_'' || NEW.operational_status),\n          updated_at = v_now\n      WHERE tenant_id = NEW.tenant_id\n        AND store_id = NEW.store_id\n        AND order_id = NEW.id\n        AND event_type = ''order.preparation_delayed''\n        AND operational_state <> ''resolved'';\n    END IF;\n\n    IF NEW.operational_status = ''ready'' THEN'
  );
  body := replace(
    body,
    E'AND event_type IN (''order.created'', ''order.ready'', ''courier.arrived_at_store'')',
    E'AND event_type IN (''order.created'', ''order.ready'', ''courier.arrived_at_store'', ''order.acceptance_delayed'', ''order.preparation_delayed'', ''courier.waiting_pickup_delayed'')'
  );

  IF body = original OR position('is_bell_pending' IN body) = 0 OR position('order.acceptance_delayed' IN body) = 0 THEN
    RAISE EXCEPTION 'mvp18d_sync_order_notifications_patch_failed';
  END IF;
  EXECUTE body;
END
$do$;

-- Avaliador idempotente em lote de atrasos de pedidos + reconciliação da fila de alertas de estoque
CREATE OR REPLACE FUNCTION public.evaluate_store_operational_alerts(
  p_tenant_id uuid DEFAULT NULL,
  p_store_id uuid DEFAULT NULL,
  p_now timestamptz DEFAULT now(),
  p_limit integer DEFAULT 200
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_reconciled integer := 0;
  v_delays_opened integer := 0;
  v_q record;
  v_ord record;
  v_live_ord public.orders%ROWTYPE;
  v_origin text;
  v_scope text;
  v_prep_minutes integer;
  v_prep_rule_mode text;
  v_ref_at timestamptz;
  v_batch_limit integer := GREATEST(1, LEAST(500, COALESCE(p_limit, 200)));
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(COALESCE(p_store_id::text, 'global'), 1804)) THEN
    RETURN pg_catalog.jsonb_build_object('skipped', true, 'reason', 'lock_busy');
  END IF;

  -- 1. Reconciliação de alertas de estoque na mesma ordem de locks do trigger (balance -> queue) e sem bloqueio de movimentações
  FOR v_q IN
    SELECT tenant_id, store_id, ingredient_id, updated_at
    FROM public.inventory_alert_reconcile_queue
    WHERE (p_tenant_id IS NULL OR tenant_id = p_tenant_id)
      AND (p_store_id IS NULL OR store_id = p_store_id)
    ORDER BY updated_at ASC
    LIMIT v_batch_limit
  LOOP
    PERFORM 1
    FROM public.inventory_store_balances
    WHERE tenant_id = v_q.tenant_id AND store_id = v_q.store_id AND ingredient_id = v_q.ingredient_id;
    IF FOUND THEN
      PERFORM 1
      FROM public.inventory_store_balances
      WHERE tenant_id = v_q.tenant_id AND store_id = v_q.store_id AND ingredient_id = v_q.ingredient_id
      FOR UPDATE SKIP LOCKED;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
    END IF;

    PERFORM 1
    FROM public.inventory_alert_reconcile_queue
    WHERE tenant_id = v_q.tenant_id
      AND store_id = v_q.store_id
      AND ingredient_id = v_q.ingredient_id
      AND updated_at = v_q.updated_at
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    PERFORM public.sync_inventory_stock_alert_item(v_q.tenant_id, v_q.store_id, v_q.ingredient_id);

    DELETE FROM public.inventory_alert_reconcile_queue
    WHERE tenant_id = v_q.tenant_id
      AND store_id = v_q.store_id
      AND ingredient_id = v_q.ingredient_id
      AND updated_at = v_q.updated_at;
    v_reconciled := v_reconciled + 1;
  END LOOP;

  -- 2. Avaliação temporal apenas de pedidos elegíveis ainda sem alerta aberto/registrado para o estágio
  FOR v_ord IN
    SELECT
      o.id, o.tenant_id, o.store_id, o.order_number, o.source, o.external_provider,
      o.fulfillment_type, o.operational_status, o.created_at, o.accepted_at, o.preparing_at, o.ready_at,
      o.estimated_prep_minutes,
      s.acceptance_delay_minutes, s.courier_pickup_delay_minutes,
      s.preparation_delay_tolerance_minutes, s.default_preparation_minutes,
      s.delay_alerts_enabled, s.delays_monitoring_started_at
    FROM public.orders o
    JOIN public.store_operational_alert_settings s
      ON s.tenant_id = o.tenant_id AND s.store_id = o.store_id
    WHERE s.delay_alerts_enabled = true
      AND (p_tenant_id IS NULL OR o.tenant_id = p_tenant_id)
      AND (p_store_id IS NULL OR o.store_id = p_store_id)
      AND o.created_at >= s.delays_monitoring_started_at
      AND (
        (
          o.operational_status = 'pending'
          AND o.created_at <= p_now - pg_catalog.make_interval(mins => s.acceptance_delay_minutes)
          AND NOT EXISTS (
            SELECT 1 FROM public.operational_notifications n
            WHERE n.tenant_id = o.tenant_id AND n.store_id = o.store_id
              AND n.idempotency_key = 'order.acceptance_delayed:' || o.id::text
          )
        )
        OR (
          o.operational_status IN ('accepted', 'preparing')
          AND COALESCE(o.preparing_at, o.accepted_at, o.created_at) >= s.delays_monitoring_started_at
          AND COALESCE(o.preparing_at, o.accepted_at, o.created_at) <= p_now - pg_catalog.make_interval(
            mins => (COALESCE(o.estimated_prep_minutes, s.default_preparation_minutes) + s.preparation_delay_tolerance_minutes)
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.operational_notifications n
            WHERE n.tenant_id = o.tenant_id AND n.store_id = o.store_id
              AND n.idempotency_key = 'order.preparation_delayed:' || o.id::text
          )
        )
        OR (
          o.operational_status = 'ready'
          AND o.ready_at IS NOT NULL
          AND o.ready_at >= s.delays_monitoring_started_at
          AND o.ready_at <= p_now - pg_catalog.make_interval(mins => s.courier_pickup_delay_minutes)
          AND NOT EXISTS (
            SELECT 1 FROM public.operational_notifications n
            WHERE n.tenant_id = o.tenant_id AND n.store_id = o.store_id
              AND n.idempotency_key = 'courier.waiting_pickup_delayed:' || o.id::text
          )
        )
      )
    ORDER BY o.created_at ASC, o.id ASC
    LIMIT v_batch_limit
  LOOP
    -- Lock autoritativo do pedido para impedir criação de pendência após transição concorrente
    SELECT * INTO v_live_ord
    FROM public.orders
    WHERE id = v_ord.id AND tenant_id = v_ord.tenant_id AND store_id = v_ord.store_id
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_origin := CASE
      WHEN COALESCE(v_live_ord.source, '') IN ('storefront', 'pos', '99food', 'ifood') THEN v_live_ord.source
      ELSE 'system'
    END;

    -- A. Atraso de aceitação (revalidado sob lock)
    IF v_live_ord.operational_status = 'pending'
       AND v_live_ord.created_at >= v_ord.delays_monitoring_started_at
       AND v_live_ord.created_at <= p_now - pg_catalog.make_interval(mins => v_ord.acceptance_delay_minutes) THEN
      v_scope := 'order:' || v_live_ord.id::text || ':order.acceptance_delayed';
      INSERT INTO public.operational_notifications (
        tenant_id, store_id, event_type, origin, priority, order_id, order_number, provider,
        title, message, target_path, idempotency_key, dedupe_scope_key,
        operational_state, requires_acknowledgment, metadata_sanitized,
        occurred_at, expires_at, is_bell_pending, module_key
      ) VALUES (
        v_live_ord.tenant_id, v_live_ord.store_id, 'order.acceptance_delayed', v_origin, 'critical',
        v_live_ord.id, v_live_ord.order_number, v_live_ord.external_provider,
        'Aceite atrasado · Pedido #' || v_live_ord.order_number::text,
        'Aguardando aceite há mais de ' || v_ord.acceptance_delay_minutes::text || ' min.',
        '/orders?orderId=' || v_live_ord.id::text,
        'order.acceptance_delayed:' || v_live_ord.id::text, v_scope,
        'active', true,
        pg_catalog.jsonb_build_object(
          'thresholdMinutes', v_ord.acceptance_delay_minutes,
          'orderStatus', v_live_ord.operational_status
        ),
        p_now, p_now + interval '7 days', true, 'orders'
      )
      ON CONFLICT DO NOTHING;
      IF FOUND THEN v_delays_opened := v_delays_opened + 1; END IF;
    END IF;

    -- B. Atraso de preparo (revalidado sob lock)
    IF v_live_ord.operational_status IN ('accepted', 'preparing') THEN
      IF v_live_ord.estimated_prep_minutes IS NOT NULL THEN
        v_prep_minutes := v_live_ord.estimated_prep_minutes;
        v_prep_rule_mode := 'order_estimated';
      ELSE
        v_prep_minutes := v_ord.default_preparation_minutes;
        v_prep_rule_mode := 'store_default_rule';
      END IF;
      v_ref_at := COALESCE(v_live_ord.preparing_at, v_live_ord.accepted_at, v_live_ord.created_at);
      IF v_ref_at >= v_ord.delays_monitoring_started_at
         AND v_ref_at <= p_now - pg_catalog.make_interval(mins => (v_prep_minutes + v_ord.preparation_delay_tolerance_minutes)) THEN
        v_scope := 'order:' || v_live_ord.id::text || ':order.preparation_delayed';
        INSERT INTO public.operational_notifications (
          tenant_id, store_id, event_type, origin, priority, order_id, order_number, provider,
          title, message, target_path, idempotency_key, dedupe_scope_key,
          operational_state, requires_acknowledgment, metadata_sanitized,
          occurred_at, expires_at, is_bell_pending, module_key
        ) VALUES (
          v_live_ord.tenant_id, v_live_ord.store_id, 'order.preparation_delayed', v_origin, 'high',
          v_live_ord.id, v_live_ord.order_number, v_live_ord.external_provider,
          'Preparo atrasado · Pedido #' || v_live_ord.order_number::text,
          'Em preparo além de ' || (v_prep_minutes + v_ord.preparation_delay_tolerance_minutes)::text || ' min (' ||
            CASE WHEN v_prep_rule_mode = 'order_estimated' THEN 'prazo do pedido' ELSE 'regra da loja' END || ').',
          '/kds',
          'order.preparation_delayed:' || v_live_ord.id::text, v_scope,
          'active', true,
          pg_catalog.jsonb_build_object(
            'prepMinutes', v_prep_minutes,
            'toleranceMinutes', v_ord.preparation_delay_tolerance_minutes,
            'prepRuleMode', v_prep_rule_mode,
            'orderStatus', v_live_ord.operational_status
          ),
          p_now, p_now + interval '7 days', true, 'orders'
        )
        ON CONFLICT DO NOTHING;
        IF FOUND THEN v_delays_opened := v_delays_opened + 1; END IF;
      END IF;
    END IF;

    -- C. Entregador / retirada aguardando além do limite (revalidado sob lock)
    IF v_live_ord.operational_status = 'ready' AND v_live_ord.ready_at IS NOT NULL THEN
      IF v_live_ord.ready_at >= v_ord.delays_monitoring_started_at
         AND v_live_ord.ready_at <= p_now - pg_catalog.make_interval(mins => v_ord.courier_pickup_delay_minutes) THEN
        v_scope := 'order:' || v_live_ord.id::text || ':courier.waiting_pickup_delayed';
        INSERT INTO public.operational_notifications (
          tenant_id, store_id, event_type, origin, priority, order_id, order_number, provider,
          title, message, target_path, idempotency_key, dedupe_scope_key,
          operational_state, requires_acknowledgment, metadata_sanitized,
          occurred_at, expires_at, is_bell_pending, module_key
        ) VALUES (
          v_live_ord.tenant_id, v_live_ord.store_id, 'courier.waiting_pickup_delayed', v_origin, 'high',
          v_live_ord.id, v_live_ord.order_number, v_live_ord.external_provider,
          'Aguardando retirada · Pedido #' || v_live_ord.order_number::text,
          'Pronto há mais de ' || v_ord.courier_pickup_delay_minutes::text || ' min aguardando despacho/retirada.',
          '/orders?orderId=' || v_live_ord.id::text,
          'courier.waiting_pickup_delayed:' || v_live_ord.id::text, v_scope,
          'active', true,
          pg_catalog.jsonb_build_object(
            'thresholdMinutes', v_ord.courier_pickup_delay_minutes,
            'fulfillmentType', v_live_ord.fulfillment_type
          ),
          p_now, p_now + interval '7 days', true, 'orders'
        )
        ON CONFLICT DO NOTHING;
        IF FOUND THEN v_delays_opened := v_delays_opened + 1; END IF;
      END IF;
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'skipped', false,
    'reconciledInventoryAlerts', v_reconciled,
    'openedDelayAlerts', v_delays_opened
  );
END;
$$;

-- ============================================================================
-- 10. RLS, Privilégios Mínimos e Grants Explícitos (service_role only)
-- ============================================================================
ALTER TABLE public.inventory_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_operational_alert_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_alert_reconcile_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.inventory_suppliers,
  public.inventory_purchases,
  public.inventory_purchase_items,
  public.store_operational_alert_settings,
  public.inventory_alert_reconcile_queue
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.inventory_suppliers,
  public.inventory_purchases,
  public.inventory_purchase_items,
  public.store_operational_alert_settings,
  public.inventory_alert_reconcile_queue
TO service_role;

-- Funções internas: bloqueio estrito até mesmo para service_role
REVOKE ALL ON FUNCTION public.inventory_suppliers_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_purchases_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_purchase_items_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.finance_payables_purchase_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.orders_capture_stage_timestamps() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.ensure_store_alert_settings_on_store_insert() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_inventory_stock_alert_item(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.trigger_sync_inventory_stock_alert() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_print_job_operational_notification() FROM PUBLIC, anon, authenticated, service_role;

-- Funções e RPCs chamadas pelo backend autenticado via service_role
REVOKE ALL ON FUNCTION public.inventory_allocate_amount(bigint[], bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_allocate_amount(bigint[], bigint) TO service_role;

REVOKE ALL ON FUNCTION public.inventory_purchase_json(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_purchase_json(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_inventory_presentation_v2(uuid, uuid, uuid, text, text, numeric, text, numeric, numeric, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_inventory_presentation_v2(uuid, uuid, uuid, text, text, numeric, text, numeric, numeric, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.set_inventory_store_thresholds(uuid, uuid, uuid, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_inventory_store_thresholds(uuid, uuid, uuid, bigint, bigint) TO service_role;

REVOKE ALL ON FUNCTION public.save_inventory_purchase_draft(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_inventory_purchase_draft(uuid, uuid, uuid, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_inventory_purchase_draft(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_inventory_purchase_draft(uuid, uuid, uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.confirm_inventory_purchase(uuid, uuid, uuid, uuid, uuid, text, jsonb, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_inventory_purchase(uuid, uuid, uuid, uuid, uuid, text, jsonb, bigint, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.correct_inventory_purchase(uuid, uuid, uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.correct_inventory_purchase(uuid, uuid, uuid, uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.evaluate_store_operational_alerts(uuid, uuid, timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_store_operational_alerts(uuid, uuid, timestamptz, integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
