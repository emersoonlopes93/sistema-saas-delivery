-- MVP-18A: Estoque inicial e gestão de insumos (evolução do InventoryModule do MVP-07).
--
-- Decisões (ver docs/MVP18A_ESTOQUE_INICIAL_E_INSUMOS.md):
--   * Quantidades continuam sendo inteiros canônicos (mg / µl / milli-unidade).
--   * Valorização é exata (numeric) e por tenant + loja + insumo:
--       known_cost_qty_milli  = parcela do saldo com custo conhecido
--       known_value_cents     = valor exato dessa parcela, em centavos, numeric(24,6)
--     Custo desconhecido NÃO é zero: saldo sem custo conhecido não entra em known_cost_qty_milli.
--   * Arredondamento: half-up (numeric ROUND) em 6 casas ao baixar valor proporcionalmente;
--     centavos inteiros somente nos snapshots/movimentos (ROUND half-up).
--   * Limite de quantidade: |saldo| <= 10^15 milli; valor conhecido <= 10^13 centavos por operação.
--   * Saldo negativo (legado/consumo operacional): known = 0, valor residual = 0.
--   * ingredients.unit_cost_cents passa a ser apenas referência legada, imutável.
BEGIN;

-- ============================================================================
-- 1. Helpers puros
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_unit_family(p_unit text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_unit
    WHEN 'g' THEN 'mass' WHEN 'kg' THEN 'mass'
    WHEN 'ml' THEN 'volume' WHEN 'l' THEN 'volume'
    WHEN 'unit' THEN 'unit'
  END
$$;

-- Passo de valorização: aplica delta de quantidade ao estado (qty, known, value).
--  delta >= 0: p_in_known/p_in_value descrevem a parcela com custo conhecido da entrada.
--  delta <  0: baixa proporcional; a parcela sem custo conhecido é baixada proporcionalmente.
CREATE OR REPLACE FUNCTION public.inventory_valuation_step(
  p_qty bigint,
  p_known bigint,
  p_value numeric,
  p_delta bigint,
  p_in_known bigint DEFAULT 0,
  p_in_value numeric DEFAULT 0
) RETURNS TABLE(new_qty bigint, new_known bigint, new_value numeric, covered_qty bigint, value_moved numeric)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_out bigint;
  v_land bigint;
  v_land_known bigint;
  v_cons bigint;
BEGIN
  IF p_qty IS NULL OR p_known IS NULL OR p_value IS NULL OR p_delta IS NULL THEN
    RAISE EXCEPTION 'invalid_valuation_state' USING ERRCODE = 'P0001';
  END IF;
  IF p_known < 0 OR p_value < 0 OR p_known > GREATEST(p_qty, 0) THEN
    RAISE EXCEPTION 'invalid_valuation_state' USING ERRCODE = 'P0001';
  END IF;
  new_qty := p_qty + p_delta;
  IF new_qty > 1000000000000000 OR new_qty < -1000000000000000 THEN
    RAISE EXCEPTION 'inventory_quantity_out_of_range' USING ERRCODE = 'P0001';
  END IF;

  IF p_delta >= 0 THEN
    IF COALESCE(p_in_known, 0) < 0 OR COALESCE(p_in_known, 0) > p_delta OR COALESCE(p_in_value, 0) < 0 THEN
      RAISE EXCEPTION 'invalid_valuation_input' USING ERRCODE = 'P0001';
    END IF;
    v_land := GREATEST(0, LEAST(p_delta, new_qty));
    v_land_known := LEAST(COALESCE(p_in_known, 0), v_land);
    covered_qty := v_land_known;
    IF v_land_known = 0 THEN
      value_moved := 0;
    ELSIF v_land_known = p_in_known THEN
      value_moved := p_in_value;
    ELSE
      value_moved := ROUND(p_in_value * v_land_known::numeric / p_in_known::numeric, 6);
    END IF;
    new_known := p_known + v_land_known;
    new_value := p_value + value_moved;
  ELSE
    v_out := -p_delta;
    IF p_qty <= 0 OR p_known = 0 THEN
      covered_qty := 0;
      value_moved := 0;
      new_known := p_known;
      new_value := p_value;
    ELSE
      IF v_out >= p_qty THEN
        v_cons := p_known;
      ELSIF p_known = p_qty THEN
        v_cons := v_out;
      ELSE
        -- Pool parcial: usar FLOOR evita arredondar covered_qty para v_out e classificar custo parcial como completo
        v_cons := LEAST(p_known, FLOOR(p_known::numeric * v_out::numeric / p_qty::numeric)::bigint);
      END IF;
      covered_qty := v_cons;
      IF v_cons = 0 THEN
        value_moved := 0;
      ELSIF v_cons = p_known THEN
        value_moved := p_value;
      ELSE
        value_moved := ROUND(p_value * v_cons::numeric / p_known::numeric, 6);
      END IF;
      new_known := p_known - v_cons;
      new_value := p_value - value_moved;
    END IF;
  END IF;

  IF new_qty <= 0 THEN
    new_known := 0;
    new_value := 0;
  END IF;
  RETURN NEXT;
END;
$$;

-- ============================================================================
-- 2. Insumos: arquivamento, auditoria e imutabilidade de referência
-- ============================================================================
ALTER TABLE public.inventory_ingredients
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS archived_by uuid NULL;

UPDATE public.inventory_ingredients SET archived_at = updated_at WHERE NOT active AND archived_at IS NULL;

ALTER TABLE public.inventory_ingredients
  ADD CONSTRAINT inventory_ingredients_tenant_id_uidx UNIQUE (tenant_id, id);

COMMENT ON COLUMN public.inventory_ingredients.unit_cost_cents IS
  'DEPRECATED (MVP-18A): referência legada global, imutável. Valorização oficial: inventory_store_balances (tenant+loja+insumo).';

-- ============================================================================
-- 3. Saldos por loja: valorização, versão de concorrência e integridade de escopo
-- ============================================================================
ALTER TABLE public.inventory_store_balances
  ADD COLUMN IF NOT EXISTS known_cost_qty_milli bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS known_value_cents numeric(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS version bigint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS legacy_global_unit_cost_cents bigint NULL,
  ADD COLUMN IF NOT EXISTS valuation_updated_at timestamptz NULL;

ALTER TABLE public.inventory_store_balances
  ADD CONSTRAINT inventory_store_balances_known_nonneg_chk CHECK (known_cost_qty_milli >= 0 AND known_value_cents >= 0),
  ADD CONSTRAINT inventory_store_balances_known_le_qty_chk CHECK (known_cost_qty_milli <= GREATEST(current_qty_milli, 0)),
  ADD CONSTRAINT inventory_store_balances_known_value_chk CHECK (known_cost_qty_milli > 0 OR known_value_cents = 0),
  ADD CONSTRAINT inventory_store_balances_qty_range_chk CHECK (current_qty_milli BETWEEN -1000000000000000 AND 1000000000000000),
  ADD CONSTRAINT inventory_store_balances_tenant_ingredient_fk
    FOREIGN KEY (tenant_id, ingredient_id) REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT inventory_store_balances_tenant_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE;

ALTER TABLE public.inventory_store_balances
  ADD CONSTRAINT inventory_store_balances_tenant_store_ingredient_uidx UNIQUE (tenant_id, store_id, ingredient_id);

CREATE OR REPLACE FUNCTION public.inventory_balance_version_bump()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.store_id IS DISTINCT FROM OLD.store_id
     OR NEW.ingredient_id IS DISTINCT FROM OLD.ingredient_id THEN
    RAISE EXCEPTION 'inventory_balance_scope_immutable' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.current_qty_milli IS DISTINCT FROM OLD.current_qty_milli
     OR NEW.known_cost_qty_milli IS DISTINCT FROM OLD.known_cost_qty_milli
     OR NEW.known_value_cents IS DISTINCT FROM OLD.known_value_cents THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_store_balances_version_bump
  BEFORE UPDATE ON public.inventory_store_balances
  FOR EACH ROW EXECUTE FUNCTION public.inventory_balance_version_bump();

-- ============================================================================
-- 4. Apresentações de compra
-- ============================================================================
CREATE TABLE public.inventory_ingredient_presentations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  kind text NOT NULL DEFAULT 'other'
    CHECK (kind IN ('box', 'package', 'sack', 'bucket', 'bale', 'bottle', 'can', 'jar', 'other')),
  content_amount numeric(20,6) NOT NULL CHECK (content_amount > 0),
  content_unit text NOT NULL CHECK (content_unit IN ('g', 'kg', 'ml', 'l', 'unit')),
  base_qty_milli bigint NOT NULL CHECK (base_qty_milli > 0 AND base_qty_milli <= 1000000000000000),
  active boolean NOT NULL DEFAULT true,
  archived_at timestamptz NULL,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_presentations_tenant_id_uidx UNIQUE (tenant_id, id),
  CONSTRAINT inventory_presentations_ingredient_fk
    FOREIGN KEY (tenant_id, ingredient_id) REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT inventory_presentations_exact_conversion_chk
    CHECK (base_qty_milli::numeric = content_amount * public.inventory_unit_factor_milli(content_unit)::numeric)
);

CREATE UNIQUE INDEX inventory_presentations_active_name_uidx
  ON public.inventory_ingredient_presentations (tenant_id, ingredient_id, lower(btrim(name)))
  WHERE active;
CREATE INDEX inventory_presentations_ingredient_idx
  ON public.inventory_ingredient_presentations (tenant_id, ingredient_id, active);

-- ============================================================================
-- 5. Idempotência de operações compostas, aberturas, inventário físico
-- ============================================================================
CREATE TABLE public.inventory_operation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NULL,
  operation text NOT NULL,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK (char_length(request_hash) >= 16),
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_operation_requests_key_uidx UNIQUE (tenant_id, operation, idempotency_key)
);

CREATE TABLE public.inventory_openings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  movement_id uuid NOT NULL,
  qty_milli bigint NOT NULL CHECK (qty_milli >= 0),
  cost_status text NOT NULL CHECK (cost_status IN ('known', 'unknown', 'not_applicable')),
  total_value_cents bigint NULL CHECK (total_value_cents IS NULL OR total_value_cents >= 0),
  presentation_id uuid NULL,
  presentation_qty numeric(20,6) NULL CHECK (presentation_qty IS NULL OR presentation_qty > 0),
  notes text NULL,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_openings_scope_uidx UNIQUE (tenant_id, store_id, ingredient_id),
  CONSTRAINT inventory_openings_store_fk FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT inventory_openings_ingredient_fk FOREIGN KEY (tenant_id, ingredient_id) REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT inventory_openings_presentation_fk FOREIGN KEY (tenant_id, presentation_id) REFERENCES public.inventory_ingredient_presentations(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT inventory_openings_value_chk CHECK ((cost_status = 'known') = (total_value_cents IS NOT NULL))
);

CREATE TABLE public.inventory_count_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NULL CHECK (name IS NULL OR char_length(name) <= 120),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'canceled')),
  notes text NULL,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid NULL,
  closed_at timestamptz NULL,
  canceled_by uuid NULL,
  canceled_at timestamptz NULL,
  cancel_reason text NULL,
  summary jsonb NULL,
  CONSTRAINT inventory_count_sessions_scope_uidx UNIQUE (tenant_id, store_id, id),
  CONSTRAINT inventory_count_sessions_store_fk FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT inventory_count_sessions_state_chk CHECK (
    (status = 'open' AND closed_at IS NULL AND canceled_at IS NULL)
    OR (status = 'closed' AND closed_at IS NOT NULL AND canceled_at IS NULL)
    OR (status = 'canceled' AND canceled_at IS NOT NULL AND closed_at IS NULL)
  )
);
CREATE INDEX inventory_count_sessions_store_idx
  ON public.inventory_count_sessions (tenant_id, store_id, status, created_at DESC);

CREATE TABLE public.inventory_count_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  session_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  theoretical_qty_milli bigint NOT NULL,
  balance_version bigint NOT NULL,
  counted_qty_milli bigint NULL CHECK (counted_qty_milli IS NULL OR (counted_qty_milli >= 0 AND counted_qty_milli <= 1000000000000000)),
  counted_by uuid NULL,
  counted_at timestamptz NULL,
  diff_milli bigint NULL,
  reason text NULL CHECK (reason IS NULL OR char_length(reason) <= 240),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 500),
  movement_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_count_items_session_ingredient_uidx UNIQUE (session_id, ingredient_id),
  CONSTRAINT inventory_count_items_session_fk FOREIGN KEY (tenant_id, store_id, session_id)
    REFERENCES public.inventory_count_sessions(tenant_id, store_id, id) ON DELETE CASCADE,
  CONSTRAINT inventory_count_items_ingredient_fk FOREIGN KEY (tenant_id, ingredient_id)
    REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX inventory_count_items_ingredient_idx ON public.inventory_count_items (tenant_id, ingredient_id);

-- ============================================================================
-- 6. Movimentações: semântica nova, auditoria e imutabilidade
-- ============================================================================
DO $$
DECLARE v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.inventory_movements'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%movement_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.inventory_movements DROP CONSTRAINT %I', v_name);
  END LOOP;
END $$;

ALTER TABLE public.inventory_movements
  ADD COLUMN IF NOT EXISTS qty_before_milli bigint NULL,
  ADD COLUMN IF NOT EXISTS cost_status text NULL,
  ADD COLUMN IF NOT EXISTS value_delta_cents numeric(24,6) NULL,
  ADD COLUMN IF NOT EXISTS value_after_cents numeric(24,6) NULL,
  ADD COLUMN IF NOT EXISTS known_qty_after_milli bigint NULL,
  ADD COLUMN IF NOT EXISTS covered_qty_milli bigint NULL,
  ADD COLUMN IF NOT EXISTS presentation_id uuid NULL,
  ADD COLUMN IF NOT EXISTS presentation_qty numeric(20,6) NULL,
  ADD COLUMN IF NOT EXISTS count_session_id uuid NULL,
  ADD COLUMN IF NOT EXISTS reference_movement_id uuid NULL,
  ADD COLUMN IF NOT EXISTS source text NULL,
  ADD COLUMN IF NOT EXISTS balance_version bigint NULL;

UPDATE public.inventory_movements
SET qty_before_milli = balance_after_milli - qty_delta_milli,
    source = CASE WHEN order_id IS NOT NULL THEN 'order' ELSE 'manual' END
WHERE qty_before_milli IS NULL;

ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_movement_type_chk CHECK (
    movement_type IN ('entry', 'adjustment', 'loss', 'manual_out', 'order_consumption', 'order_reversal',
                      'opening', 'physical_count', 'valuation_correction')
  ),
  ADD CONSTRAINT inventory_movements_cost_status_chk CHECK (
    cost_status IS NULL OR cost_status IN ('known', 'partial', 'unknown', 'not_applicable')
  ),
  ADD CONSTRAINT inventory_movements_source_chk CHECK (
    source IS NULL OR source IN ('manual', 'order', 'opening', 'count', 'valuation')
  ),
  ADD CONSTRAINT inventory_movements_before_after_chk CHECK (
    qty_before_milli IS NULL OR qty_before_milli + qty_delta_milli = balance_after_milli
  ),
  ADD CONSTRAINT inventory_movements_tenant_ingredient_fk
    FOREIGN KEY (tenant_id, ingredient_id) REFERENCES public.inventory_ingredients(tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT inventory_movements_tenant_store_fk
    FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT inventory_movements_presentation_fk
    FOREIGN KEY (tenant_id, presentation_id) REFERENCES public.inventory_ingredient_presentations(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public.inventory_movements
  ADD CONSTRAINT inventory_movements_tenant_id_uidx UNIQUE (tenant_id, id);

ALTER TABLE public.inventory_openings
  ADD CONSTRAINT inventory_openings_movement_fk FOREIGN KEY (tenant_id, movement_id)
    REFERENCES public.inventory_movements(tenant_id, id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS inventory_movements_count_session_idx
  ON public.inventory_movements (tenant_id, count_session_id) WHERE count_session_id IS NOT NULL;

-- Eventos confirmados não podem ser editados nem excluídos diretamente.
-- Exceções: SET NULL de order_id pela FK e exclusões em cascata (tenant/loja).
CREATE OR REPLACE FUNCTION public.inventory_movements_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'inventory_movement_immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF pg_catalog.pg_trigger_depth() > 1
     AND NEW.order_id IS NULL AND OLD.order_id IS NOT NULL
     AND (to_jsonb(NEW) - 'order_id') = (to_jsonb(OLD) - 'order_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'inventory_movement_immutable' USING ERRCODE = 'P0001';
END;
$$;

CREATE TRIGGER inventory_movements_immutable_trg
  BEFORE UPDATE OR DELETE ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.inventory_movements_immutable();

-- Consumos de pedido: cobertura de custo explícita nos novos snapshots.
ALTER TABLE public.order_inventory_consumptions
  ADD COLUMN IF NOT EXISTS cost_coverage text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS unknown_cost_items integer NOT NULL DEFAULT 0;
ALTER TABLE public.order_inventory_consumptions
  ADD CONSTRAINT order_inventory_consumptions_cost_coverage_chk
    CHECK (cost_coverage IN ('legacy', 'complete', 'partial', 'unavailable'));

-- ============================================================================
-- 7. Triggers de guarda (insumos, apresentações, sessões)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_ingredients_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'ingredient_tenant_immutable' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.unit IS DISTINCT FROM OLD.unit OR NEW.unit_family IS DISTINCT FROM OLD.unit_family THEN
      IF EXISTS (SELECT 1 FROM public.inventory_recipe_items WHERE ingredient_id = OLD.id)
         OR EXISTS (
           SELECT 1 FROM public.inventory_store_balances
           WHERE ingredient_id = OLD.id
             AND (current_qty_milli <> 0 OR min_qty_milli <> 0 OR known_cost_qty_milli <> 0 OR known_value_cents <> 0)
         )
         OR EXISTS (SELECT 1 FROM public.inventory_openings WHERE ingredient_id = OLD.id)
         OR EXISTS (SELECT 1 FROM public.inventory_movements WHERE ingredient_id = OLD.id)
         OR EXISTS (SELECT 1 FROM public.inventory_ingredient_presentations WHERE ingredient_id = OLD.id)
         OR EXISTS (SELECT 1 FROM public.inventory_count_items WHERE ingredient_id = OLD.id) THEN
        RAISE EXCEPTION 'ingredient_unit_locked' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    IF NEW.unit_cost_cents IS DISTINCT FROM OLD.unit_cost_cents THEN
      RAISE EXCEPTION 'global_unit_cost_edit_disabled' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.active IS DISTINCT FROM OLD.active THEN
      IF NEW.active THEN
        NEW.archived_at := NULL;
        NEW.archived_by := NULL;
      ELSE
        NEW.archived_at := COALESCE(NEW.archived_at, now());
      END IF;
    END IF;
  ELSIF NEW.active = false AND NEW.archived_at IS NULL THEN
    NEW.archived_at := now();
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_ingredients_guard_trg
  BEFORE INSERT OR UPDATE ON public.inventory_ingredients
  FOR EACH ROW EXECUTE FUNCTION public.inventory_ingredients_guard();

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
        OR NEW.base_qty_milli IS DISTINCT FROM OLD.base_qty_milli)
       AND (EXISTS (SELECT 1 FROM public.inventory_movements WHERE presentation_id = OLD.id)
            OR EXISTS (SELECT 1 FROM public.inventory_openings WHERE presentation_id = OLD.id)) THEN
      RAISE EXCEPTION 'presentation_content_locked' USING ERRCODE = 'P0001';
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

CREATE TRIGGER inventory_presentations_guard_trg
  BEFORE INSERT OR UPDATE ON public.inventory_ingredient_presentations
  FOR EACH ROW EXECUTE FUNCTION public.inventory_presentations_guard();

CREATE OR REPLACE FUNCTION public.inventory_count_sessions_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'count_session_immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
    RAISE EXCEPTION 'count_session_scope_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_count_sessions_guard_trg
  BEFORE UPDATE OR DELETE ON public.inventory_count_sessions
  FOR EACH ROW EXECUTE FUNCTION public.inventory_count_sessions_guard();

CREATE OR REPLACE FUNCTION public.inventory_count_items_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_catalog.pg_trigger_depth() <= 1 THEN
      RAISE EXCEPTION 'count_session_immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  SELECT status INTO v_status FROM public.inventory_count_sessions WHERE id = OLD.session_id;
  IF v_status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.session_id IS DISTINCT FROM OLD.session_id OR NEW.ingredient_id IS DISTINCT FROM OLD.ingredient_id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
    RAISE EXCEPTION 'count_session_scope_immutable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_count_items_guard_trg
  BEFORE UPDATE OR DELETE ON public.inventory_count_items
  FOR EACH ROW EXECUTE FUNCTION public.inventory_count_items_guard();

-- ============================================================================
-- 8. Backfill conservador de valorização por loja (replay das evidências da própria loja)
--    Somente entradas COM custo registrado na própria loja geram custo conhecido.
--    O custo global legado é preservado apenas como referência (legacy_global_unit_cost_cents).
-- ============================================================================
DO $$
DECLARE
  b record;
  m record;
  s record;
  v_qty bigint;
  v_known bigint;
  v_val numeric;
  v_in_known bigint;
  v_in_val numeric;
BEGIN
  FOR b IN
    SELECT bal.id, bal.tenant_id, bal.store_id, bal.ingredient_id, bal.current_qty_milli, ing.unit_cost_cents
    FROM public.inventory_store_balances bal
    JOIN public.inventory_ingredients ing ON ing.id = bal.ingredient_id
  LOOP
    v_qty := 0; v_known := 0; v_val := 0;
    FOR m IN
      SELECT qty_delta_milli, movement_type, total_cost_cents
      FROM public.inventory_movements
      WHERE tenant_id = b.tenant_id AND store_id = b.store_id AND ingredient_id = b.ingredient_id
      ORDER BY created_at, id
    LOOP
      v_in_known := 0; v_in_val := 0;
      IF m.movement_type = 'entry' AND m.qty_delta_milli > 0 AND m.total_cost_cents IS NOT NULL THEN
        v_in_known := m.qty_delta_milli;
        v_in_val := m.total_cost_cents;
      END IF;
      SELECT * INTO s FROM public.inventory_valuation_step(v_qty, v_known, v_val, m.qty_delta_milli, v_in_known, v_in_val);
      v_qty := s.new_qty; v_known := s.new_known; v_val := s.new_value;
    END LOOP;
    IF v_qty <> b.current_qty_milli OR b.current_qty_milli <= 0 THEN
      v_known := 0; v_val := 0;
    END IF;
    UPDATE public.inventory_store_balances
    SET known_cost_qty_milli = v_known,
        known_value_cents = v_val,
        legacy_global_unit_cost_cents = NULLIF(b.unit_cost_cents, 0),
        valuation_updated_at = CASE WHEN v_known > 0 THEN now() ELSE NULL END
    WHERE id = b.id;
  END LOOP;
END $$;

-- ============================================================================
-- 9. Idempotência e helpers internos
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_request_begin(
  p_tenant_id uuid,
  p_store_id uuid,
  p_operation text,
  p_key uuid,
  p_hash text,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.inventory_operation_requests%ROWTYPE;
BEGIN
  IF p_key IS NULL OR p_hash IS NULL OR char_length(p_hash) < 16 THEN
    RAISE EXCEPTION 'idempotency_required' USING ERRCODE = 'P0001';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inv_req:' || p_tenant_id::text || ':' || p_operation || ':' || p_key::text, 0)
  );
  SELECT * INTO v_row
  FROM public.inventory_operation_requests
  WHERE tenant_id = p_tenant_id AND operation = p_operation AND idempotency_key = p_key;
  IF FOUND THEN
    IF v_row.request_hash <> p_hash OR v_row.store_id IS DISTINCT FROM p_store_id THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN v_row.result || pg_catalog.jsonb_build_object('replayed', true);
  END IF;
  INSERT INTO public.inventory_operation_requests (tenant_id, store_id, operation, idempotency_key, request_hash, created_by)
  VALUES (p_tenant_id, p_store_id, p_operation, p_key, p_hash, p_actor);
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.inventory_request_finish(
  p_tenant_id uuid,
  p_operation text,
  p_key uuid,
  p_result jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.inventory_operation_requests
  SET result = p_result
  WHERE tenant_id = p_tenant_id AND operation = p_operation AND idempotency_key = p_key;
  RETURN p_result || pg_catalog.jsonb_build_object('replayed', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.inventory_movement_json(p_mov public.inventory_movements, p_replayed boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'movementId', p_mov.id,
    'ingredientId', p_mov.ingredient_id,
    'movementType', p_mov.movement_type,
    'qtyDeltaMilli', p_mov.qty_delta_milli,
    'qtyBeforeMilli', p_mov.qty_before_milli,
    'balanceAfterMilli', p_mov.balance_after_milli,
    'unitCostCents', p_mov.unit_cost_cents,
    'totalCostCents', p_mov.total_cost_cents,
    'costStatus', p_mov.cost_status,
    'valueAfterCents', p_mov.value_after_cents::text,
    'knownCostQtyMilli', p_mov.known_qty_after_milli,
    'balanceVersion', p_mov.balance_version,
    'replayed', p_replayed
  )
$$;

-- ============================================================================
-- 10. Núcleo autoritativo de movimentação (lock, valorização, auditoria)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_post_movement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_movement_type text,
  p_delta bigint,
  p_reason text,
  p_in_total_cost_cents numeric,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_min_qty_milli bigint,
  p_source text,
  p_presentation_id uuid,
  p_presentation_qty numeric,
  p_count_session_id uuid,
  p_reference_movement_id uuid,
  p_allow_negative boolean,
  p_expected_version bigint
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ing public.inventory_ingredients%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_existing public.inventory_movements%ROWTYPE;
  v_mov public.inventory_movements%ROWTYPE;
  v_step record;
  v_in_known bigint := 0;
  v_in_value numeric := 0;
  v_factor bigint;
  v_status text;
  v_total_cents bigint;
  v_unit_cents bigint;
  v_new_min bigint;
  v_ver bigint;
  v_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF p_delta IS NULL OR p_delta > 1000000000000000 OR p_delta < -1000000000000000 THEN
    RAISE EXCEPTION 'inventory_quantity_out_of_range' USING ERRCODE = 'P0001';
  END IF;
  IF p_min_qty_milli IS NOT NULL AND (p_min_qty_milli < 0 OR p_min_qty_milli > 1000000000000000) THEN
    RAISE EXCEPTION 'invalid_min_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF p_in_total_cost_cents IS NOT NULL AND (p_in_total_cost_cents < 0 OR p_in_total_cost_cents > 10000000000000) THEN
    RAISE EXCEPTION 'invalid_cost' USING ERRCODE = 'P0001';
  END IF;
  IF p_in_total_cost_cents IS NOT NULL AND p_delta <= 0 THEN
    RAISE EXCEPTION 'cost_requires_inbound_quantity' USING ERRCODE = 'P0001';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('inv_mov:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
    );
    SELECT * INTO v_existing
    FROM public.inventory_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      IF p_request_hash IS NOT NULL AND v_existing.request_hash IS NOT NULL AND v_existing.request_hash <> p_request_hash THEN
        RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
      END IF;
      RETURN public.inventory_movement_json(v_existing, true);
    END IF;
  END IF;

  SELECT * INTO v_ing
  FROM public.inventory_ingredients
  WHERE id = p_ingredient_id AND tenant_id = p_tenant_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
  VALUES (p_tenant_id, p_store_id, p_ingredient_id, 0, COALESCE(p_min_qty_milli, 0))
  ON CONFLICT (store_id, ingredient_id) DO NOTHING;

  SELECT * INTO v_bal
  FROM public.inventory_store_balances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id
  FOR UPDATE;

  IF p_expected_version IS NOT NULL AND v_bal.version <> p_expected_version THEN
    RAISE EXCEPTION 'balance_version_conflict' USING ERRCODE = 'P0001';
  END IF;

  IF p_in_total_cost_cents IS NOT NULL THEN
    v_in_known := p_delta;
    v_in_value := p_in_total_cost_cents;
  END IF;

  SELECT * INTO v_step FROM public.inventory_valuation_step(
    v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, p_delta, v_in_known, v_in_value
  );

  IF NOT p_allow_negative AND p_delta < 0 AND v_step.new_qty < 0 THEN
    RAISE EXCEPTION 'insufficient_inventory' USING ERRCODE = 'P0001';
  END IF;

  v_new_min := COALESCE(p_min_qty_milli, v_bal.min_qty_milli);
  v_factor := public.inventory_unit_factor_milli(v_ing.unit);

  IF p_delta > 0 THEN
    IF p_in_total_cost_cents IS NULL THEN
      v_status := 'unknown';
    ELSE
      v_status := 'known';
      v_total_cents := ROUND(p_in_total_cost_cents)::bigint;
      v_unit_cents := ROUND(p_in_total_cost_cents * v_factor::numeric / p_delta::numeric)::bigint;
    END IF;
  ELSIF p_delta < 0 THEN
    IF v_step.covered_qty = 0 THEN
      v_status := 'unknown';
    ELSIF v_step.covered_qty < -p_delta OR v_bal.known_cost_qty_milli < v_bal.current_qty_milli THEN
      v_status := 'partial';
    ELSE
      v_status := 'known';
    END IF;
    IF v_step.covered_qty > 0 THEN
      v_total_cents := ROUND(v_step.value_moved)::bigint;
      v_unit_cents := ROUND(v_step.value_moved * v_factor::numeric / v_step.covered_qty::numeric)::bigint;
    END IF;
  ELSE
    v_status := 'not_applicable';
  END IF;

  UPDATE public.inventory_store_balances
  SET current_qty_milli = v_step.new_qty,
      known_cost_qty_milli = v_step.new_known,
      known_value_cents = v_step.new_value,
      min_qty_milli = v_new_min,
      valuation_updated_at = CASE WHEN p_delta <> 0 THEN now() ELSE valuation_updated_at END,
      updated_at = now()
  WHERE id = v_bal.id
  RETURNING version INTO v_ver;

  INSERT INTO public.inventory_movements (
    tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli,
    unit_cost_cents, total_cost_cents, reason, actor_user_id, idempotency_key, request_hash,
    qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
    covered_qty_milli, presentation_id, presentation_qty, count_session_id, reference_movement_id,
    source, balance_version
  ) VALUES (
    p_tenant_id, p_store_id, p_ingredient_id, p_movement_type, p_delta, v_step.new_qty,
    v_unit_cents, v_total_cents, v_reason, p_actor, p_idempotency_key, p_request_hash,
    v_bal.current_qty_milli, v_status,
    CASE WHEN p_delta >= 0 THEN v_step.value_moved ELSE -v_step.value_moved END,
    v_step.new_value, v_step.new_known,
    v_step.covered_qty, p_presentation_id, p_presentation_qty, p_count_session_id, p_reference_movement_id,
    p_source, v_ver
  )
  RETURNING * INTO v_mov;

  RETURN public.inventory_movement_json(v_mov, false) || pg_catalog.jsonb_build_object('minQtyMilli', v_new_min);
END;
$$;

-- ============================================================================
-- 11. Movimentação manual (assinatura preservada; semântica por loja)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_inventory_movement(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_movement_type text,
  p_qty_delta_milli bigint,
  p_reason text DEFAULT NULL,
  p_unit_cost_cents bigint DEFAULT NULL,
  p_total_cost_cents bigint DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_request_hash text DEFAULT NULL,
  p_min_qty_milli bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ing public.inventory_ingredients%ROWTYPE;
  v_total numeric;
BEGIN
  IF p_movement_type NOT IN ('entry', 'adjustment', 'loss', 'manual_out') THEN
    RAISE EXCEPTION 'invalid_movement_type' USING ERRCODE = 'P0001';
  END IF;
  IF p_qty_delta_milli IS NULL OR p_qty_delta_milli = 0 THEN
    RAISE EXCEPTION 'invalid_movement_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF p_movement_type = 'entry' AND p_qty_delta_milli <= 0 THEN
    RAISE EXCEPTION 'invalid_entry_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF p_movement_type IN ('loss', 'manual_out') AND p_qty_delta_milli >= 0 THEN
    RAISE EXCEPTION 'invalid_outbound_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF p_movement_type <> 'entry' AND (p_unit_cost_cents IS NOT NULL OR p_total_cost_cents IS NOT NULL) THEN
    RAISE EXCEPTION 'cost_requires_entry' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_ing FROM public.inventory_ingredients WHERE id = p_ingredient_id AND tenant_id = p_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF p_movement_type = 'entry' AND NOT v_ing.active THEN
    RAISE EXCEPTION 'ingredient_archived' USING ERRCODE = 'P0001';
  END IF;

  IF p_movement_type = 'entry' THEN
    IF p_total_cost_cents IS NOT NULL THEN
      v_total := p_total_cost_cents;
    ELSIF p_unit_cost_cents IS NOT NULL THEN
      v_total := ROUND(p_qty_delta_milli::numeric * p_unit_cost_cents::numeric / public.inventory_unit_factor_milli(v_ing.unit)::numeric);
    END IF;
  END IF;

  RETURN public.inventory_post_movement(
    p_tenant_id, p_store_id, p_ingredient_id, p_movement_type, p_qty_delta_milli, p_reason,
    v_total, p_actor_user_id, p_idempotency_key, p_request_hash, p_min_qty_milli,
    'manual', NULL, NULL, NULL, NULL, false, NULL
  );
END;
$$;

-- ============================================================================
-- 12. Estoque mínimo por loja (operação isolada, sem tocar em saldo/versão)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_inventory_min_qty(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_min_qty_milli bigint
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_min_qty_milli IS NULL OR p_min_qty_milli < 0 OR p_min_qty_milli > 1000000000000000 THEN
    RAISE EXCEPTION 'invalid_min_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.inventory_ingredients WHERE id = p_ingredient_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
  VALUES (p_tenant_id, p_store_id, p_ingredient_id, 0, p_min_qty_milli)
  ON CONFLICT (store_id, ingredient_id) DO UPDATE
    SET min_qty_milli = EXCLUDED.min_qty_milli, updated_at = now();
  RETURN pg_catalog.jsonb_build_object('ingredientId', p_ingredient_id, 'minQtyMilli', p_min_qty_milli);
END;
$$;

-- ============================================================================
-- 13. Apresentações (conversão autoritativa)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_presentation_base_qty(p_amount numeric, p_unit text)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_base numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid_presentation_amount' USING ERRCODE = 'P0001';
  END IF;
  v_base := p_amount * public.inventory_unit_factor_milli(p_unit)::numeric;
  IF v_base <> TRUNC(v_base) THEN
    RAISE EXCEPTION 'inexact_conversion' USING ERRCODE = 'P0001';
  END IF;
  IF v_base > 1000000000000000 THEN
    RAISE EXCEPTION 'presentation_out_of_range' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_base::bigint;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_inventory_presentation(
  p_tenant_id uuid,
  p_ingredient_id uuid,
  p_presentation_id uuid,
  p_name text,
  p_kind text,
  p_content_amount numeric,
  p_content_unit text,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base bigint;
  v_row public.inventory_ingredient_presentations%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.inventory_ingredients WHERE id = p_ingredient_id AND tenant_id = p_tenant_id FOR SHARE) THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  v_base := public.inventory_presentation_base_qty(p_content_amount, p_content_unit);
  IF p_presentation_id IS NULL THEN
    INSERT INTO public.inventory_ingredient_presentations
      (tenant_id, ingredient_id, name, kind, content_amount, content_unit, base_qty_milli, created_by)
    VALUES (p_tenant_id, p_ingredient_id, pg_catalog.btrim(p_name), COALESCE(p_kind, 'other'), p_content_amount, p_content_unit, v_base, p_actor)
    RETURNING * INTO v_row;
  ELSE
    UPDATE public.inventory_ingredient_presentations
    SET name = pg_catalog.btrim(p_name), kind = COALESCE(p_kind, kind),
        content_amount = p_content_amount, content_unit = p_content_unit, base_qty_milli = v_base
    WHERE id = p_presentation_id AND tenant_id = p_tenant_id AND ingredient_id = p_ingredient_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'presentation_not_found' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id, 'ingredientId', v_row.ingredient_id, 'name', v_row.name, 'kind', v_row.kind,
    'contentAmount', v_row.content_amount::text, 'contentUnit', v_row.content_unit,
    'baseQtyMilli', v_row.base_qty_milli, 'active', v_row.active
  );
END;
$$;

-- ============================================================================
-- 14. Abertura de estoque
-- ============================================================================
CREATE OR REPLACE FUNCTION public.inventory_open_stock_internal(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_qty_milli bigint,
  p_cost_known boolean,
  p_total_cost_cents bigint,
  p_presentation_id uuid,
  p_presentation_qty numeric,
  p_notes text,
  p_min_qty_milli bigint,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ing public.inventory_ingredients%ROWTYPE;
  v_pres public.inventory_ingredient_presentations%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_res jsonb;
  v_mov_id uuid;
  v_cost numeric;
  v_status text;
BEGIN
  IF p_qty_milli IS NULL OR p_qty_milli < 0 OR p_qty_milli > 1000000000000000 THEN
    RAISE EXCEPTION 'invalid_opening_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF p_cost_known IS NULL THEN
    RAISE EXCEPTION 'opening_cost_status_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_cost_known AND p_qty_milli > 0 AND (p_total_cost_cents IS NULL OR p_total_cost_cents < 0 OR p_total_cost_cents > 10000000000000) THEN
    RAISE EXCEPTION 'invalid_opening_cost' USING ERRCODE = 'P0001';
  END IF;
  IF NOT p_cost_known AND p_total_cost_cents IS NOT NULL THEN
    RAISE EXCEPTION 'opening_cost_conflict' USING ERRCODE = 'P0001';
  END IF;
  IF p_qty_milli = 0 AND p_total_cost_cents IS NOT NULL AND p_total_cost_cents <> 0 THEN
    RAISE EXCEPTION 'opening_cost_conflict' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_ing FROM public.inventory_ingredients WHERE id = p_ingredient_id AND tenant_id = p_tenant_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF NOT v_ing.active THEN
    RAISE EXCEPTION 'ingredient_archived' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;

  IF p_presentation_id IS NOT NULL OR p_presentation_qty IS NOT NULL THEN
    IF p_presentation_id IS NULL OR p_presentation_qty IS NULL OR p_presentation_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_presentation_quantity' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO v_pres FROM public.inventory_ingredient_presentations
    WHERE id = p_presentation_id AND tenant_id = p_tenant_id AND ingredient_id = p_ingredient_id AND active
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'presentation_not_found' USING ERRCODE = 'P0001';
    END IF;
    IF p_presentation_qty * v_pres.base_qty_milli::numeric <> p_qty_milli::numeric THEN
      RAISE EXCEPTION 'presentation_quantity_mismatch' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
  VALUES (p_tenant_id, p_store_id, p_ingredient_id, 0, COALESCE(p_min_qty_milli, 0))
  ON CONFLICT (store_id, ingredient_id) DO NOTHING;

  SELECT * INTO v_bal FROM public.inventory_store_balances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id
  FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.inventory_openings WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id) THEN
    RAISE EXCEPTION 'opening_already_exists' USING ERRCODE = 'P0001';
  END IF;
  IF v_bal.current_qty_milli <> 0 OR EXISTS (
    SELECT 1 FROM public.inventory_movements
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id
  ) THEN
    RAISE EXCEPTION 'opening_history_exists' USING ERRCODE = 'P0001';
  END IF;

  v_cost := CASE WHEN p_cost_known AND p_qty_milli > 0 THEN p_total_cost_cents::numeric ELSE NULL END;
  v_res := public.inventory_post_movement(
    p_tenant_id, p_store_id, p_ingredient_id, 'opening', p_qty_milli,
    COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), 'Abertura de estoque'),
    v_cost, p_actor, NULL, NULL, p_min_qty_milli, 'opening', p_presentation_id, p_presentation_qty,
    NULL, NULL, false, NULL
  );
  v_mov_id := (v_res->>'movementId')::uuid;
  v_status := CASE WHEN p_qty_milli = 0 THEN 'not_applicable' WHEN p_cost_known THEN 'known' ELSE 'unknown' END;

  INSERT INTO public.inventory_openings (
    tenant_id, store_id, ingredient_id, movement_id, qty_milli, cost_status, total_value_cents,
    presentation_id, presentation_qty, notes, created_by
  ) VALUES (
    p_tenant_id, p_store_id, p_ingredient_id, v_mov_id, p_qty_milli, v_status,
    CASE WHEN v_status = 'known' THEN p_total_cost_cents ELSE NULL END,
    p_presentation_id, p_presentation_qty, NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), p_actor
  );
  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.open_inventory_stock(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_qty_milli bigint,
  p_cost_known boolean,
  p_total_cost_cents bigint,
  p_presentation_id uuid,
  p_presentation_qty numeric,
  p_notes text,
  p_min_qty_milli bigint,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_replay jsonb;
  v_res jsonb;
BEGIN
  v_replay := public.inventory_request_begin(p_tenant_id, p_store_id, 'open_stock', p_idempotency_key, p_request_hash, p_actor);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;
  v_res := public.inventory_open_stock_internal(
    p_tenant_id, p_store_id, p_ingredient_id, p_qty_milli, p_cost_known, p_total_cost_cents,
    p_presentation_id, p_presentation_qty, p_notes, p_min_qty_milli, p_actor
  );
  RETURN public.inventory_request_finish(p_tenant_id, 'open_stock', p_idempotency_key, v_res);
END;
$$;

-- ============================================================================
-- 15. Cadastro atômico (insumo + saldo + apresentações + abertura opcional)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_inventory_ingredient(
  p_tenant_id uuid,
  p_store_id uuid,
  p_actor uuid,
  p_payload jsonb,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_replay jsonb;
  v_name text := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'name', '')), '');
  v_code text := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'internalCode', '')), '');
  v_unit text := p_payload->>'unit';
  v_min bigint := COALESCE(NULLIF(p_payload->>'minQtyMilli', '')::bigint, 0);
  v_ing_id uuid;
  v_pres jsonb;
  v_pres_ids uuid[] := ARRAY[]::uuid[];
  v_pres_row jsonb;
  v_open jsonb := p_payload->'opening';
  v_open_pres uuid := NULL;
  v_open_res jsonb := NULL;
  v_idx integer;
  v_result jsonb;
  v_pres_out jsonb := '[]'::jsonb;
BEGIN
  v_replay := public.inventory_request_begin(p_tenant_id, p_store_id, 'create_ingredient', p_idempotency_key, p_request_hash, p_actor);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;
  IF v_name IS NULL OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'invalid_ingredient_name' USING ERRCODE = 'P0001';
  END IF;
  IF v_unit IS NULL OR v_unit NOT IN ('g', 'kg', 'ml', 'l', 'unit') THEN
    RAISE EXCEPTION 'invalid_inventory_unit' USING ERRCODE = 'P0001';
  END IF;
  IF v_min < 0 OR v_min > 1000000000000000 THEN
    RAISE EXCEPTION 'invalid_min_quantity' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(COALESCE(p_payload->'presentations', '[]'::jsonb)) <> 'array'
     OR jsonb_array_length(COALESCE(p_payload->'presentations', '[]'::jsonb)) > 20 THEN
    RAISE EXCEPTION 'invalid_presentations' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.inventory_ingredients (tenant_id, name, internal_code, unit, unit_family, unit_cost_cents, active)
  VALUES (p_tenant_id, v_name, v_code, v_unit, public.inventory_unit_family(v_unit), 0, true)
  RETURNING id INTO v_ing_id;

  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
  VALUES (p_tenant_id, p_store_id, v_ing_id, 0, v_min);

  FOR v_pres IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'presentations', '[]'::jsonb)) LOOP
    v_pres_row := public.upsert_inventory_presentation(
      p_tenant_id, v_ing_id, NULL, v_pres->>'name', v_pres->>'kind',
      (v_pres->>'contentAmount')::numeric, v_pres->>'contentUnit', p_actor
    );
    v_pres_ids := array_append(v_pres_ids, (v_pres_row->>'id')::uuid);
    v_pres_out := v_pres_out || jsonb_build_array(v_pres_row);
  END LOOP;

  IF v_open IS NOT NULL AND jsonb_typeof(v_open) = 'object' THEN
    IF v_open->>'presentationIndex' IS NOT NULL THEN
      v_idx := (v_open->>'presentationIndex')::integer;
      IF v_idx < 0 OR v_idx >= COALESCE(array_length(v_pres_ids, 1), 0) THEN
        RAISE EXCEPTION 'presentation_not_found' USING ERRCODE = 'P0001';
      END IF;
      v_open_pres := v_pres_ids[v_idx + 1];
    END IF;
    v_open_res := public.inventory_open_stock_internal(
      p_tenant_id, p_store_id, v_ing_id,
      (v_open->>'qtyMilli')::bigint,
      (v_open->>'costKnown')::boolean,
      NULLIF(v_open->>'totalCostCents', '')::bigint,
      v_open_pres,
      NULLIF(v_open->>'presentationQty', '')::numeric,
      v_open->>'notes', NULL, p_actor
    );
  END IF;

  v_result := pg_catalog.jsonb_build_object(
    'ingredientId', v_ing_id,
    'presentations', v_pres_out,
    'opening', v_open_res
  );
  RETURN public.inventory_request_finish(p_tenant_id, 'create_ingredient', p_idempotency_key, v_result);
END;
$$;

-- ============================================================================
-- 16. Valorização posterior do saldo físico (sem movimentação financeira)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.correct_inventory_valuation(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_id uuid,
  p_total_value_cents bigint,
  p_expected_version bigint,
  p_reason text,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_replay jsonb;
  v_ing public.inventory_ingredients%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_mov public.inventory_movements%ROWTYPE;
  v_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
  v_ver bigint;
  v_res jsonb;
  v_factor bigint;
BEGIN
  v_replay := public.inventory_request_begin(p_tenant_id, p_store_id, 'valuation', p_idempotency_key, p_request_hash, p_actor);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;
  IF p_total_value_cents IS NULL OR p_total_value_cents < 0 OR p_total_value_cents > 10000000000000 THEN
    RAISE EXCEPTION 'invalid_cost' USING ERRCODE = 'P0001';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION 'reason_required' USING ERRCODE = 'P0001';
  END IF;
  IF p_expected_version IS NULL THEN
    RAISE EXCEPTION 'expected_version_required' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_ing FROM public.inventory_ingredients WHERE id = p_ingredient_id AND tenant_id = p_tenant_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ingredient_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_bal FROM public.inventory_store_balances
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'balance_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_bal.version <> p_expected_version THEN
    RAISE EXCEPTION 'balance_version_conflict' USING ERRCODE = 'P0001';
  END IF;
  IF v_bal.current_qty_milli <= 0 THEN
    RAISE EXCEPTION 'valuation_requires_positive_balance' USING ERRCODE = 'P0001';
  END IF;
  v_factor := public.inventory_unit_factor_milli(v_ing.unit);

  UPDATE public.inventory_store_balances
  SET known_cost_qty_milli = v_bal.current_qty_milli,
      known_value_cents = p_total_value_cents,
      valuation_updated_at = now(),
      updated_at = now()
  WHERE id = v_bal.id
  RETURNING version INTO v_ver;

  INSERT INTO public.inventory_movements (
    tenant_id, store_id, ingredient_id, movement_type, qty_delta_milli, balance_after_milli,
    unit_cost_cents, total_cost_cents, reason, actor_user_id, qty_before_milli, cost_status,
    value_delta_cents, value_after_cents, known_qty_after_milli, covered_qty_milli, source, balance_version
  ) VALUES (
    p_tenant_id, p_store_id, p_ingredient_id, 'valuation_correction', 0, v_bal.current_qty_milli,
    ROUND(p_total_value_cents::numeric * v_factor::numeric / v_bal.current_qty_milli::numeric)::bigint,
    p_total_value_cents, v_reason, p_actor, v_bal.current_qty_milli, 'known',
    p_total_value_cents::numeric - v_bal.known_value_cents, p_total_value_cents::numeric,
    v_bal.current_qty_milli, v_bal.current_qty_milli, 'valuation', v_ver
  )
  RETURNING * INTO v_mov;

  v_res := public.inventory_movement_json(v_mov, false);
  RETURN public.inventory_request_finish(p_tenant_id, 'valuation', p_idempotency_key, v_res);
END;
$$;

-- ============================================================================
-- 17. Inventário físico
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_inventory_count_session(
  p_tenant_id uuid,
  p_store_id uuid,
  p_ingredient_ids uuid[],
  p_name text,
  p_notes text,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_replay jsonb;
  v_ids uuid[];
  v_session_id uuid;
  v_valid integer;
  v_res jsonb;
BEGIN
  v_replay := public.inventory_request_begin(p_tenant_id, p_store_id, 'count_create', p_idempotency_key, p_request_hash, p_actor);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_ingredient_ids) AS x;
  IF v_ids IS NULL OR array_length(v_ids, 1) < 1 OR array_length(v_ids, 1) > 500 THEN
    RAISE EXCEPTION 'invalid_count_selection' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id AND tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*) INTO v_valid
  FROM public.inventory_ingredients
  WHERE tenant_id = p_tenant_id AND id = ANY (v_ids) AND active;
  IF v_valid <> array_length(v_ids, 1) THEN
    RAISE EXCEPTION 'count_ingredient_invalid' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
  SELECT p_tenant_id, p_store_id, i, 0, 0 FROM unnest(v_ids) AS i
  ON CONFLICT (store_id, ingredient_id) DO NOTHING;

  INSERT INTO public.inventory_count_sessions (tenant_id, store_id, name, notes, created_by)
  VALUES (p_tenant_id, p_store_id, NULLIF(pg_catalog.btrim(COALESCE(p_name, '')), ''),
          NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), ''), p_actor)
  RETURNING id INTO v_session_id;

  INSERT INTO public.inventory_count_items (tenant_id, store_id, session_id, ingredient_id, theoretical_qty_milli, balance_version)
  SELECT p_tenant_id, p_store_id, v_session_id, b.ingredient_id, b.current_qty_milli, b.version
  FROM public.inventory_store_balances b
  WHERE b.tenant_id = p_tenant_id AND b.store_id = p_store_id AND b.ingredient_id = ANY (v_ids);

  v_res := pg_catalog.jsonb_build_object('sessionId', v_session_id, 'itemsCount', array_length(v_ids, 1));
  RETURN public.inventory_request_finish(p_tenant_id, 'count_create', p_idempotency_key, v_res);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_inventory_count_item(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_ingredient_id uuid,
  p_counted_qty_milli bigint,
  p_reason text,
  p_notes text,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess public.inventory_count_sessions%ROWTYPE;
  v_item public.inventory_count_items%ROWTYPE;
BEGIN
  IF p_counted_qty_milli IS NOT NULL AND (p_counted_qty_milli < 0 OR p_counted_qty_milli > 1000000000000000) THEN
    RAISE EXCEPTION 'invalid_counted_quantity' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_sess FROM public.inventory_count_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_session_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_sess.status <> 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.inventory_count_items
  SET counted_qty_milli = p_counted_qty_milli,
      counted_by = CASE WHEN p_counted_qty_milli IS NULL THEN NULL ELSE p_actor END,
      counted_at = CASE WHEN p_counted_qty_milli IS NULL THEN NULL ELSE now() END,
      reason = NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), ''),
      notes = NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '')
  WHERE session_id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = p_ingredient_id
  RETURNING * INTO v_item;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_item_not_found' USING ERRCODE = 'P0001';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ingredientId', v_item.ingredient_id,
    'theoreticalQtyMilli', v_item.theoretical_qty_milli,
    'countedQtyMilli', v_item.counted_qty_milli
  );
END;
$$;

-- Re-snapshot dos itens cujo saldo mudou desde a abertura (limpa a contagem para revisão).
CREATE OR REPLACE FUNCTION public.refresh_inventory_count_items(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_actor uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess public.inventory_count_sessions%ROWTYPE;
  v_ids uuid[];
BEGIN
  SELECT * INTO v_sess FROM public.inventory_count_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_session_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_sess.status <> 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  WITH upd AS (
    UPDATE public.inventory_count_items i
    SET theoretical_qty_milli = b.current_qty_milli,
        balance_version = b.version,
        counted_qty_milli = NULL, counted_by = NULL, counted_at = NULL, diff_milli = NULL
    FROM public.inventory_store_balances b
    WHERE i.session_id = p_session_id AND i.tenant_id = p_tenant_id AND i.store_id = p_store_id
      AND b.tenant_id = i.tenant_id AND b.store_id = i.store_id AND b.ingredient_id = i.ingredient_id
      AND b.version <> i.balance_version
    RETURNING i.ingredient_id
  )
  SELECT COALESCE(array_agg(ingredient_id), ARRAY[]::uuid[]) INTO v_ids FROM upd;
  RETURN pg_catalog.jsonb_build_object('refreshedIngredientIds', to_jsonb(v_ids), 'refreshedCount', COALESCE(array_length(v_ids, 1), 0));
END;
$$;

CREATE OR REPLACE FUNCTION public.close_inventory_count_session(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_actor uuid,
  p_idempotency_key uuid,
  p_request_hash text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_replay jsonb;
  v_sess public.inventory_count_sessions%ROWTYPE;
  v_item public.inventory_count_items%ROWTYPE;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_missing integer;
  v_conflicts uuid[] := ARRAY[]::uuid[];
  v_diff bigint;
  v_mov jsonb;
  v_adjusted integer := 0;
  v_unchanged integer := 0;
  v_res jsonb;
BEGIN
  v_replay := public.inventory_request_begin(p_tenant_id, p_store_id, 'count_close', p_idempotency_key, p_request_hash, p_actor);
  IF v_replay IS NOT NULL THEN
    RETURN v_replay;
  END IF;
  SELECT * INTO v_sess FROM public.inventory_count_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_session_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_sess.status <> 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*) INTO v_missing FROM public.inventory_count_items
  WHERE session_id = p_session_id AND counted_qty_milli IS NULL;
  IF v_missing > 0 THEN
    RAISE EXCEPTION 'count_incomplete:%', v_missing USING ERRCODE = 'P0001';
  END IF;

  -- Locks consistentes (ordem por insumo) somente dentro desta transação curta.
  FOR v_item IN
    SELECT * FROM public.inventory_count_items WHERE session_id = p_session_id ORDER BY ingredient_id
  LOOP
    PERFORM 1 FROM public.inventory_ingredients WHERE id = v_item.ingredient_id AND tenant_id = p_tenant_id FOR SHARE;
    SELECT * INTO v_bal FROM public.inventory_store_balances
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND ingredient_id = v_item.ingredient_id
    FOR UPDATE;
    IF NOT FOUND OR v_bal.version <> v_item.balance_version OR v_bal.current_qty_milli <> v_item.theoretical_qty_milli THEN
      v_conflicts := array_append(v_conflicts, v_item.ingredient_id);
    END IF;
  END LOOP;
  IF array_length(v_conflicts, 1) > 0 THEN
    RAISE EXCEPTION 'count_conflict:%', array_to_string(v_conflicts, ',') USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN
    SELECT * FROM public.inventory_count_items WHERE session_id = p_session_id ORDER BY ingredient_id
  LOOP
    v_diff := v_item.counted_qty_milli - v_item.theoretical_qty_milli;
    IF v_diff = 0 THEN
      UPDATE public.inventory_count_items SET diff_milli = 0 WHERE id = v_item.id;
      v_unchanged := v_unchanged + 1;
    ELSE
      IF v_item.reason IS NULL OR char_length(pg_catalog.btrim(v_item.reason)) < 2 THEN
        RAISE EXCEPTION 'count_reason_required:%', v_item.ingredient_id USING ERRCODE = 'P0001';
      END IF;
      v_mov := public.inventory_post_movement(
        p_tenant_id, p_store_id, v_item.ingredient_id, 'physical_count', v_diff, v_item.reason,
        NULL, p_actor, NULL, NULL, NULL, 'count', NULL, NULL, p_session_id, NULL, true, v_item.balance_version
      );
      UPDATE public.inventory_count_items
      SET diff_milli = v_diff, movement_id = (v_mov->>'movementId')::uuid
      WHERE id = v_item.id;
      v_adjusted := v_adjusted + 1;
    END IF;
  END LOOP;

  v_res := pg_catalog.jsonb_build_object('sessionId', p_session_id, 'adjustedCount', v_adjusted, 'unchangedCount', v_unchanged);
  UPDATE public.inventory_count_sessions
  SET status = 'closed', closed_by = p_actor, closed_at = now(), summary = v_res
  WHERE id = p_session_id;
  RETURN public.inventory_request_finish(p_tenant_id, 'count_close', p_idempotency_key, v_res);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_inventory_count_session(
  p_tenant_id uuid,
  p_store_id uuid,
  p_session_id uuid,
  p_actor uuid,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess public.inventory_count_sessions%ROWTYPE;
BEGIN
  SELECT * INTO v_sess FROM public.inventory_count_sessions
  WHERE id = p_session_id AND tenant_id = p_tenant_id AND store_id = p_store_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'count_session_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_sess.status = 'canceled' THEN
    RETURN pg_catalog.jsonb_build_object('sessionId', p_session_id, 'status', 'canceled', 'replayed', true);
  END IF;
  IF v_sess.status <> 'open' THEN
    RAISE EXCEPTION 'count_session_not_open' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.inventory_count_sessions
  SET status = 'canceled', canceled_by = p_actor, canceled_at = now(),
      cancel_reason = NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '')
  WHERE id = p_session_id;
  RETURN pg_catalog.jsonb_build_object('sessionId', p_session_id, 'status', 'canceled', 'replayed', false);
END;
$$;

-- ============================================================================
-- 18. Consumo por pedido: valorização por loja e cobertura de custo explícita
--     Patch estrito sobre a definição vigente (MVP-17 + MVP-17.2), preservando combos,
--     adicionais e pizzas fracionadas. Falha fechada se a definição divergir.
-- ============================================================================
DO $do$
DECLARE
  body text;
  original text;
  v_start integer;
  v_end integer;
  v_new_loop text;
BEGIN
  SELECT pg_get_functiondef('public.apply_order_inventory_consumption(uuid,uuid,uuid,uuid)'::regprocedure) INTO body;
  body := replace(body, chr(13), '');
  original := body;

  body := replace(body,
    E'  v_has_items boolean := false;\nBEGIN\n',
    E'  v_has_items boolean := false;\n  v_step record;\n  v_cov_qty bigint;\n  v_ver bigint;\n  v_cost_status text;\n  v_unit_cost_cents bigint;\n  v_known_items integer := 0;\n  v_partial_items integer := 0;\n  v_unknown_items integer := 0;\nBEGIN\n');

  v_start := position(E'    v_new_qty := v_bal.current_qty_milli - v_row.total_qty_milli;\n' IN body);
  v_end := position(E'  END LOOP;\n\n  IF v_has_items THEN' IN body);
  IF v_start = 0 OR v_end = 0 OR v_end < v_start THEN
    RAISE EXCEPTION 'mvp18a_apply_consumption_patch_failed: markers';
  END IF;

  v_new_loop := $loop$
    SELECT * INTO v_step FROM public.inventory_valuation_step(
      v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents,
      -v_row.total_qty_milli, 0, 0
    );
    v_new_qty := v_step.new_qty;
    v_cov_qty := v_step.covered_qty;
    v_unit_factor := public.inventory_unit_factor_milli(v_row.ingredient_unit);
    IF v_cov_qty = 0 THEN
      v_cost_status := 'unknown';
      v_unknown_items := v_unknown_items + 1;
      v_item_cost_cents := NULL;
      v_unit_cost_cents := NULL;
    ELSE
      IF v_cov_qty < v_row.total_qty_milli OR v_bal.known_cost_qty_milli < v_bal.current_qty_milli THEN
        v_cost_status := 'partial';
        v_partial_items := v_partial_items + 1;
      ELSE
        v_cost_status := 'known';
        v_known_items := v_known_items + 1;
      END IF;
      v_item_cost_cents := ROUND(v_step.value_moved)::bigint;
      v_unit_cost_cents := ROUND(v_step.value_moved * v_unit_factor::numeric / v_cov_qty::numeric)::bigint;
    END IF;
    v_total_cost_cents := v_total_cost_cents + COALESCE(v_item_cost_cents, 0);

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_new_qty,
        known_cost_qty_milli = v_step.new_known,
        known_value_cents = v_step.new_value,
        valuation_updated_at = now(),
        updated_at = now()
    WHERE id = v_bal.id
    RETURNING version INTO v_ver;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type,
      qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
      reason, order_id, actor_user_id,
      qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
      covered_qty_milli, source, balance_version
    ) VALUES (
      p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption',
      -v_row.total_qty_milli, v_new_qty, v_unit_cost_cents, v_item_cost_cents,
      'Baixa automática por confirmação do pedido', p_order_id, p_actor_id,
      v_bal.current_qty_milli, v_cost_status, -v_step.value_moved, v_step.new_value, v_step.new_known,
      v_cov_qty, 'order', v_ver
    );

    v_snapshot := v_snapshot || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'ingredientId', v_row.ingredient_id,
        'ingredientName', v_row.ingredient_name,
        'unit', v_row.ingredient_unit,
        'quantityMilli', v_row.total_qty_milli,
        'unitCostCents', v_unit_cost_cents,
        'totalCostCents', v_item_cost_cents,
        'costStatus', v_cost_status,
        'coveredQuantityMilli', v_cov_qty,
        'knownValueCents', v_step.value_moved::text
      )
    );
$loop$;

  body := substr(body, 1, v_start - 1) || substr(v_new_loop, 2) || substr(body, v_end);

  body := replace(body,
    E'      tenant_id, store_id, order_id, status, consumed_at, snapshot_json, total_cost_cents\n    ) VALUES (\n      p_tenant_id, p_store_id, p_order_id, ''consumed'', now(), v_snapshot, v_total_cost_cents\n    );',
    E'      tenant_id, store_id, order_id, status, consumed_at, snapshot_json, total_cost_cents,\n      cost_coverage, unknown_cost_items\n    ) VALUES (\n      p_tenant_id, p_store_id, p_order_id, ''consumed'', now(), v_snapshot, v_total_cost_cents,\n      CASE\n        WHEN v_unknown_items = 0 AND v_partial_items = 0 THEN ''complete''\n        WHEN v_known_items = 0 AND v_partial_items = 0 THEN ''unavailable''\n        ELSE ''partial''\n      END,\n      v_unknown_items + v_partial_items\n    );');

  IF body = original
     OR position('inventory_valuation_step' IN body) = 0
     OR position('unit_cost_cents::numeric' IN body) > 0
     OR position('cost_coverage' IN body) = 0
     OR position('v_known_items integer' IN body) = 0
     OR position('flavor.value->>''denominator''' IN body) = 0
     OR position('composition_snapshot->''components''' IN body) = 0 THEN
    RAISE EXCEPTION 'mvp18a_apply_consumption_patch_failed: verification';
  END IF;
  EXECUTE body;
END
$do$;

-- Estorno: restaura quantidade e valor conhecido a partir do snapshot histórico.
-- Snapshots legados (sem cobertura) restauram somente a quantidade, sem custo confirmado.
CREATE OR REPLACE FUNCTION public.reverse_order_inventory_consumption(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cons public.order_inventory_consumptions%ROWTYPE;
  v_item jsonb;
  v_ing_id uuid;
  v_qty_milli bigint;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_step record;
  v_cov bigint;
  v_val numeric;
  v_ver bigint;
BEGIN
  SELECT * INTO v_cons
  FROM public.order_inventory_consumptions
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND order_id = p_order_id
  FOR UPDATE;

  IF NOT FOUND OR v_cons.status = 'reversed' THEN
    RETURN;
  END IF;

  FOR v_item IN
    SELECT elem
    FROM jsonb_array_elements(v_cons.snapshot_json) AS elem
    ORDER BY (elem->>'ingredientId')::uuid
  LOOP
    v_ing_id := (v_item->>'ingredientId')::uuid;
    v_qty_milli := (v_item->>'quantityMilli')::bigint;
    v_cov := LEAST(GREATEST(COALESCE(NULLIF(v_item->>'coveredQuantityMilli', '')::bigint, 0), 0), v_qty_milli);
    v_val := CASE WHEN v_cov = 0 THEN 0 ELSE COALESCE(NULLIF(v_item->>'knownValueCents', '')::numeric, 0) END;

    INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
    VALUES (p_tenant_id, p_store_id, v_ing_id, 0, 0)
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;

    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE store_id = p_store_id AND ingredient_id = v_ing_id
    FOR UPDATE;

    SELECT * INTO v_step FROM public.inventory_valuation_step(
      v_bal.current_qty_milli, v_bal.known_cost_qty_milli, v_bal.known_value_cents, v_qty_milli, v_cov, v_val
    );

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_step.new_qty,
        known_cost_qty_milli = v_step.new_known,
        known_value_cents = v_step.new_value,
        valuation_updated_at = now(),
        updated_at = now()
    WHERE id = v_bal.id
    RETURNING version INTO v_ver;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type,
      qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
      reason, order_id, actor_user_id,
      qty_before_milli, cost_status, value_delta_cents, value_after_cents, known_qty_after_milli,
      covered_qty_milli, source, balance_version
    ) VALUES (
      p_tenant_id, p_store_id, v_ing_id, 'order_reversal',
      v_qty_milli, v_step.new_qty, (v_item->>'unitCostCents')::bigint, (v_item->>'totalCostCents')::bigint,
      COALESCE(NULLIF(trim(COALESCE(p_reason, '')), ''), 'Estorno automático por cancelamento antes do preparo'),
      p_order_id, p_actor_id,
      v_bal.current_qty_milli,
      CASE WHEN v_item ? 'costStatus' THEN v_item->>'costStatus' ELSE NULL END,
      v_step.value_moved, v_step.new_value, v_step.new_known,
      v_step.covered_qty, 'order', v_ver
    );
  END LOOP;

  UPDATE public.order_inventory_consumptions
  SET status = 'reversed', reversed_at = now()
  WHERE id = v_cons.id;
END;
$$;

-- ============================================================================
-- 19. DRE: CMV somente de consumos com cobertura completa (ou legado), com contagem de pedidos custeados
-- ============================================================================
DO $do$
DECLARE
  body text;
  original text;
BEGIN
  SELECT pg_get_functiondef('public.get_dre_analytics(uuid,uuid,timestamptz,timestamptz,date,date)'::regprocedure) INTO body;
  body := replace(body, chr(13), '');
  original := body;
  body := replace(body, E'  v_cmv_cents bigint := 0;\n',
    E'  v_cmv_cents bigint := 0;\n  v_cmv_costed_orders bigint := 0;\n  v_cmv_partial_orders bigint := 0;\n  v_cmv_uncosted_revenue_cents bigint := 0;\n  v_unrec_cmv_partial_count bigint := 0;\n  v_unrec_cmv_unknown_count bigint := 0;\n');
  body := replace(body,
    E'    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status = ''canceled''), 0)::bigint\n  INTO v_cmv_cents, v_unrec_cmv_cents\n',
    E'    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status = ''canceled'' AND c.cost_coverage IN (''legacy'', ''complete'', ''partial'')), 0)::bigint,\n    count(*) FILTER (WHERE o.operational_status <> ''canceled'' AND o.payment_status <> ''refunded'' AND c.cost_coverage IN (''legacy'', ''complete''))::bigint,\n    count(*) FILTER (WHERE o.operational_status <> ''canceled'' AND o.payment_status <> ''refunded'' AND c.cost_coverage = ''partial'')::bigint,\n    count(*) FILTER (WHERE o.operational_status = ''canceled'' AND c.cost_coverage = ''partial'')::bigint,\n    count(*) FILTER (WHERE o.operational_status = ''canceled'' AND c.cost_coverage = ''unavailable'')::bigint\n  INTO v_cmv_cents, v_unrec_cmv_cents, v_cmv_costed_orders, v_cmv_partial_orders, v_unrec_cmv_partial_count, v_unrec_cmv_unknown_count\n');
  body := replace(body,
    E'  SELECT\n    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status <> ''canceled'' AND o.payment_status <> ''refunded''), 0)::bigint,',
    E'  SELECT\n    COALESCE(SUM(c.total_cost_cents) FILTER (WHERE o.operational_status <> ''canceled'' AND o.payment_status <> ''refunded'' AND c.cost_coverage IN (''legacy'', ''complete'')), 0)::bigint,');
  body := replace(body,
    E'  SELECT COALESCE(SUM(r.amount_cents), 0)::bigint',
    E'  SELECT COALESCE(SUM(GREATEST(0,\n    CASE\n      WHEN p.order_id IS NOT NULL AND p.financial_state = ''known'' AND p.effective_gross_sale_cents IS NOT NULL\n        THEN p.effective_gross_sale_cents\n      ELSE COALESCE(o.subtotal_cents, 0) + COALESCE(o.delivery_fee_cents, 0)\n    END\n    - CASE\n        WHEN p.order_id IS NOT NULL AND p.merchant_discounts_cents IS NOT NULL THEN p.merchant_discounts_cents\n        WHEN o.merchant_funded_discount_cents IS NOT NULL THEN o.merchant_funded_discount_cents\n        ELSE COALESCE(o.discount_cents, 0)\n      END\n  )), 0)::bigint\n  INTO v_cmv_uncosted_revenue_cents\n  FROM public.orders o\n  LEFT JOIN public.order_financial_projections p\n    ON p.tenant_id = o.tenant_id AND p.store_id = o.store_id AND p.order_id = o.id\n  LEFT JOIN public.order_inventory_consumptions c\n    ON c.tenant_id = o.tenant_id AND c.store_id = o.store_id AND c.order_id = o.id AND c.status = ''consumed''\n  WHERE o.tenant_id = p_tenant_id\n    AND o.store_id = p_store_id\n    AND o.created_at >= p_start_utc\n    AND o.created_at < p_end_utc\n    AND o.operational_status <> ''canceled''\n    AND o.payment_status <> ''refunded''\n    AND (c.id IS NULL OR c.cost_coverage NOT IN (''legacy'', ''complete''));\n\n  SELECT COALESCE(SUM(r.amount_cents), 0)::bigint');
  body := replace(body,
    E'''cmvCents'', COALESCE(v_cmv_cents, 0),',
    E'''cmvCents'', COALESCE(v_cmv_cents, 0),\n    ''cmvCostedOrdersCount'', COALESCE(v_cmv_costed_orders, 0),\n    ''cmvPartialOrdersCount'', COALESCE(v_cmv_partial_orders, 0),\n    ''cmvUncostedRevenueCents'', COALESCE(v_cmv_uncosted_revenue_cents, 0),\n    ''unrecoverableCancelledCmvPartialCount'', COALESCE(v_unrec_cmv_partial_count, 0),\n    ''unrecoverableCancelledCmvUnknownCount'', COALESCE(v_unrec_cmv_unknown_count, 0),');
  IF body = original
     OR position('v_cmv_costed_orders bigint' IN body) = 0
     OR position('v_cmv_uncosted_revenue_cents bigint' IN body) = 0
     OR position('v_unrec_cmv_partial_count bigint' IN body) = 0
     OR position('c.cost_coverage IN (''legacy'', ''complete'', ''partial'')' IN body) = 0
     OR position('cmvUncostedRevenueCents' IN body) = 0 THEN
    RAISE EXCEPTION 'mvp18a_dre_patch_failed';
  END IF;
  EXECUTE body;
END
$do$;

-- ============================================================================
-- 20. RLS e privilégios (somente service_role; sem acesso direto via PostgREST)
-- ============================================================================
ALTER TABLE public.inventory_ingredient_presentations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_operation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_openings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_count_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_count_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.inventory_ingredient_presentations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.inventory_operation_requests FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.inventory_openings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.inventory_count_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.inventory_count_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.inventory_ingredient_presentations TO service_role;
GRANT ALL ON TABLE public.inventory_operation_requests TO service_role;
GRANT ALL ON TABLE public.inventory_openings TO service_role;
GRANT ALL ON TABLE public.inventory_count_sessions TO service_role;
GRANT ALL ON TABLE public.inventory_count_items TO service_role;

-- Funções públicas do serviço (service_role apenas)
REVOKE ALL ON FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_movement(uuid, uuid, uuid, text, bigint, text, bigint, bigint, uuid, uuid, text, bigint) TO service_role;
REVOKE ALL ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_order_inventory_consumption(uuid, uuid, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_dre_analytics(uuid, uuid, timestamptz, timestamptz, date, date) TO service_role;

REVOKE ALL ON FUNCTION public.set_inventory_min_qty(uuid, uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_inventory_min_qty(uuid, uuid, uuid, bigint) TO service_role;
REVOKE ALL ON FUNCTION public.upsert_inventory_presentation(uuid, uuid, uuid, text, text, numeric, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_inventory_presentation(uuid, uuid, uuid, text, text, numeric, text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.open_inventory_stock(uuid, uuid, uuid, bigint, boolean, bigint, uuid, numeric, text, bigint, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_inventory_stock(uuid, uuid, uuid, bigint, boolean, bigint, uuid, numeric, text, bigint, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.create_inventory_ingredient(uuid, uuid, uuid, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_inventory_ingredient(uuid, uuid, uuid, jsonb, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.correct_inventory_valuation(uuid, uuid, uuid, bigint, bigint, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.correct_inventory_valuation(uuid, uuid, uuid, bigint, bigint, text, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.create_inventory_count_session(uuid, uuid, uuid[], text, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_inventory_count_session(uuid, uuid, uuid[], text, text, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.record_inventory_count_item(uuid, uuid, uuid, uuid, bigint, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_inventory_count_item(uuid, uuid, uuid, uuid, bigint, text, text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.refresh_inventory_count_items(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_inventory_count_items(uuid, uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.close_inventory_count_session(uuid, uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_inventory_count_session(uuid, uuid, uuid, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.cancel_inventory_count_session(uuid, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_inventory_count_session(uuid, uuid, uuid, uuid, text) TO service_role;

-- Funções internas: sem execução direta por clientes nem pelo service_role (chamadas apenas por SECURITY DEFINER).
REVOKE ALL ON FUNCTION public.inventory_post_movement(uuid, uuid, uuid, text, bigint, text, numeric, uuid, uuid, text, bigint, text, uuid, numeric, uuid, uuid, boolean, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_open_stock_internal(uuid, uuid, uuid, bigint, boolean, bigint, uuid, numeric, text, bigint, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_request_begin(uuid, uuid, text, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_request_finish(uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_movement_json(public.inventory_movements, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.inventory_valuation_step(bigint, bigint, numeric, bigint, bigint, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_valuation_step(bigint, bigint, numeric, bigint, bigint, numeric) TO service_role;
REVOKE ALL ON FUNCTION public.inventory_unit_family(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_unit_family(text) TO service_role;
REVOKE ALL ON FUNCTION public.inventory_presentation_base_qty(numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.inventory_presentation_base_qty(numeric, text) TO service_role;
REVOKE ALL ON FUNCTION public.inventory_balance_version_bump() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_movements_immutable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_ingredients_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_presentations_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_count_sessions_guard() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventory_count_items_guard() FROM PUBLIC, anon, authenticated;

COMMIT;
