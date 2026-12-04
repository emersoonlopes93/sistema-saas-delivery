-- MVP-17 — Catálogo e Conversão Avançada (migration #56, aditiva).
-- Combos como especialização de produto, vitrines, etiquetas e integridade transacional.
-- Valores monetários sempre em centavos inteiros. Acesso somente via service_role.
--
-- Política de versionamento (formalizada):
--   * Exigem NOVA PUBLICAÇÃO (published_snapshot): grupos, componentes, limites, modalidade de preço,
--     desconto, acréscimos e semântica de complementos incluídos.
--   * Efeito IMEDIATO: pausa/arquivamento, agendamento comercial, disponibilidade por loja, preço da variante
--     do combo e overrides por loja, disponibilidade/preço/estado dos componentes e complementos.
--
-- Proteção entre versões (API antiga x banco novo, rollback):
--   * combos NUNCA ficam com catalog_products.status='active' (a API antiga só lista/vende 'active');
--   * trigger em order_items rejeita combo sem composição validada (inclusive POS e API antiga);
--   * trigger converte itens de marketplace que apontem para combo em itens NÃO associados (pedido preservado);
--   * mapeamentos de marketplace para combos são bloqueados.

-- ============================================================================
-- 1. Produto combo e proteção de compatibilidade
-- ============================================================================
ALTER TABLE public.catalog_products ADD COLUMN IF NOT EXISTS product_kind text NOT NULL DEFAULT 'simple';
ALTER TABLE public.catalog_products ADD CONSTRAINT catalog_products_product_kind_check CHECK (product_kind IN ('simple', 'combo'));

CREATE OR REPLACE FUNCTION public.catalog_products_combo_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.product_kind IS DISTINCT FROM OLD.product_kind THEN
    RAISE EXCEPTION 'combo_kind_immutable' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.product_kind = 'combo' AND NEW.status = 'active' THEN
    RAISE EXCEPTION 'combo_status_reserved' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER catalog_products_combo_guard BEFORE INSERT OR UPDATE ON public.catalog_products
  FOR EACH ROW EXECUTE FUNCTION public.catalog_products_combo_guard();

ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS checkout_line_index integer;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS item_kind text NOT NULL DEFAULT 'simple';
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS combo_version integer;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS composition_snapshot jsonb;
ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS composition_hash text;
ALTER TABLE public.order_items ADD CONSTRAINT order_items_item_kind_check CHECK (
  (item_kind = 'simple' AND combo_version IS NULL AND composition_snapshot IS NULL AND composition_hash IS NULL)
  OR (item_kind = 'combo' AND combo_version >= 1 AND composition_snapshot IS NOT NULL
      AND composition_hash ~ '^[0-9a-f]{64}$' AND pg_catalog.jsonb_typeof(composition_snapshot) = 'object')
);

CREATE OR REPLACE FUNCTION public.order_items_combo_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_is_combo boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.item_kind IS DISTINCT FROM OLD.item_kind
       OR NEW.combo_version IS DISTINCT FROM OLD.combo_version
       OR NEW.composition_snapshot IS DISTINCT FROM OLD.composition_snapshot
       OR NEW.composition_hash IS DISTINCT FROM OLD.composition_hash THEN
      RAISE EXCEPTION 'composition_snapshot_immutable' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.product_id IS NOT NULL THEN
    SELECT p.product_kind = 'combo' INTO v_is_combo
    FROM public.catalog_products p
    WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.product_id;
    v_is_combo := COALESCE(v_is_combo, false);
  END IF;

  IF NEW.item_kind = 'combo' THEN
    IF NOT v_is_combo THEN
      RAISE EXCEPTION 'combo_kind_mismatch' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_is_combo THEN
    IF NEW.external_item_id IS NOT NULL OR COALESCE(NEW.is_unmapped, false) THEN
      -- Pedido legítimo de marketplace: preserva o item como NÃO associado ao catálogo.
      NEW.product_id := NULL;
      NEW.variant_id := NULL;
      NEW.is_unmapped := true;
      UPDATE public.orders SET has_unmapped_items = true WHERE id = NEW.order_id AND NOT has_unmapped_items;
    ELSE
      RAISE EXCEPTION 'combo_requires_composition' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_items_combo_guard BEFORE INSERT OR UPDATE ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.order_items_combo_guard();

CREATE OR REPLACE FUNCTION public.integration_mappings_combo_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.catalog_products p WHERE p.id = NEW.product_id AND p.product_kind = 'combo') THEN
    RAISE EXCEPTION 'combo_not_mappable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER integration_mappings_combo_guard BEFORE INSERT OR UPDATE OF product_id ON public.integration_product_mappings
  FOR EACH ROW EXECUTE FUNCTION public.integration_mappings_combo_guard();

-- ============================================================================
-- 2. Combos: definição, grupos, itens e publicações
-- ============================================================================
CREATE TABLE public.catalog_combo_definitions (
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  combo_variant_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'paused', 'archived')),
  pricing_mode text NOT NULL DEFAULT 'fixed_plus_surcharges'
    CHECK (pricing_mode IN ('fixed', 'fixed_plus_surcharges', 'sum_discount_fixed', 'sum_discount_percent')),
  discount_value integer NOT NULL DEFAULT 0 CHECK (discount_value BETWEEN 0 AND 100000000),
  draft_revision integer NOT NULL DEFAULT 1 CHECK (draft_revision >= 1),
  published_version integer NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  published_revision integer,
  published_snapshot jsonb,
  published_at timestamptz,
  valid_from timestamptz,
  valid_until timestamptz,
  days_of_week smallint[],
  time_start time,
  time_end time,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, product_id, combo_variant_id) REFERENCES public.catalog_variants(tenant_id, product_id, id) ON DELETE RESTRICT,
  CHECK (pricing_mode <> 'sum_discount_percent' OR discount_value BETWEEN 0 AND 100),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from),
  CHECK (days_of_week IS NULL OR (cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[1,2,3,4,5,6,7]::smallint[])),
  CHECK ((time_start IS NULL) = (time_end IS NULL)),
  CHECK (time_start IS NULL OR time_start <> time_end),
  CHECK (status IN ('draft', 'archived') OR published_version >= 1),
  CHECK (published_version = 0 OR (published_snapshot IS NOT NULL AND published_revision IS NOT NULL))
);
CREATE UNIQUE INDEX catalog_combo_definitions_variant_uidx ON public.catalog_combo_definitions (tenant_id, combo_variant_id);

CREATE TABLE public.catalog_combo_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  combo_product_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('fixed', 'choice')),
  min_quantity integer NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
  max_quantity integer NOT NULL DEFAULT 1 CHECK (max_quantity BETWEEN 1 AND 30),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  UNIQUE (tenant_id, id),
  CHECK (min_quantity <= max_quantity),
  FOREIGN KEY (tenant_id, combo_product_id) REFERENCES public.catalog_combo_definitions(tenant_id, product_id) ON DELETE CASCADE
);
CREATE INDEX catalog_combo_groups_combo_idx ON public.catalog_combo_groups (tenant_id, combo_product_id, position);

CREATE TABLE public.catalog_combo_group_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  group_id uuid NOT NULL,
  component_product_id uuid NOT NULL,
  component_variant_id uuid NOT NULL,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 30),
  surcharge_cents integer NOT NULL DEFAULT 0 CHECK (surcharge_cents BETWEEN 0 AND 100000000),
  max_picks integer CHECK (max_picks BETWEEN 1 AND 30),
  is_default boolean NOT NULL DEFAULT false,
  -- true: preços dos complementos do componente são cobertos pelo combo (limites min/max continuam valendo).
  modifiers_included boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  UNIQUE (tenant_id, group_id, component_variant_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.catalog_combo_groups(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, component_product_id, component_variant_id)
    REFERENCES public.catalog_variants(tenant_id, product_id, id) ON DELETE RESTRICT
);
CREATE INDEX catalog_combo_group_items_group_idx ON public.catalog_combo_group_items (tenant_id, group_id, position);
CREATE INDEX catalog_combo_group_items_component_idx ON public.catalog_combo_group_items (tenant_id, component_product_id);

CREATE OR REPLACE FUNCTION public.combo_group_items_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_kind text;
  v_group_kind text;
BEGIN
  SELECT p.product_kind INTO v_kind FROM public.catalog_products p
  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.component_product_id;
  IF v_kind IS DISTINCT FROM 'simple' THEN
    RAISE EXCEPTION 'combo_nested_not_allowed' USING ERRCODE = 'P0001';
  END IF;
  SELECT kind INTO v_group_kind FROM public.catalog_combo_groups WHERE tenant_id = NEW.tenant_id AND id = NEW.group_id;
  IF v_group_kind = 'choice' AND NEW.quantity <> 1 THEN
    RAISE EXCEPTION 'combo_choice_item_quantity' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER combo_group_items_guard BEFORE INSERT OR UPDATE ON public.catalog_combo_group_items
  FOR EACH ROW EXECUTE FUNCTION public.combo_group_items_guard();

CREATE TABLE public.catalog_combo_publications (
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  snapshot jsonb NOT NULL,
  published_by uuid,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id, version),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_combo_definitions(tenant_id, product_id) ON DELETE RESTRICT
);

-- ============================================================================
-- 3. Etiquetas e vitrines
-- ============================================================================
CREATE TABLE public.catalog_labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  tone text NOT NULL DEFAULT 'neutral' CHECK (tone IN ('neutral', 'highlight', 'success', 'warning', 'info')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX catalog_labels_name_uidx ON public.catalog_labels (tenant_id, lower(name));

CREATE TABLE public.catalog_product_labels (
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  label_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, product_id, label_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, label_id) REFERENCES public.catalog_labels(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE public.catalog_showcases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 80),
  kind text NOT NULL CHECK (kind IN ('manual', 'featured', 'recommended', 'custom', 'best_sellers', 'new_arrivals', 'combos', 'offers')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  max_items integer NOT NULL DEFAULT 12 CHECK (max_items BETWEEN 1 AND 50),
  sort_mode text NOT NULL DEFAULT 'manual' CHECK (sort_mode IN ('manual', 'name', 'price_asc', 'price_desc')),
  period_days integer NOT NULL DEFAULT 30 CHECK (period_days BETWEEN 1 AND 365),
  min_evidence integer NOT NULL DEFAULT 5 CHECK (min_evidence BETWEEN 1 AND 1000),
  label_id uuid,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  valid_from timestamptz,
  valid_until timestamptz,
  days_of_week smallint[],
  time_start time,
  time_end time,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, label_id) REFERENCES public.catalog_labels(tenant_id, id) ON DELETE SET NULL (label_id),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from),
  CHECK (days_of_week IS NULL OR (cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[1,2,3,4,5,6,7]::smallint[])),
  CHECK ((time_start IS NULL) = (time_end IS NULL)),
  CHECK (time_start IS NULL OR time_start <> time_end)
);
CREATE INDEX catalog_showcases_tenant_idx ON public.catalog_showcases (tenant_id, status, position);

CREATE TABLE public.catalog_showcase_items (
  tenant_id uuid NOT NULL,
  showcase_id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  PRIMARY KEY (tenant_id, showcase_id, product_id),
  FOREIGN KEY (tenant_id, showcase_id) REFERENCES public.catalog_showcases(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE public.catalog_showcase_stores (
  tenant_id uuid NOT NULL,
  showcase_id uuid NOT NULL,
  store_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, showcase_id, store_id),
  FOREIGN KEY (tenant_id, showcase_id) REFERENCES public.catalog_showcases(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'catalog_combo_definitions', 'catalog_combo_groups', 'catalog_combo_group_items', 'catalog_combo_publications',
    'catalog_labels', 'catalog_product_labels', 'catalog_showcases', 'catalog_showcase_items', 'catalog_showcase_stores'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

CREATE TRIGGER catalog_combo_definitions_updated BEFORE UPDATE ON public.catalog_combo_definitions FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_labels_updated BEFORE UPDATE ON public.catalog_labels FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_showcases_updated BEFORE UPDATE ON public.catalog_showcases FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 4. Funções auxiliares
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mvp17_is_uuid(p_value text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT p_value IS NOT NULL AND p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;

CREATE OR REPLACE FUNCTION public.mvp17_store_timezone(p_tenant_id uuid, p_store_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_tz text;
BEGIN
  SELECT COALESCE(NULLIF(pg_catalog.btrim(s.settings->>'timezone'), ''), 'America/Sao_Paulo') INTO v_tz
  FROM public.stores s WHERE s.tenant_id = p_tenant_id AND s.id = p_store_id;
  IF v_tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
    RETURN 'America/Sao_Paulo';
  END IF;
  RETURN v_tz;
END;
$$;

-- Agendamento comercial no fuso da unidade (dias ISO 1=segunda..7=domingo; janela pode cruzar a meia-noite).
CREATE OR REPLACE FUNCTION public.mvp17_schedule_ok(
  p_valid_from timestamptz, p_valid_until timestamptz, p_days smallint[],
  p_time_start time, p_time_end time, p_tz text, p_at timestamptz
) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_local timestamp := p_at AT TIME ZONE p_tz;
  v_time time := v_local::time;
  v_dow smallint := pg_catalog.date_part('isodow', v_local)::smallint;
  v_prev_dow smallint := CASE WHEN pg_catalog.date_part('isodow', v_local)::smallint = 1 THEN 7 ELSE pg_catalog.date_part('isodow', v_local)::smallint - 1 END;
BEGIN
  IF p_valid_from IS NOT NULL AND p_at < p_valid_from THEN RETURN false; END IF;
  IF p_valid_until IS NOT NULL AND p_at >= p_valid_until THEN RETURN false; END IF;
  IF p_time_start IS NULL THEN
    RETURN p_days IS NULL OR v_dow = ANY(p_days);
  END IF;
  IF p_time_start < p_time_end THEN
    RETURN (p_days IS NULL OR v_dow = ANY(p_days)) AND v_time >= p_time_start AND v_time < p_time_end;
  END IF;
  -- Janela noturna: a parte após a meia-noite pertence ao dia anterior.
  RETURN (v_time >= p_time_start AND (p_days IS NULL OR v_dow = ANY(p_days)))
      OR (v_time < p_time_end AND (p_days IS NULL OR v_prev_dow = ANY(p_days)));
END;
$$;

-- Preço efetivo e disponibilidade de uma variante componente na unidade (NULL = indisponível).
CREATE OR REPLACE FUNCTION public.mvp17_component_price(p_tenant_id uuid, p_store_id uuid, p_variant_id uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT COALESCE(sv.price_override_cents, v.price_cents)
  FROM public.catalog_variants v
  JOIN public.catalog_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id AND p.status = 'active' AND p.product_kind = 'simple'
  JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
  JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.store_id = p_store_id AND sv.variant_id = v.id AND sv.available
  WHERE v.tenant_id = p_tenant_id AND v.id = p_variant_id AND v.active;
$$;

-- Precificação de complementos (paridade com calculateCatalogPrice de catalog-pricing.ts):
-- unidades gratuitas ao grupo recaem nas opções mais baratas primeiro; limites min/max/por opção validados.
-- p_waive = true => preços cobertos pelo combo (modifiers_included): limites continuam valendo, cobrança = 0.
CREATE OR REPLACE FUNCTION public.price_component_modifiers(
  p_tenant_id uuid, p_product_id uuid, p_selections jsonb, p_waive boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sel jsonb := COALESCE(p_selections, '[]'::jsonb);
  v_requested jsonb := '{}'::jsonb;
  v_elem jsonb;
  v_group record;
  v_opt record;
  v_qty integer;
  v_total integer;
  v_free integer;
  v_charge integer;
  v_extras bigint := 0;
  v_waived bigint := 0;
  v_lines jsonb := '[]'::jsonb;
  v_matched integer := 0;
BEGIN
  IF pg_catalog.jsonb_typeof(v_sel) <> 'array' OR pg_catalog.jsonb_array_length(v_sel) > 100 THEN
    RAISE EXCEPTION 'invalid_modifier_selection' USING ERRCODE = 'P0001';
  END IF;
  FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(v_sel) LOOP
    IF pg_catalog.jsonb_typeof(v_elem) <> 'object' OR NOT public.mvp17_is_uuid(v_elem->>'optionId')
       OR COALESCE(v_elem->>'quantity', '') !~ '^[0-9]{1,3}$' OR (v_elem->>'quantity')::integer < 1
       OR v_requested ? (v_elem->>'optionId') THEN
      RAISE EXCEPTION 'invalid_modifier_selection' USING ERRCODE = 'P0001';
    END IF;
    v_requested := v_requested || pg_catalog.jsonb_build_object(v_elem->>'optionId', (v_elem->>'quantity')::integer);
  END LOOP;

  FOR v_group IN
    SELECT g.id, g.name, g.min_quantity, g.max_quantity, g.free_quantity, g.max_per_option, g.active
    FROM public.catalog_product_groups pg
    JOIN public.catalog_modifier_groups g ON g.tenant_id = pg.tenant_id AND g.id = pg.group_id
    WHERE pg.tenant_id = p_tenant_id AND pg.product_id = p_product_id
    ORDER BY pg.position, g.id
  LOOP
    v_total := 0;
    v_free := v_group.free_quantity;
    IF NOT v_group.active THEN
      IF EXISTS (SELECT 1 FROM public.catalog_modifier_options o WHERE o.tenant_id = p_tenant_id AND o.group_id = v_group.id AND v_requested ? o.id::text) THEN
        RAISE EXCEPTION 'modifier_group_unavailable' USING ERRCODE = 'P0001';
      END IF;
      CONTINUE;
    END IF;
    -- Total de unidades selecionadas no grupo.
    FOR v_opt IN
      SELECT o.id, o.name, o.price_cents, o.max_quantity, o.active, (v_requested->>o.id::text)::integer AS qty
      FROM public.catalog_modifier_options o
      WHERE o.tenant_id = p_tenant_id AND o.group_id = v_group.id AND v_requested ? o.id::text
    LOOP
      IF NOT v_opt.active OR v_opt.qty > v_group.max_per_option OR (v_opt.max_quantity IS NOT NULL AND v_opt.qty > v_opt.max_quantity) THEN
        RAISE EXCEPTION 'modifier_option_unavailable' USING ERRCODE = 'P0001';
      END IF;
      v_total := v_total + v_opt.qty;
      v_matched := v_matched + 1;
    END LOOP;
    IF v_total < v_group.min_quantity OR v_total > v_group.max_quantity THEN
      RAISE EXCEPTION 'modifier_group_limits' USING ERRCODE = 'P0001';
    END IF;
    -- Cobrança: opções mais baratas primeiro (empates por id) consomem as unidades gratuitas.
    FOR v_opt IN
      SELECT o.id, o.name, o.price_cents, (v_requested->>o.id::text)::integer AS qty
      FROM public.catalog_modifier_options o
      WHERE o.tenant_id = p_tenant_id AND o.group_id = v_group.id AND v_requested ? o.id::text
      ORDER BY o.price_cents, o.id
    LOOP
      v_qty := LEAST(v_free, v_opt.qty);
      v_free := v_free - v_qty;
      v_charge := (v_opt.qty - v_qty) * v_opt.price_cents;
      IF p_waive THEN
        v_waived := v_waived + v_charge;
        v_charge := 0;
      END IF;
      v_extras := v_extras + v_charge;
      v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'groupId', v_group.id, 'groupName', v_group.name, 'optionId', v_opt.id, 'optionName', v_opt.name,
        'quantity', v_opt.qty, 'unitPriceCents', v_opt.price_cents, 'chargedCents', v_charge
      ));
    END LOOP;
  END LOOP;
  IF v_matched <> (SELECT count(*) FROM pg_catalog.jsonb_object_keys(v_requested)) THEN
    RAISE EXCEPTION 'modifier_not_in_product' USING ERRCODE = 'P0001';
  END IF;
  IF v_extras > 100000000 THEN RAISE EXCEPTION 'price_overflow' USING ERRCODE = 'P0001'; END IF;
  RETURN pg_catalog.jsonb_build_object('extrasCents', v_extras, 'waivedCents', v_waived, 'lines', v_lines);
END;
$$;

-- Custo mínimo dos complementos obrigatórios de um componente (NULL = obrigatórios insatisfazíveis).
CREATE OR REPLACE FUNCTION public.mvp17_min_modifier_cost(p_tenant_id uuid, p_product_id uuid, p_waive boolean) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_group record;
  v_opt record;
  v_need integer;
  v_free integer;
  v_take integer;
  v_cost bigint := 0;
BEGIN
  FOR v_group IN
    SELECT g.id, g.min_quantity, g.free_quantity, g.max_per_option
    FROM public.catalog_product_groups pg
    JOIN public.catalog_modifier_groups g ON g.tenant_id = pg.tenant_id AND g.id = pg.group_id AND g.active
    WHERE pg.tenant_id = p_tenant_id AND pg.product_id = p_product_id AND g.min_quantity > 0
  LOOP
    v_need := v_group.min_quantity;
    v_free := v_group.free_quantity;
    FOR v_opt IN
      SELECT o.price_cents, LEAST(v_group.max_per_option, COALESCE(o.max_quantity, v_group.max_per_option)) AS cap
      FROM public.catalog_modifier_options o
      WHERE o.tenant_id = p_tenant_id AND o.group_id = v_group.id AND o.active
      ORDER BY o.price_cents, o.id
    LOOP
      EXIT WHEN v_need <= 0;
      v_take := LEAST(v_need, v_opt.cap);
      v_need := v_need - v_take;
      v_cost := v_cost + GREATEST(v_take - LEAST(v_free, v_take), 0) * v_opt.price_cents;
      v_free := v_free - LEAST(v_free, v_take);
    END LOOP;
    IF v_need > 0 THEN RETURN NULL; END IF;
  END LOOP;
  RETURN CASE WHEN p_waive THEN 0 ELSE v_cost::integer END;
END;
$$;

-- ============================================================================
-- 5. Edição de rascunho, publicação e ciclo de vida dos combos
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_combo_draft(
  p_tenant_id uuid, p_category_id uuid, p_name text, p_description text,
  p_base_price_cents integer, p_pricing_mode text, p_discount_value integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_product_id uuid;
  v_variant_id uuid;
BEGIN
  INSERT INTO public.catalog_products (tenant_id, category_id, name, description, status, product_kind)
  VALUES (p_tenant_id, p_category_id, p_name, p_description, 'draft', 'combo')
  RETURNING id INTO v_product_id;
  INSERT INTO public.catalog_variants (tenant_id, product_id, name, price_cents, active)
  VALUES (p_tenant_id, v_product_id, 'Combo', p_base_price_cents, true)
  RETURNING id INTO v_variant_id;
  INSERT INTO public.catalog_combo_definitions (tenant_id, product_id, combo_variant_id, pricing_mode, discount_value)
  VALUES (p_tenant_id, v_product_id, v_variant_id, p_pricing_mode, p_discount_value);
  RETURN pg_catalog.jsonb_build_object('productId', v_product_id, 'variantId', v_variant_id, 'draftRevision', 1);
END;
$$;

-- Salva o rascunho completo com CAS de revisão (impede edição concorrente silenciosa).
CREATE OR REPLACE FUNCTION public.save_combo_draft(
  p_tenant_id uuid, p_product_id uuid, p_expected_revision integer, p_definition jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_group jsonb;
  v_item jsonb;
  v_group_id uuid;
  v_gpos integer := 0;
  v_ipos integer;
  v_mode text;
  v_discount integer;
BEGIN
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_def.status = 'archived' THEN RAISE EXCEPTION 'combo_archived' USING ERRCODE = 'P0001'; END IF;
  IF v_def.draft_revision <> p_expected_revision THEN RAISE EXCEPTION 'combo_revision_conflict' USING ERRCODE = 'P0001'; END IF;
  IF pg_catalog.jsonb_typeof(p_definition->'groups') <> 'array' OR pg_catalog.jsonb_array_length(p_definition->'groups') > 20 THEN
    RAISE EXCEPTION 'combo_invalid_definition' USING ERRCODE = 'P0001';
  END IF;
  v_mode := COALESCE(p_definition->>'pricingMode', v_def.pricing_mode);
  v_discount := COALESCE((p_definition->>'discountValue')::integer, v_def.discount_value);

  DELETE FROM public.catalog_combo_group_items WHERE tenant_id = p_tenant_id AND group_id IN (
    SELECT id FROM public.catalog_combo_groups WHERE tenant_id = p_tenant_id AND combo_product_id = p_product_id);
  DELETE FROM public.catalog_combo_groups WHERE tenant_id = p_tenant_id AND combo_product_id = p_product_id;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(p_definition->'groups') LOOP
    IF pg_catalog.jsonb_typeof(v_group->'items') <> 'array' OR pg_catalog.jsonb_array_length(v_group->'items') > 50 THEN
      RAISE EXCEPTION 'combo_invalid_definition' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.catalog_combo_groups (tenant_id, combo_product_id, name, kind, min_quantity, max_quantity, position)
    VALUES (p_tenant_id, p_product_id, v_group->>'name', v_group->>'kind',
            COALESCE((v_group->>'minQuantity')::integer, 0), COALESCE((v_group->>'maxQuantity')::integer, 1), v_gpos)
    RETURNING id INTO v_group_id;
    v_gpos := v_gpos + 1;
    v_ipos := 0;
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
      INSERT INTO public.catalog_combo_group_items (
        tenant_id, group_id, component_product_id, component_variant_id, quantity, surcharge_cents,
        max_picks, is_default, modifiers_included, position
      ) VALUES (
        p_tenant_id, v_group_id, (v_item->>'componentProductId')::uuid, (v_item->>'componentVariantId')::uuid,
        COALESCE((v_item->>'quantity')::integer, 1), COALESCE((v_item->>'surchargeCents')::integer, 0),
        (v_item->>'maxPicks')::integer, COALESCE((v_item->>'isDefault')::boolean, false),
        COALESCE((v_item->>'modifiersIncluded')::boolean, false), v_ipos
      );
      v_ipos := v_ipos + 1;
    END LOOP;
  END LOOP;

  UPDATE public.catalog_combo_definitions
  SET pricing_mode = v_mode, discount_value = v_discount, draft_revision = draft_revision + 1
  WHERE tenant_id = p_tenant_id AND product_id = p_product_id
  RETURNING * INTO v_def;
  RETURN pg_catalog.jsonb_build_object('draftRevision', v_def.draft_revision);
END;
$$;

-- Monta o snapshot publicável a partir do rascunho (estrutura versionada; preços permanecem vivos).
CREATE OR REPLACE FUNCTION public.mvp17_combo_draft_snapshot(p_tenant_id uuid, p_product_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'pricingMode', d.pricing_mode,
    'discountValue', d.discount_value,
    'comboVariantId', d.combo_variant_id,
    'groups', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', g.id, 'name', g.name, 'kind', g.kind, 'minQuantity', g.min_quantity, 'maxQuantity', g.max_quantity,
        'position', g.position,
        'items', COALESCE((
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', i.id, 'componentProductId', i.component_product_id, 'componentVariantId', i.component_variant_id,
            'quantity', i.quantity, 'surchargeCents', i.surcharge_cents, 'maxPicks', i.max_picks,
            'isDefault', i.is_default, 'modifiersIncluded', i.modifiers_included, 'position', i.position
          ) ORDER BY i.position, i.id)
          FROM public.catalog_combo_group_items i WHERE i.tenant_id = g.tenant_id AND i.group_id = g.id
        ), '[]'::jsonb)
      ) ORDER BY g.position, g.id)
      FROM public.catalog_combo_groups g WHERE g.tenant_id = d.tenant_id AND g.combo_product_id = d.product_id
    ), '[]'::jsonb)
  )
  FROM public.catalog_combo_definitions d WHERE d.tenant_id = p_tenant_id AND d.product_id = p_product_id;
$$;

CREATE OR REPLACE FUNCTION public.publish_combo(
  p_tenant_id uuid, p_product_id uuid, p_expected_revision integer, p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_snap jsonb;
  v_group jsonb;
  v_item jsonb;
  v_version integer;
  v_capacity integer;
  v_fixed_total integer;
  v_has_required boolean := false;
BEGIN
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_def.status = 'archived' THEN RAISE EXCEPTION 'combo_archived' USING ERRCODE = 'P0001'; END IF;
  IF v_def.draft_revision <> p_expected_revision THEN RAISE EXCEPTION 'combo_revision_conflict' USING ERRCODE = 'P0001'; END IF;

  v_snap := public.mvp17_combo_draft_snapshot(p_tenant_id, p_product_id);
  IF pg_catalog.jsonb_array_length(v_snap->'groups') = 0 THEN
    RAISE EXCEPTION 'combo_not_publishable:no_groups' USING ERRCODE = 'P0001';
  END IF;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_snap->'groups') LOOP
    IF pg_catalog.jsonb_array_length(v_group->'items') = 0 THEN
      RAISE EXCEPTION 'combo_not_publishable:empty_group' USING ERRCODE = 'P0001';
    END IF;
    v_capacity := 0;
    v_fixed_total := 0;
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.catalog_variants v JOIN public.catalog_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
        WHERE v.tenant_id = p_tenant_id AND v.id = (v_item->>'componentVariantId')::uuid AND v.active
          AND p.status = 'active' AND p.product_kind = 'simple'
      ) THEN
        RAISE EXCEPTION 'combo_not_publishable:component_not_active' USING ERRCODE = 'P0001';
      END IF;
      IF v_def.pricing_mode = 'fixed' AND (v_item->>'surchargeCents')::integer <> 0 THEN
        RAISE EXCEPTION 'combo_not_publishable:surcharge_in_fixed_mode' USING ERRCODE = 'P0001';
      END IF;
      v_fixed_total := v_fixed_total + (v_item->>'quantity')::integer;
      v_capacity := v_capacity + LEAST(COALESCE((v_item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer), (v_group->>'maxQuantity')::integer);
    END LOOP;
    IF v_group->>'kind' = 'choice' THEN
      IF v_capacity < (v_group->>'minQuantity')::integer THEN
        RAISE EXCEPTION 'combo_not_publishable:group_unsatisfiable' USING ERRCODE = 'P0001';
      END IF;
      IF (v_group->>'minQuantity')::integer > 0 THEN v_has_required := true; END IF;
    ELSE
      v_has_required := true;
    END IF;
  END LOOP;
  IF NOT v_has_required THEN
    RAISE EXCEPTION 'combo_not_publishable:no_required_component' USING ERRCODE = 'P0001';
  END IF;

  v_version := v_def.published_version + 1;
  v_snap := v_snap || pg_catalog.jsonb_build_object('version', v_version);
  INSERT INTO public.catalog_combo_publications (tenant_id, product_id, version, snapshot, published_by)
  VALUES (p_tenant_id, p_product_id, v_version, v_snap, p_actor_id);
  UPDATE public.catalog_combo_definitions
  SET status = CASE WHEN status = 'paused' THEN 'paused' ELSE 'published' END,
      published_version = v_version, published_revision = p_expected_revision,
      published_snapshot = v_snap, published_at = pg_catalog.now()
  WHERE tenant_id = p_tenant_id AND product_id = p_product_id;
  RETURN pg_catalog.jsonb_build_object('version', v_version, 'draftRevision', p_expected_revision);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_combo_status(p_tenant_id uuid, p_product_id uuid, p_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
BEGIN
  IF p_status NOT IN ('published', 'paused', 'archived') THEN RAISE EXCEPTION 'combo_invalid_status' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_def.status = 'archived' THEN RAISE EXCEPTION 'combo_archived' USING ERRCODE = 'P0001'; END IF;
  IF p_status = 'published' AND v_def.published_version < 1 THEN RAISE EXCEPTION 'combo_not_published' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.catalog_combo_definitions SET status = p_status WHERE tenant_id = p_tenant_id AND product_id = p_product_id;
  IF p_status = 'archived' THEN
    UPDATE public.catalog_products SET status = 'archived' WHERE tenant_id = p_tenant_id AND id = p_product_id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('status', p_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.mvp17_combo_summary(p_product_id uuid, p_tenant_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object('draftRevision', d.draft_revision, 'publishedVersion', d.published_version)
  FROM public.catalog_combo_definitions d WHERE d.tenant_id = p_tenant_id AND d.product_id = p_product_id;
$$;

CREATE OR REPLACE FUNCTION public.duplicate_combo(p_tenant_id uuid, p_source_product_id uuid, p_new_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_src public.catalog_combo_definitions%ROWTYPE;
  v_prod public.catalog_products%ROWTYPE;
  v_price integer;
  v_new jsonb;
  v_new_id uuid;
BEGIN
  SELECT * INTO v_src FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = p_source_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_not_found' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_prod FROM public.catalog_products WHERE tenant_id = p_tenant_id AND id = p_source_product_id;
  SELECT price_cents INTO v_price FROM public.catalog_variants WHERE tenant_id = p_tenant_id AND id = v_src.combo_variant_id;
  v_new := public.create_combo_draft(p_tenant_id, v_prod.category_id, p_new_name, v_prod.description, v_price, v_src.pricing_mode, v_src.discount_value);
  v_new_id := (v_new->>'productId')::uuid;
  UPDATE public.catalog_combo_definitions
  SET valid_from = v_src.valid_from, valid_until = v_src.valid_until, days_of_week = v_src.days_of_week,
      time_start = v_src.time_start, time_end = v_src.time_end
  WHERE tenant_id = p_tenant_id AND product_id = v_new_id;
  PERFORM public.save_combo_draft(p_tenant_id, v_new_id, 1, public.mvp17_combo_draft_snapshot(p_tenant_id, p_source_product_id));
  RETURN public.mvp17_combo_summary(v_new_id, p_tenant_id) || pg_catalog.jsonb_build_object('productId', v_new_id);
END;
$$;

-- ============================================================================
-- 6. Integridade transacional: locks determinísticos, resolução autoritativa e preço de combos
-- ============================================================================
-- Ordem global hierárquica de bloqueio (sem deadlocks evitáveis; protege contra inserções/exclusões fantasma):
--   1) catalog_combo_definitions (FOR SHARE)
--   2) catalog_products -> catalog_categories (FOR SHARE)
--   3) advisory shared 'mvp17_prod' por produto (serializa INSERT/UPDATE/DELETE em product_groups/variants/store_variants)
--   4) catalog_modifier_groups (FOR SHARE) -> advisory shared 'mvp17_mgrp' (serializa INSERT/UPDATE/DELETE em options)
--   5) catalog_variants -> catalog_store_variants -> catalog_modifier_options (FOR SHARE, id crescente).
CREATE OR REPLACE FUNCTION public.mvp17_lock_product_relation() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_prod uuid := COALESCE(NEW.product_id, OLD.product_id);
BEGIN
  IF v_tenant IS NOT NULL AND v_prod IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('mvp17_prod:' || v_tenant::text || ':' || v_prod::text, 0)
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.mvp17_lock_modifier_group_relation() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_group uuid := COALESCE(NEW.group_id, OLD.group_id);
BEGIN
  IF v_tenant IS NOT NULL AND v_group IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('mvp17_mgrp:' || v_tenant::text || ':' || v_group::text, 0)
    );
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER mvp17_lock_product_groups_rel BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_product_groups
  FOR EACH ROW EXECUTE FUNCTION public.mvp17_lock_product_relation();
CREATE TRIGGER mvp17_lock_store_variants_rel BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_store_variants
  FOR EACH ROW EXECUTE FUNCTION public.mvp17_lock_product_relation();
CREATE TRIGGER mvp17_lock_variants_rel BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_variants
  FOR EACH ROW EXECUTE FUNCTION public.mvp17_lock_product_relation();
CREATE TRIGGER mvp17_lock_modifier_options_rel BEFORE INSERT OR UPDATE OR DELETE ON public.catalog_modifier_options
  FOR EACH ROW EXECUTE FUNCTION public.mvp17_lock_modifier_group_relation();

CREATE OR REPLACE FUNCTION public.lock_combo_rows(p_tenant_id uuid, p_store_id uuid, p_items jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_combo_ids uuid[];
  v_prods uuid[];
  v_vars uuid[];
  v_groups uuid[];
  v_id uuid;
BEGIN
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT (e.value->>'productId')::uuid), '{}') INTO v_combo_ids
  FROM pg_catalog.jsonb_array_elements(p_items) e
  WHERE e.value->>'itemKind' = 'combo' AND public.mvp17_is_uuid(e.value->>'productId');
  IF pg_catalog.cardinality(v_combo_ids) = 0 THEN RETURN; END IF;

  PERFORM 1 FROM public.catalog_combo_definitions d
  WHERE d.tenant_id = p_tenant_id AND d.product_id = ANY(v_combo_ids) ORDER BY d.product_id FOR SHARE;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT x.pid), '{}'), COALESCE(pg_catalog.array_agg(DISTINCT x.vid), '{}') INTO v_prods, v_vars
  FROM (
    SELECT d.product_id AS pid, d.combo_variant_id AS vid
    FROM public.catalog_combo_definitions d WHERE d.tenant_id = p_tenant_id AND d.product_id = ANY(v_combo_ids)
    UNION
    SELECT (i.value->>'componentProductId')::uuid, (i.value->>'componentVariantId')::uuid
    FROM public.catalog_combo_definitions d
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(d.published_snapshot->'groups') g
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(g.value->'items') i
    WHERE d.tenant_id = p_tenant_id AND d.product_id = ANY(v_combo_ids) AND d.published_snapshot IS NOT NULL
  ) x;

  PERFORM 1 FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = ANY(v_prods) ORDER BY p.id FOR SHARE;
  PERFORM 1 FROM public.catalog_categories c
    WHERE c.tenant_id = p_tenant_id AND c.id IN (SELECT p.category_id FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = ANY(v_prods))
    ORDER BY c.id FOR SHARE;

  FOR v_id IN SELECT pg_catalog.unnest(v_prods) ORDER BY 1 LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('mvp17_prod:' || p_tenant_id::text || ':' || v_id::text, 0)
    );
  END LOOP;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pg.group_id), '{}') INTO v_groups
  FROM public.catalog_product_groups pg WHERE pg.tenant_id = p_tenant_id AND pg.product_id = ANY(v_prods);
  PERFORM 1 FROM public.catalog_modifier_groups g WHERE g.tenant_id = p_tenant_id AND g.id = ANY(v_groups) ORDER BY g.id FOR SHARE;

  FOR v_id IN SELECT pg_catalog.unnest(v_groups) ORDER BY 1 LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('mvp17_mgrp:' || p_tenant_id::text || ':' || v_id::text, 0)
    );
  END LOOP;

  PERFORM 1 FROM public.catalog_variants v WHERE v.tenant_id = p_tenant_id AND v.id = ANY(v_vars) ORDER BY v.id FOR SHARE;
  PERFORM 1 FROM public.catalog_store_variants sv
    WHERE sv.tenant_id = p_tenant_id AND sv.store_id = p_store_id AND sv.variant_id = ANY(v_vars) ORDER BY sv.variant_id FOR SHARE;
  PERFORM 1 FROM public.catalog_modifier_options o WHERE o.tenant_id = p_tenant_id AND o.group_id = ANY(v_groups) ORDER BY o.id FOR SHARE;
END;
$$;

-- Fonte AUTORITATIVA do preço de combos. O TypeScript apenas consulta esta função (quote) e o checkout a revalida
-- dentro da transação. Paridade de complementos com catalog-pricing.ts é coberta por teste.
CREATE OR REPLACE FUNCTION public.resolve_combo_sale(
  p_tenant_id uuid, p_store_id uuid, p_selection jsonb, p_at timestamptz DEFAULT pg_catalog.clock_timestamp()
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def public.catalog_combo_definitions%ROWTYPE;
  v_product public.catalog_products%ROWTYPE;
  v_picks jsonb;
  v_pick jsonb;
  v_gpicks jsonb;
  v_group jsonb;
  v_item jsonb;
  v_snap jsonb;
  v_combo_id uuid;
  v_tz text;
  v_base integer;
  v_variant_name text;
  v_count integer;
  v_expected integer;
  v_matched integer := 0;
  v_comp_price integer;
  v_surcharge integer;
  v_mods jsonb;
  v_components jsonb := '[]'::jsonb;
  v_sum_prices bigint := 0;
  v_sum_surcharges bigint := 0;
  v_extras bigint := 0;
  v_waived bigint := 0;
  v_mode text;
  v_discount integer;
  v_unit bigint;
  v_result jsonb;
  v_prod_name text;
  v_var_name text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_selection) <> 'object' OR NOT public.mvp17_is_uuid(p_selection->>'comboProductId')
     OR COALESCE(p_selection->>'comboVersion', '') !~ '^[0-9]{1,9}$' THEN
    RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
  END IF;
  v_picks := COALESCE(p_selection->'picks', '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_picks) <> 'array' OR pg_catalog.jsonb_array_length(v_picks) > 60 THEN
    RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
  END IF;
  FOR v_pick IN SELECT value FROM pg_catalog.jsonb_array_elements(v_picks) LOOP
    IF pg_catalog.jsonb_typeof(v_pick) <> 'object' OR NOT public.mvp17_is_uuid(v_pick->>'groupId') OR NOT public.mvp17_is_uuid(v_pick->>'itemId')
       OR (v_pick ? 'selections' AND pg_catalog.jsonb_typeof(v_pick->'selections') <> 'array') THEN
      RAISE EXCEPTION 'combo_invalid_selection' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  v_combo_id := (p_selection->>'comboProductId')::uuid;
  SELECT * INTO v_def FROM public.catalog_combo_definitions WHERE tenant_id = p_tenant_id AND product_id = v_combo_id;
  IF NOT FOUND OR v_def.status <> 'published' OR v_def.published_snapshot IS NULL THEN
    RAISE EXCEPTION 'combo_unavailable' USING ERRCODE = 'P0001';
  END IF;
  IF v_def.published_version <> (p_selection->>'comboVersion')::integer THEN
    RAISE EXCEPTION 'combo_version_changed' USING ERRCODE = 'P0001';
  END IF;
  v_tz := public.mvp17_store_timezone(p_tenant_id, p_store_id);
  IF NOT public.mvp17_schedule_ok(v_def.valid_from, v_def.valid_until, v_def.days_of_week, v_def.time_start, v_def.time_end, v_tz, p_at) THEN
    RAISE EXCEPTION 'combo_outside_schedule' USING ERRCODE = 'P0001';
  END IF;
  SELECT p.* INTO v_product FROM public.catalog_products p
  JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
  WHERE p.tenant_id = p_tenant_id AND p.id = v_combo_id AND p.product_kind = 'combo' AND p.status <> 'archived';
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_unavailable' USING ERRCODE = 'P0001'; END IF;
  SELECT COALESCE(sv.price_override_cents, v.price_cents), v.name INTO v_base, v_variant_name
  FROM public.catalog_variants v
  JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.store_id = p_store_id AND sv.variant_id = v.id AND sv.available
  WHERE v.tenant_id = p_tenant_id AND v.id = v_def.combo_variant_id AND v.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'combo_unavailable_in_store' USING ERRCODE = 'P0001'; END IF;

  v_snap := v_def.published_snapshot;
  v_mode := v_snap->>'pricingMode';
  v_discount := (v_snap->>'discountValue')::integer;

  FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_snap->'groups') ORDER BY (value->>'position')::integer, value->>'id' LOOP
    SELECT COALESCE(pg_catalog.jsonb_agg(t.pk ORDER BY t.ord), '[]'::jsonb) INTO v_gpicks
    FROM pg_catalog.jsonb_array_elements(v_picks) WITH ORDINALITY t(pk, ord)
    WHERE pg_catalog.lower(t.pk->>'groupId') = v_group->>'id';
    v_count := pg_catalog.jsonb_array_length(v_gpicks);
    v_matched := v_matched + v_count;

    IF v_group->>'kind' = 'fixed' THEN
      SELECT COALESCE(sum((i.value->>'quantity')::integer), 0) INTO v_expected FROM pg_catalog.jsonb_array_elements(v_group->'items') i;
      IF v_count <> v_expected THEN RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001'; END IF;
      FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
        IF (SELECT count(*) FROM pg_catalog.jsonb_array_elements(v_gpicks) x WHERE pg_catalog.lower(x->>'itemId') = v_item->>'id') <> (v_item->>'quantity')::integer THEN
          RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
    ELSE
      IF v_count < (v_group->>'minQuantity')::integer OR v_count > (v_group->>'maxQuantity')::integer THEN
        RAISE EXCEPTION 'combo_group_cardinality' USING ERRCODE = 'P0001';
      END IF;
      FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(v_group->'items') LOOP
        IF (SELECT count(*) FROM pg_catalog.jsonb_array_elements(v_gpicks) x WHERE pg_catalog.lower(x->>'itemId') = v_item->>'id')
           > COALESCE((v_item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer) THEN
          RAISE EXCEPTION 'combo_item_limit' USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
    END IF;

    FOR v_pick IN SELECT value FROM pg_catalog.jsonb_array_elements(v_gpicks) LOOP
      SELECT i.value INTO v_item FROM pg_catalog.jsonb_array_elements(v_group->'items') i WHERE i.value->>'id' = pg_catalog.lower(v_pick->>'itemId');
      IF v_item IS NULL THEN RAISE EXCEPTION 'combo_invalid_pick' USING ERRCODE = 'P0001'; END IF;
      v_comp_price := public.mvp17_component_price(p_tenant_id, p_store_id, (v_item->>'componentVariantId')::uuid);
      IF v_comp_price IS NULL THEN RAISE EXCEPTION 'combo_component_unavailable' USING ERRCODE = 'P0001'; END IF;
      v_surcharge := CASE WHEN v_mode = 'fixed' THEN 0 ELSE (v_item->>'surchargeCents')::integer END;
      v_mods := public.price_component_modifiers(
        p_tenant_id, (v_item->>'componentProductId')::uuid, COALESCE(v_pick->'selections', '[]'::jsonb),
        COALESCE((v_item->>'modifiersIncluded')::boolean, false));
      SELECT p.name INTO v_prod_name FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = (v_item->>'componentProductId')::uuid;
      SELECT v.name INTO v_var_name FROM public.catalog_variants v WHERE v.tenant_id = p_tenant_id AND v.id = (v_item->>'componentVariantId')::uuid;
      v_sum_prices := v_sum_prices + v_comp_price;
      v_sum_surcharges := v_sum_surcharges + v_surcharge;
      v_extras := v_extras + (v_mods->>'extrasCents')::bigint;
      v_waived := v_waived + (v_mods->>'waivedCents')::bigint;
      v_components := v_components || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'groupId', v_group->>'id', 'groupName', v_group->>'name', 'itemId', v_item->>'id',
        'productId', v_item->>'componentProductId', 'productName', v_prod_name,
        'variantId', v_item->>'componentVariantId', 'variantName', v_var_name,
        'unitPriceCents', v_comp_price, 'surchargeCents', v_surcharge,
        'modifiersIncluded', COALESCE((v_item->>'modifiersIncluded')::boolean, false),
        'modifiers', v_mods->'lines', 'extrasCents', (v_mods->>'extrasCents')::bigint, 'waivedCents', (v_mods->>'waivedCents')::bigint
      ));
    END LOOP;
  END LOOP;
  IF v_matched <> pg_catalog.jsonb_array_length(v_picks) THEN
    RAISE EXCEPTION 'combo_invalid_pick' USING ERRCODE = 'P0001';
  END IF;

  -- Descontos do combo ficam incorporados ao preço comercial; divisão inteira = desconto arredondado para baixo.
  v_unit := CASE v_mode
    WHEN 'fixed' THEN v_base
    WHEN 'fixed_plus_surcharges' THEN v_base + v_sum_surcharges
    WHEN 'sum_discount_fixed' THEN GREATEST(0, v_sum_prices + v_sum_surcharges - v_discount)
    WHEN 'sum_discount_percent' THEN (v_sum_prices + v_sum_surcharges) - ((v_sum_prices + v_sum_surcharges) * v_discount) / 100
  END;
  IF v_unit IS NULL OR v_unit + v_extras > 100000000 THEN RAISE EXCEPTION 'price_overflow' USING ERRCODE = 'P0001'; END IF;

  v_result := pg_catalog.jsonb_build_object(
    'schemaVersion', 1, 'comboProductId', v_combo_id, 'comboVersion', v_def.published_version,
    'comboVariantId', v_def.combo_variant_id, 'comboName', v_product.name, 'comboVariantName', v_variant_name,
    'storeId', p_store_id, 'pricingMode', v_mode, 'discountValue', v_discount,
    'baseCents', v_unit, 'extrasCents', v_extras, 'unitTotalCents', v_unit + v_extras,
    'referenceCents', v_sum_prices, 'savingsCents', GREATEST(0, v_sum_prices - v_unit),
    'waivedModifiersCents', v_waived, 'components', v_components
  );
  RETURN v_result || pg_catalog.jsonb_build_object(
    'compositionHash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_result::text, 'UTF8')), 'hex'));
END;
$$;

-- Prepara os itens de um pedido: combos recebem composição autoritativa; itens simples nunca podem apontar para combo.
CREATE OR REPLACE FUNCTION public.resolve_combo_order_items(p_tenant_id uuid, p_store_id uuid, p_items jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_out jsonb := '[]'::jsonb;
  v_item jsonb;
  v_res jsonb;
  v_qty integer;
  v_kind text;
BEGIN
  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    v_kind := COALESCE(v_item->>'itemKind', 'simple');
    IF v_kind = 'combo' THEN
      IF NOT public.mvp17_is_uuid(v_item->>'productId') OR COALESCE(v_item->>'quantity', '') !~ '^[0-9]{1,3}$'
         OR COALESCE(v_item->>'unitPriceCents', '') !~ '^[0-9]{1,9}$'
         OR COALESCE(v_item->>'extrasCents', '') !~ '^[0-9]{1,9}$'
         OR pg_catalog.jsonb_typeof(v_item->'combo') <> 'object' THEN
        RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
      END IF;
      v_qty := (v_item->>'quantity')::integer;
      v_res := public.resolve_combo_sale(p_tenant_id, p_store_id, pg_catalog.jsonb_build_object(
        'comboProductId', v_item->>'productId', 'comboVersion', v_item->'combo'->'comboVersion', 'picks', COALESCE(v_item->'combo'->'picks', '[]'::jsonb)));
      IF (v_item->>'variantId') IS DISTINCT FROM (v_res->>'comboVariantId') THEN
        RAISE EXCEPTION 'combo_invalid_variant' USING ERRCODE = 'P0001';
      END IF;
      IF (v_item->>'unitPriceCents')::integer IS DISTINCT FROM (v_res->>'baseCents')::integer
         OR (v_item->>'extrasCents')::integer IS DISTINCT FROM (v_res->>'extrasCents')::integer THEN
        RAISE EXCEPTION 'combo_price_changed' USING ERRCODE = 'P0001';
      END IF;
      v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'itemKind', 'combo', 'productId', v_res->>'comboProductId', 'productName', v_res->>'comboName',
        'variantId', v_res->>'comboVariantId', 'variantName', v_res->>'comboVariantName', 'quantity', v_qty,
        'unitPriceCents', (v_res->>'baseCents')::integer, 'extrasCents', (v_res->>'extrasCents')::integer,
        'totalCents', v_qty * ((v_res->>'baseCents')::integer + (v_res->>'extrasCents')::integer),
        'modifiers', '[]'::jsonb, 'comboVersion', (v_res->>'comboVersion')::integer,
        'composition', v_res - 'compositionHash', 'compositionHash', v_res->>'compositionHash'));
    ELSIF v_kind = 'simple' THEN
      IF public.mvp17_is_uuid(v_item->>'productId') AND EXISTS (
        SELECT 1 FROM public.catalog_products p
        WHERE p.tenant_id = p_tenant_id AND p.id = (v_item->>'productId')::uuid AND p.product_kind = 'combo'
      ) THEN
        RAISE EXCEPTION 'combo_requires_composition' USING ERRCODE = 'P0001';
      END IF;
      v_out := v_out || pg_catalog.jsonb_build_array(v_item - 'itemKind' - 'combo' - 'composition' - 'compositionHash' - 'comboVersion');
    ELSE
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  RETURN v_out;
END;
$$;

-- Vitrine pública: combos vendáveis agora na unidade, com preço mínimo e economia reais (composição válida mais barata).
CREATE OR REPLACE FUNCTION public.combo_storefront_summary(
  p_tenant_id uuid, p_store_id uuid, p_at timestamptz DEFAULT pg_catalog.clock_timestamp()
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_def record;
  v_group jsonb;
  v_item record;
  v_tz text := public.mvp17_store_timezone(p_tenant_id, p_store_id);
  v_out jsonb := '[]'::jsonb;
  v_base integer;
  v_ok boolean;
  v_sum bigint;
  v_sur bigint;
  v_mods bigint;
  v_need integer;
  v_cap integer;
  v_take integer;
  v_mode text;
  v_discount integer;
  v_unit bigint;
  v_mod_cost integer;
  v_price integer;
  v_surcharge integer;
BEGIN
  FOR v_def IN
    SELECT d.* FROM public.catalog_combo_definitions d
    JOIN public.catalog_products p ON p.tenant_id = d.tenant_id AND p.id = d.product_id AND p.status <> 'archived'
    JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
    WHERE d.tenant_id = p_tenant_id AND d.status = 'published' AND d.published_snapshot IS NOT NULL
    ORDER BY p.position, d.product_id
  LOOP
    CONTINUE WHEN NOT public.mvp17_schedule_ok(v_def.valid_from, v_def.valid_until, v_def.days_of_week, v_def.time_start, v_def.time_end, v_tz, p_at);
    SELECT COALESCE(sv.price_override_cents, v.price_cents) INTO v_base
    FROM public.catalog_variants v
    JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.store_id = p_store_id AND sv.variant_id = v.id AND sv.available
    WHERE v.tenant_id = p_tenant_id AND v.id = v_def.combo_variant_id AND v.active;
    CONTINUE WHEN v_base IS NULL;

    v_mode := v_def.published_snapshot->>'pricingMode';
    v_discount := (v_def.published_snapshot->>'discountValue')::integer;
    v_ok := true; v_sum := 0; v_sur := 0; v_mods := 0;
    FOR v_group IN SELECT value FROM pg_catalog.jsonb_array_elements(v_def.published_snapshot->'groups') LOOP
      v_need := CASE WHEN v_group->>'kind' = 'fixed' THEN NULL ELSE (v_group->>'minQuantity')::integer END;
      FOR v_item IN
        SELECT q.item, q.price, q.modcost
        FROM (
          SELECT i.value AS item,
                 public.mvp17_component_price(p_tenant_id, p_store_id, (i.value->>'componentVariantId')::uuid) AS price,
                 public.mvp17_min_modifier_cost(p_tenant_id, (i.value->>'componentProductId')::uuid, COALESCE((i.value->>'modifiersIncluded')::boolean, false)) AS modcost
          FROM pg_catalog.jsonb_array_elements(v_group->'items') i
        ) q
        ORDER BY
          CASE v_mode
            WHEN 'fixed' THEN COALESCE(q.modcost, 0)::bigint
            WHEN 'fixed_plus_surcharges' THEN (COALESCE((q.item->>'surchargeCents')::bigint, 0) + COALESCE(q.modcost, 0)::bigint)
            WHEN 'sum_discount_fixed' THEN (COALESCE(q.price, 0)::bigint + COALESCE((q.item->>'surchargeCents')::bigint, 0) + COALESCE(q.modcost, 0)::bigint)
            ELSE ((COALESCE(q.price, 0)::bigint + COALESCE((q.item->>'surchargeCents')::bigint, 0)) * (100 - v_discount) + COALESCE(q.modcost, 0)::bigint * 100)
          END,
          q.item->>'id'
      LOOP
        v_price := v_item.price;
        v_mod_cost := v_item.modcost;
        v_surcharge := CASE WHEN v_mode = 'fixed' THEN 0 ELSE (v_item.item->>'surchargeCents')::integer END;
        IF v_group->>'kind' = 'fixed' THEN
          IF v_price IS NULL OR v_mod_cost IS NULL THEN v_ok := false; EXIT; END IF;
          v_take := (v_item.item->>'quantity')::integer;
        ELSE
          CONTINUE WHEN v_price IS NULL OR v_mod_cost IS NULL OR v_need <= 0;
          v_cap := LEAST(COALESCE((v_item.item->>'maxPicks')::integer, (v_group->>'maxQuantity')::integer), (v_group->>'maxQuantity')::integer);
          v_take := LEAST(v_need, v_cap);
          v_need := v_need - v_take;
        END IF;
        v_sum := v_sum + v_take::bigint * v_price;
        v_sur := v_sur + v_take::bigint * v_surcharge;
        v_mods := v_mods + v_take::bigint * v_mod_cost;
      END LOOP;
      IF NOT v_ok OR (v_group->>'kind' = 'choice' AND v_need > 0) THEN v_ok := false; EXIT; END IF;
    END LOOP;
    CONTINUE WHEN NOT v_ok;

    v_unit := CASE v_mode
      WHEN 'fixed' THEN v_base
      WHEN 'fixed_plus_surcharges' THEN v_base + v_sur
      WHEN 'sum_discount_fixed' THEN GREATEST(0, v_sum + v_sur - v_discount)
      ELSE (v_sum + v_sur) - ((v_sum + v_sur) * v_discount) / 100
    END;
    v_out := v_out || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'productId', v_def.product_id, 'variantId', v_def.combo_variant_id, 'version', v_def.published_version,
      'minPriceCents', v_unit + v_mods, 'referenceCents', v_sum, 'savingsCents', GREATEST(0, v_sum - v_unit)
    ));
  END LOOP;
  RETURN v_out;
END;
$$;

-- Mais vendidos com evidência real da unidade (itens associados de pedidos não cancelados e não estornados).
CREATE OR REPLACE FUNCTION public.showcase_best_sellers(
  p_tenant_id uuid, p_store_id uuid, p_since timestamptz, p_limit integer, p_min_units integer
) RETURNS TABLE (product_id uuid, units bigint, orders bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT oi.product_id, sum(oi.quantity)::bigint, count(DISTINCT oi.order_id)::bigint
  FROM public.order_items oi
  JOIN public.orders o ON o.tenant_id = oi.tenant_id AND o.id = oi.order_id
  WHERE o.tenant_id = p_tenant_id AND o.store_id = p_store_id AND o.created_at >= p_since
    AND o.operational_status <> 'canceled' AND o.payment_status NOT IN ('refunded', 'canceled')
    AND oi.product_id IS NOT NULL AND NOT oi.is_unmapped
  GROUP BY oi.product_id
  HAVING sum(oi.quantity) >= p_min_units
  ORDER BY 2 DESC, oi.product_id
  LIMIT LEAST(GREATEST(p_limit, 1), 50);
$$;

-- Salva (cria/edita) uma vitrine com CAS de revisão e substituição atômica dos itens manuais.
CREATE OR REPLACE FUNCTION public.save_showcase(
  p_tenant_id uuid, p_showcase_id uuid, p_expected_revision integer, p_fields jsonb, p_product_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.catalog_showcases%ROWTYPE;
  v_id uuid := p_showcase_id;
  v_days smallint[];
  v_pid uuid;
  v_pos integer := 0;
  v_sched jsonb := COALESCE(p_fields->'schedule', '{}'::jsonb);
BEGIN
  IF pg_catalog.jsonb_typeof(v_sched->'daysOfWeek') = 'array' THEN
    SELECT pg_catalog.array_agg(x::smallint ORDER BY x::smallint) INTO v_days FROM pg_catalog.jsonb_array_elements_text(v_sched->'daysOfWeek') x;
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.catalog_showcases (
      tenant_id, name, kind, max_items, sort_mode, period_days, min_evidence, label_id, position,
      valid_from, valid_until, days_of_week, time_start, time_end
    ) VALUES (
      p_tenant_id, p_fields->>'name', p_fields->>'kind', COALESCE((p_fields->>'maxItems')::integer, 12),
      COALESCE(p_fields->>'sortMode', 'manual'), COALESCE((p_fields->>'periodDays')::integer, 30),
      COALESCE((p_fields->>'minEvidence')::integer, 5), (p_fields->>'labelId')::uuid, COALESCE((p_fields->>'position')::integer, 0),
      (v_sched->>'validFrom')::timestamptz, (v_sched->>'validUntil')::timestamptz, v_days,
      (v_sched->>'timeStart')::time, (v_sched->>'timeEnd')::time
    ) RETURNING id INTO v_id;
  ELSE
    SELECT * INTO v_row FROM public.catalog_showcases WHERE tenant_id = p_tenant_id AND id = v_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'showcase_not_found' USING ERRCODE = 'P0001'; END IF;
    IF v_row.status = 'archived' THEN RAISE EXCEPTION 'showcase_archived' USING ERRCODE = 'P0001'; END IF;
    IF p_expected_revision IS NULL OR v_row.revision <> p_expected_revision THEN
      RAISE EXCEPTION 'showcase_revision_conflict' USING ERRCODE = 'P0001';
    END IF;
    UPDATE public.catalog_showcases SET
      name = p_fields->>'name', kind = p_fields->>'kind', max_items = COALESCE((p_fields->>'maxItems')::integer, 12),
      sort_mode = COALESCE(p_fields->>'sortMode', 'manual'), period_days = COALESCE((p_fields->>'periodDays')::integer, 30),
      min_evidence = COALESCE((p_fields->>'minEvidence')::integer, 5), label_id = (p_fields->>'labelId')::uuid,
      position = COALESCE((p_fields->>'position')::integer, 0),
      valid_from = (v_sched->>'validFrom')::timestamptz, valid_until = (v_sched->>'validUntil')::timestamptz,
      days_of_week = v_days, time_start = (v_sched->>'timeStart')::time, time_end = (v_sched->>'timeEnd')::time,
      revision = revision + 1
    WHERE tenant_id = p_tenant_id AND id = v_id;
  END IF;
  DELETE FROM public.catalog_showcase_items WHERE tenant_id = p_tenant_id AND showcase_id = v_id;
  FOREACH v_pid IN ARRAY COALESCE(p_product_ids, '{}'::uuid[]) LOOP
    INSERT INTO public.catalog_showcase_items (tenant_id, showcase_id, product_id, position) VALUES (p_tenant_id, v_id, v_pid, v_pos);
    v_pos := v_pos + 1;
  END LOOP;
  SELECT * INTO v_row FROM public.catalog_showcases WHERE tenant_id = p_tenant_id AND id = v_id;
  RETURN pg_catalog.jsonb_build_object('id', v_id, 'revision', v_row.revision, 'status', v_row.status);
END;
$$;

-- Vitrines ativas, aplicáveis à unidade e dentro do agendamento (fuso da unidade).
CREATE OR REPLACE FUNCTION public.showcases_for_store(p_tenant_id uuid, p_store_id uuid, p_at timestamptz DEFAULT pg_catalog.clock_timestamp())
RETURNS SETOF public.catalog_showcases
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.* FROM public.catalog_showcases s
  JOIN public.catalog_showcase_stores ss ON ss.tenant_id = s.tenant_id AND ss.showcase_id = s.id AND ss.store_id = p_store_id
  WHERE s.tenant_id = p_tenant_id AND s.status = 'active'
    AND public.mvp17_schedule_ok(s.valid_from, s.valid_until, s.days_of_week, s.time_start, s.time_end,
                                 public.mvp17_store_timezone(p_tenant_id, p_store_id), p_at)
  ORDER BY s.position, s.id;
$$;

-- Garante que buscas do catálogo simples nunca incluam combos.
CREATE OR REPLACE FUNCTION public.catalog_search_products(
  p_tenant_id uuid, p_store_id uuid, p_status text, p_category_id uuid,
  p_search text, p_availability text, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH filtered AS MATERIALIZED (
    SELECT p.* FROM public.catalog_products p
    WHERE p.tenant_id = p_tenant_id
      AND p.product_kind = 'simple'
      AND (p_status IS NULL OR p.status = p_status)
      AND (p_category_id IS NULL OR p.category_id = p_category_id)
      AND (p_search = '' OR pg_catalog.strpos(pg_catalog.lower(p.name), pg_catalog.lower(p_search)) > 0)
      AND (p_availability IS NULL OR (
        EXISTS (
          SELECT 1 FROM public.catalog_store_variants sv
          JOIN public.catalog_variants v ON v.tenant_id = sv.tenant_id AND v.product_id = sv.product_id AND v.id = sv.variant_id
          WHERE sv.tenant_id = p_tenant_id AND sv.store_id = p_store_id AND sv.product_id = p.id AND sv.available AND v.active
        ) = (p_availability = 'available')
      ))
  ), page AS (
    SELECT * FROM filtered ORDER BY position, id LIMIT p_limit OFFSET p_offset
  )
  SELECT pg_catalog.jsonb_build_object('items', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) ORDER BY position, id) FROM page), '[]'::jsonb), 'total', (SELECT pg_catalog.count(*) FROM filtered), 'limit', p_limit, 'offset', p_offset);
$$;

-- ============================================================================
-- 7. Permissões de execução (somente service_role)
-- ============================================================================
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.catalog_products_combo_guard()', 'public.order_items_combo_guard()', 'public.integration_mappings_combo_guard()',
    'public.combo_group_items_guard()',
    'public.mvp17_is_uuid(text)', 'public.mvp17_store_timezone(uuid,uuid)',
    'public.mvp17_schedule_ok(timestamptz,timestamptz,smallint[],time,time,text,timestamptz)',
    'public.mvp17_component_price(uuid,uuid,uuid)', 'public.price_component_modifiers(uuid,uuid,jsonb,boolean)',
    'public.mvp17_min_modifier_cost(uuid,uuid,boolean)',
    'public.create_combo_draft(uuid,uuid,text,text,integer,text,integer)',
    'public.save_combo_draft(uuid,uuid,integer,jsonb)', 'public.mvp17_combo_draft_snapshot(uuid,uuid)',
    'public.publish_combo(uuid,uuid,integer,uuid)', 'public.set_combo_status(uuid,uuid,text)',
    'public.duplicate_combo(uuid,uuid,text)', 'public.mvp17_combo_summary(uuid,uuid)',
    'public.lock_combo_rows(uuid,uuid,jsonb)', 'public.resolve_combo_sale(uuid,uuid,jsonb,timestamptz)',
    'public.mvp17_lock_product_relation()', 'public.mvp17_lock_modifier_group_relation()',
    'public.resolve_combo_order_items(uuid,uuid,jsonb)', 'public.combo_storefront_summary(uuid,uuid,timestamptz)',
    'public.showcase_best_sellers(uuid,uuid,timestamptz,integer,integer)',
    'public.save_showcase(uuid,uuid,integer,jsonb,uuid[])', 'public.showcases_for_store(uuid,uuid,timestamptz)',
    'public.catalog_search_products(uuid,uuid,text,uuid,text,text,integer,integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ============================================================================
-- 8. create_public_order: integração com a validação transacional de combos
--    (cópia fiel da versão da migration #54; únicas mudanças: v_items, lock/resolve de combos e colunas de composição)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_public_order(
  p_tenant_id uuid,
  p_store_id uuid,
  p_idempotency_key uuid,
  p_request_hash text,
  p_payload jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_existing public.orders%ROWTYPE;
  v_settings public.store_order_settings%ROWTYPE;
  v_zone public.delivery_zones%ROWTYPE;
  v_quote public.delivery_quotes%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
  v_cb_settings public.cashback_settings%ROWTYPE;
  v_pts_settings public.loyalty_points_settings%ROWTYPE;
  v_reward public.loyalty_rewards%ROWTYPE;
  v_consumer public.consumer_accounts%ROWTYPE;
  v_cb_row RECORD;
  v_pts_row RECORD;
  v_live_eval jsonb;
  v_mode text;
  v_zone_id uuid := NULL;
  v_zone_name text := NULL;
  v_area_id uuid := NULL;
  v_quote_id uuid := NULL;
  v_coverage_snapshot jsonb := NULL;
  v_consumer_account_id uuid := NULL;
  v_customer_id uuid;
  v_order_id uuid;
  v_item_id uuid;
  v_checkout_line_index integer := 0;
  v_number integer;
  v_item jsonb;
  v_modifier jsonb;
  v_subtotal integer := 0;
  v_delivery_fee integer := 0;
  v_discount integer := 0;
  v_total integer;
  v_coupon_id uuid := NULL;
  v_coupon_code text := NULL;
  v_phone_hash text := NULL;
  v_phone_digits text := '';
  v_eligible_subtotal integer := 0;
  v_prod_cat_id uuid;
  v_prior_orders integer := 0;
  v_cashback_redeem integer := 0;
  v_points_reward_id uuid := NULL;
  v_points_redeemed integer := 0;
  v_promo_snapshot jsonb := NULL;
  v_total_uses integer := 0;
  v_customer_uses integer := 0;
  v_available_cb integer := 0;
  v_available_pts integer := 0;
  v_to_consume integer := 0;
  v_take integer := 0;
  v_items jsonb;
BEGIN
  IF p_request_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_payload) <> 'object' OR jsonb_typeof(p_payload->'items') <> 'array' OR jsonb_array_length(p_payload->'items') NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION 'invalid_order_payload' USING ERRCODE = 'P0001';
  END IF;

  -- Serializa retries/concorrência por chave de idempotência antes da checagem e inserção.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('order_idem:' || p_tenant_id::text || ':' || p_store_id::text || ':' || p_idempotency_key::text, 0)
  );

  -- Valida identidade do consumidor ANTES de qualquer resposta de replay.
  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'consumerAccountId', '')), '') IS NOT NULL THEN
    v_consumer_account_id := (p_payload->>'consumerAccountId')::uuid;
    SELECT * INTO v_consumer
    FROM public.consumer_accounts
    WHERE id = v_consumer_account_id
      AND status = 'active'
      AND anonymized_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'consumer_not_active' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.orders WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.consumer_account_id IS DISTINCT FROM v_consumer_account_id THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object(
      'id', v_existing.id,
      'publicToken', v_existing.public_token,
      'orderNumber', v_existing.order_number,
      'subtotalCents', v_existing.subtotal_cents,
      'discountCents', v_existing.discount_cents,
      'totalCents', v_existing.total_cents,
      'deliveryFeeCents', v_existing.delivery_fee_cents,
      'couponCode', v_existing.coupon_code,
      'cashbackRedeemedCents', v_existing.cashback_redeemed_cents,
      'pointsRedeemed', v_existing.points_redeemed,
      'operationalStatus', v_existing.operational_status,
      'paymentStatus', v_existing.payment_status,
      'replayed', true
    );
  END IF;

  SELECT * INTO v_settings FROM public.store_order_settings WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkout_not_configured' USING ERRCODE = 'P0001'; END IF;

  SELECT mode INTO v_mode FROM public.delivery_area_modes WHERE tenant_id = p_tenant_id AND store_id = p_store_id;
  v_mode := COALESCE(v_mode, 'LEGACY');

  IF p_payload->>'fulfillmentType' = 'delivery' THEN
    IF NOT v_settings.delivery_enabled OR p_payload->'deliveryAddress' IS NULL THEN
      RAISE EXCEPTION 'delivery_not_available' USING ERRCODE = 'P0001';
    END IF;

    IF p_payload->>'deliveryZoneId' IS NOT NULL THEN
      SELECT * INTO v_zone FROM public.delivery_zones WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = (p_payload->>'deliveryZoneId')::uuid AND active;
      IF NOT FOUND THEN RAISE EXCEPTION 'delivery_zone_not_available' USING ERRCODE = 'P0001'; END IF;
      v_delivery_fee := v_zone.fee_cents;
      v_zone_id := v_zone.id;
      v_zone_name := v_zone.name;

      IF p_payload ? 'expectedDeliveryFeeCents' AND p_payload->>'expectedDeliveryFeeCents' IS NOT NULL THEN
        IF (p_payload->>'expectedDeliveryFeeCents')::integer <> v_delivery_fee THEN
          RAISE EXCEPTION 'delivery_fee_mismatch' USING ERRCODE = 'P0001';
        END IF;
      END IF;

      IF v_mode = 'SHADOW' AND p_payload->>'deliveryQuoteId' IS NOT NULL THEN
        SELECT * INTO v_quote
        FROM public.delivery_quotes
        WHERE id = (p_payload->>'deliveryQuoteId')::uuid
          AND tenant_id = p_tenant_id
          AND store_id = p_store_id;
        IF FOUND THEN
          v_quote_id := v_quote.id;
          v_live_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, v_quote.geocoded_longitude, v_quote.geocoded_latitude);
          IF (v_live_eval->>'decision') = 'allowed' AND v_live_eval ? 'areaId' THEN
            v_area_id := (v_live_eval->>'areaId')::uuid;
          END IF;
          v_coverage_snapshot := jsonb_build_object(
            'mode', 'SHADOW',
            'priceAuthority', 'LEGACY_ZONE',
            'legacyZoneId', v_zone.id,
            'legacyZoneName', v_zone.name,
            'appliedFeeCents', v_delivery_fee,
            'quoteId', v_quote.id,
            'quotedDecision', v_quote.decision,
            'quotedFeeCents', v_quote.fee_cents,
            'quotedRuleVersion', v_quote.rule_version,
            'shadowLiveEvaluation', v_live_eval,
            'evaluatedAt', pg_catalog.clock_timestamp()
          );
        END IF;
      END IF;
    ELSIF p_payload->>'deliveryQuoteId' IS NOT NULL THEN
      IF v_mode = 'LEGACY' OR COALESCE((p_payload->>'allowGeographicQuoteConfirmation')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION 'geographic_checkout_not_enabled' USING ERRCODE = 'P0001';
      END IF;

      SELECT * INTO v_quote
      FROM public.delivery_quotes
      WHERE id = (p_payload->>'deliveryQuoteId')::uuid
        AND tenant_id = p_tenant_id
        AND store_id = p_store_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'delivery_quote_not_found' USING ERRCODE = 'P0001'; END IF;
      IF v_quote.expires_at < pg_catalog.clock_timestamp() THEN RAISE EXCEPTION 'delivery_quote_expired' USING ERRCODE = 'P0001'; END IF;
      IF p_payload->>'deliveryAddressHash' IS NULL OR v_quote.address_hash <> (p_payload->>'deliveryAddressHash') THEN
        RAISE EXCEPTION 'delivery_quote_address_mismatch' USING ERRCODE = 'P0001';
      END IF;
      IF NOT v_quote.covered OR v_quote.decision <> 'allowed' OR v_quote.area_id IS NULL OR v_quote.fee_cents IS NULL THEN
        RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001';
      END IF;

      v_live_eval := public.evaluate_delivery_coverage_point(p_tenant_id, p_store_id, v_quote.geocoded_longitude, v_quote.geocoded_latitude);
      IF (v_live_eval->>'decision') <> 'allowed' THEN RAISE EXCEPTION 'delivery_address_not_covered' USING ERRCODE = 'P0001'; END IF;
      IF (v_live_eval->>'feeCents')::integer <> v_quote.fee_cents OR (v_live_eval->>'ruleVersion')::integer <> v_quote.rule_version THEN
        RAISE EXCEPTION 'delivery_quote_stale' USING ERRCODE = 'P0001';
      END IF;
      IF (p_payload->>'expectedDeliveryFeeCents')::integer <> v_quote.fee_cents THEN
        RAISE EXCEPTION 'delivery_fee_mismatch' USING ERRCODE = 'P0001';
      END IF;

      v_delivery_fee := v_quote.fee_cents;
      v_area_id := v_quote.area_id;
      v_quote_id := v_quote.id;
      v_coverage_snapshot := jsonb_build_object(
        'mode', v_mode,
        'priceAuthority', 'GEOGRAPHIC_AREA',
        'quoteId', v_quote.id,
        'areaId', v_quote.area_id,
        'ruleVersion', v_quote.rule_version,
        'appliedFeeCents', v_delivery_fee,
        'evaluatedAt', pg_catalog.clock_timestamp()
      );
    ELSE
      RAISE EXCEPTION 'delivery_zone_not_available' USING ERRCODE = 'P0001';
    END IF;
  ELSIF p_payload->>'fulfillmentType' = 'pickup' THEN
    IF NOT v_settings.pickup_enabled THEN RAISE EXCEPTION 'pickup_not_available' USING ERRCODE = 'P0001'; END IF;
  ELSE
    RAISE EXCEPTION 'invalid_fulfillment_type' USING ERRCODE = 'P0001';
  END IF;

  IF (p_payload->>'paymentMethod' = 'cash' AND NOT v_settings.cash_enabled)
     OR (p_payload->>'paymentMethod' = 'card' AND NOT v_settings.card_enabled)
     OR (p_payload->>'paymentMethod' = 'pix' AND NOT v_settings.pix_enabled) THEN
    RAISE EXCEPTION 'payment_method_not_available' USING ERRCODE = 'P0001';
  END IF;

  -- MVP-17: combos são revalidados e precificados na fronteira transacional (locks determinísticos);
  -- itens simples nunca podem apontar para produtos combo. Replay idempotente já retornou acima.
  PERFORM public.lock_combo_rows(p_tenant_id, p_store_id, p_payload->'items');
  v_items := public.resolve_combo_order_items(p_tenant_id, p_store_id, p_payload->'items');

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    IF COALESCE((v_item->>'quantity')::integer, 0) NOT BETWEEN 1 AND 50
       OR COALESCE((v_item->>'unitPriceCents')::integer, -1) < 0
       OR COALESCE((v_item->>'extrasCents')::integer, -1) < 0
       OR COALESCE((v_item->>'totalCents')::integer, -1) <> (v_item->>'quantity')::integer * ((v_item->>'unitPriceCents')::integer + (v_item->>'extrasCents')::integer) THEN
      RAISE EXCEPTION 'invalid_item_snapshot' USING ERRCODE = 'P0001';
    END IF;
    v_subtotal := v_subtotal + (v_item->>'totalCents')::integer;
  END LOOP;

  v_phone_digits := pg_catalog.regexp_replace(COALESCE(p_payload->>'customerPhone', ''), '\D', '', 'g');

  IF v_consumer_account_id IS NOT NULL THEN
    INSERT INTO public.customers (tenant_id, consumer_account_id, name, phone)
    VALUES (p_tenant_id, v_consumer_account_id, p_payload->>'customerName', v_phone_digits)
    ON CONFLICT (tenant_id, consumer_account_id) WHERE consumer_account_id IS NOT NULL
    DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
  ELSE
    INSERT INTO public.customers (tenant_id, name, phone)
    VALUES (p_tenant_id, p_payload->>'customerName', v_phone_digits)
    ON CONFLICT (tenant_id, phone) WHERE consumer_account_id IS NULL
    DO UPDATE SET name = EXCLUDED.name, updated_at = pg_catalog.now()
    RETURNING id INTO v_customer_id;
  END IF;

  -- Benefício promocional exclusivo por pedido: cupom OU cashback (autenticado) OU recompensa em pontos (autenticado)
  IF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'couponId', '')), '') IS NOT NULL THEN
    v_coupon_id := (p_payload->>'couponId')::uuid;
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE id = v_coupon_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_coupon.active THEN
      RAISE EXCEPTION 'coupon_unavailable' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.starts_at IS NOT NULL AND pg_catalog.now() < v_coupon.starts_at THEN
      RAISE EXCEPTION 'coupon_not_started' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.expires_at IS NOT NULL AND pg_catalog.now() > v_coupon.expires_at THEN
      RAISE EXCEPTION 'coupon_expired' USING ERRCODE = 'P0001';
    END IF;
    IF v_coupon.applies_to_fulfillment <> 'both' AND v_coupon.applies_to_fulfillment <> (p_payload->>'fulfillmentType') THEN
      RAISE EXCEPTION 'coupon_fulfillment_mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF v_subtotal < COALESCE(v_coupon.min_order_cents, 0) THEN
      RAISE EXCEPTION 'coupon_min_order_not_met' USING ERRCODE = 'P0001';
    END IF;

    IF pg_catalog.cardinality(v_coupon.eligible_product_ids) = 0
       AND pg_catalog.cardinality(v_coupon.eligible_category_ids) = 0 THEN
      v_eligible_subtotal := v_subtotal;
    ELSE
      v_eligible_subtotal := 0;
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
        SELECT category_id INTO v_prod_cat_id
        FROM public.catalog_products
        WHERE tenant_id = p_tenant_id AND id = (v_item->>'productId')::uuid;

        IF ((v_item->>'productId')::uuid = ANY(v_coupon.eligible_product_ids))
           OR (v_prod_cat_id IS NOT NULL AND v_prod_cat_id = ANY(v_coupon.eligible_category_ids)) THEN
          v_eligible_subtotal := v_eligible_subtotal + (v_item->>'totalCents')::integer;
        END IF;
      END LOOP;
    END IF;

    IF v_eligible_subtotal <= 0 THEN
      RAISE EXCEPTION 'coupon_no_eligible_items' USING ERRCODE = 'P0001';
    END IF;

    IF v_coupon.first_order_only THEN
      SELECT count(*) INTO v_prior_orders
      FROM public.orders o
      WHERE o.tenant_id = p_tenant_id
        AND o.store_id = p_store_id
        AND o.operational_status <> 'canceled'
        AND (
          o.customer_id = v_customer_id
          OR (v_consumer_account_id IS NOT NULL AND o.consumer_account_id = v_consumer_account_id)
          OR (v_phone_digits <> '' AND pg_catalog.regexp_replace(COALESCE(o.customer_phone, ''), '\D', '', 'g') = v_phone_digits)
        );
      IF v_prior_orders > 0 THEN
        RAISE EXCEPTION 'coupon_first_order_only' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_coupon.max_total_uses IS NOT NULL THEN
      SELECT count(*) INTO v_total_uses
      FROM public.coupon_redemptions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND coupon_id = v_coupon.id AND status = 'applied';
      IF v_total_uses >= v_coupon.max_total_uses THEN
        RAISE EXCEPTION 'coupon_usage_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_phone_hash := NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'customerPhoneHash', '')), '');
    IF v_coupon.max_uses_per_customer IS NOT NULL THEN
      SELECT count(*) INTO v_customer_uses
      FROM public.coupon_redemptions cr
      LEFT JOIN public.orders ord ON ord.id = cr.order_id
      WHERE cr.tenant_id = p_tenant_id
        AND cr.store_id = p_store_id
        AND cr.coupon_id = v_coupon.id
        AND cr.status = 'applied'
        AND (
          cr.customer_id = v_customer_id
          OR (v_consumer_account_id IS NOT NULL AND ord.consumer_account_id = v_consumer_account_id)
          OR (v_phone_hash IS NOT NULL AND cr.customer_phone_hash = v_phone_hash)
        );
      IF v_customer_uses >= v_coupon.max_uses_per_customer THEN
        RAISE EXCEPTION 'coupon_customer_limit_reached' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    IF v_coupon.discount_type = 'percentage' THEN
      v_discount := FLOOR((v_eligible_subtotal::bigint * v_coupon.discount_value::bigint) / 100)::integer;
      IF v_coupon.max_discount_cents IS NOT NULL THEN
        v_discount := LEAST(v_discount, v_coupon.max_discount_cents);
      END IF;
    ELSE
      v_discount := LEAST(v_eligible_subtotal, v_coupon.discount_value);
    END IF;
    v_discount := GREATEST(0, LEAST(v_subtotal, v_discount));

    IF p_payload ? 'discountCents' AND p_payload->>'discountCents' IS NOT NULL THEN
      IF (p_payload->>'discountCents')::integer <> v_discount THEN
        RAISE EXCEPTION 'coupon_policy_changed' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_coupon_code := v_coupon.code;
    v_promo_snapshot := jsonb_build_object(
      'type', 'coupon',
      'couponId', v_coupon.id,
      'code', v_coupon.code,
      'discountType', v_coupon.discount_type,
      'discountValue', v_coupon.discount_value,
      'discountCents', v_discount
    );
  ELSIF COALESCE((p_payload->>'cashbackRedeemedCents')::integer, 0) > 0 THEN
    IF v_consumer_account_id IS NULL THEN
      RAISE EXCEPTION 'consumer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_cb_settings
    FROM public.cashback_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_cb_settings.enabled THEN
      RAISE EXCEPTION 'cashback_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_cashback_redeem := LEAST(v_subtotal, (p_payload->>'cashbackRedeemedCents')::integer);
    IF v_cashback_redeem <= 0 THEN
      RAISE EXCEPTION 'invalid_cashback_amount' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('cb_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    -- Adquire lock FOR UPDATE nos lotes antes de apurar o saldo disponível.
    v_available_cb := 0;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_cents > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_cb := v_available_cb + v_cb_row.remaining_cents;
    END LOOP;

    IF v_available_cb < v_cashback_redeem THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    v_discount := v_cashback_redeem;
    v_promo_snapshot := jsonb_build_object(
      'type', 'cashback',
      'cashbackRedeemedCents', v_cashback_redeem
    );
  ELSIF NULLIF(pg_catalog.btrim(COALESCE(p_payload->>'pointsRewardId', '')), '') IS NOT NULL THEN
    IF v_consumer_account_id IS NULL THEN
      RAISE EXCEPTION 'consumer_required_for_loyalty' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO v_pts_settings
    FROM public.loyalty_points_settings
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    FOR SHARE;
    IF NOT FOUND OR NOT v_pts_settings.enabled THEN
      RAISE EXCEPTION 'loyalty_program_disabled' USING ERRCODE = 'P0001';
    END IF;

    v_points_reward_id := (p_payload->>'pointsRewardId')::uuid;
    SELECT * INTO v_reward
    FROM public.loyalty_rewards
    WHERE id = v_points_reward_id
      AND tenant_id = p_tenant_id
      AND store_id = p_store_id
      AND active = true
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'loyalty_reward_unavailable' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('pts_wallet:' || p_tenant_id::text || ':' || p_store_id::text || ':' || v_customer_id::text)
    );

    v_available_pts := 0;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id
        AND store_id = p_store_id
        AND customer_id = v_customer_id
        AND type = 'earn'
        AND remaining_points > 0
        AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      v_available_pts := v_available_pts + v_pts_row.remaining_points;
    END LOOP;

    IF v_available_pts < GREATEST(v_reward.points_cost, COALESCE(v_pts_settings.min_points_to_redeem, 0)) THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    v_points_redeemed := v_reward.points_cost;
    v_discount := LEAST(v_subtotal, v_reward.discount_cents);
    v_promo_snapshot := jsonb_build_object(
      'type', 'points_reward',
      'rewardId', v_reward.id,
      'rewardName', v_reward.name,
      'pointsCost', v_reward.points_cost,
      'discountCents', v_discount
    );
  END IF;

  v_total := GREATEST(0, v_subtotal + v_delivery_fee - v_discount);
  IF p_payload->>'paymentMethod' = 'cash' AND p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL AND (p_payload->>'changeForCents')::integer < v_total THEN
    RAISE EXCEPTION 'invalid_change_amount' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
  VALUES (p_tenant_id, p_store_id, 1)
  ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = public.store_order_counters.next_number + 1
  RETURNING next_number INTO v_number;

  INSERT INTO public.orders (
    tenant_id, store_id, customer_id, consumer_account_id, order_number, idempotency_key, request_hash,
    fulfillment_type, delivery_zone_id, delivery_zone_name, delivery_area_id, delivery_quote_id, delivery_coverage_snapshot,
    delivery_address, customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
    coupon_id, coupon_code, cashback_redeemed_cents, points_reward_id, points_redeemed, promotion_snapshot,
    payment_method, change_for_cents, notes
  ) VALUES (
    p_tenant_id, p_store_id, v_customer_id, v_consumer_account_id, v_number, p_idempotency_key, p_request_hash,
    p_payload->>'fulfillmentType', v_zone_id, v_zone_name, v_area_id, v_quote_id, v_coverage_snapshot,
    CASE WHEN p_payload->>'fulfillmentType' = 'delivery' THEN p_payload->'deliveryAddress' ELSE NULL END,
    p_payload->>'customerName', v_phone_digits, v_subtotal, v_delivery_fee, v_discount, v_total,
    v_coupon_id, v_coupon_code, v_cashback_redeem, v_points_reward_id, v_points_redeemed, v_promo_snapshot,
    p_payload->>'paymentMethod',
    CASE WHEN p_payload ? 'changeForCents' AND p_payload->>'changeForCents' IS NOT NULL THEN (p_payload->>'changeForCents')::integer END,
    NULLIF(p_payload->>'notes', '')
  ) RETURNING id INTO v_order_id;

  IF v_coupon_id IS NOT NULL THEN
    INSERT INTO public.coupon_redemptions (
      tenant_id, store_id, coupon_id, order_id, customer_id, customer_phone_hash, discount_cents, status
    ) VALUES (
      p_tenant_id, p_store_id, v_coupon_id, v_order_id, v_customer_id, v_phone_hash, v_discount, 'applied'
    );
  END IF;

  IF v_cashback_redeem > 0 THEN
    v_to_consume := v_cashback_redeem;
    FOR v_cb_row IN
      SELECT id, remaining_cents
      FROM public.cashback_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_cents > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_cb_row.remaining_cents, v_to_consume);
      UPDATE public.cashback_transactions SET remaining_cents = remaining_cents - v_take WHERE id = v_cb_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_cashback_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.cashback_transactions (
      tenant_id, store_id, customer_id, order_id, type, amount_cents, remaining_cents,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, 'redeem', v_cashback_redeem, 0,
      'redeem_cb:' || v_order_id::text, 'Resgate no pedido #' || v_number, NULL
    );
  END IF;

  IF v_points_redeemed > 0 THEN
    v_to_consume := v_points_redeemed;
    FOR v_pts_row IN
      SELECT id, remaining_points
      FROM public.loyalty_points_transactions
      WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND customer_id = v_customer_id
        AND type = 'earn' AND remaining_points > 0 AND (expires_at IS NULL OR expires_at > pg_catalog.clock_timestamp())
      ORDER BY expires_at ASC NULLS LAST, created_at ASC, id ASC
      FOR UPDATE
    LOOP
      EXIT WHEN v_to_consume <= 0;
      v_take := LEAST(v_pts_row.remaining_points, v_to_consume);
      UPDATE public.loyalty_points_transactions SET remaining_points = remaining_points - v_take WHERE id = v_pts_row.id;
      v_to_consume := v_to_consume - v_take;
    END LOOP;

    IF v_to_consume <> 0 THEN
      RAISE EXCEPTION 'insufficient_points_balance' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.loyalty_points_transactions (
      tenant_id, store_id, customer_id, order_id, reward_id, type, points, remaining_points,
      idempotency_key, description, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_customer_id, v_order_id, v_points_reward_id, 'redeem', v_points_redeemed, 0,
      'redeem_pts:' || v_order_id::text, 'Resgate de recompensa no pedido #' || v_number, NULL
    );
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO public.order_items (tenant_id, order_id, product_id, product_name, variant_id, variant_name, quantity, unit_price_cents, extras_cents, total_cents,
      item_kind, combo_version, composition_snapshot, composition_hash, checkout_line_index)
    VALUES (
      p_tenant_id, v_order_id, (v_item->>'productId')::uuid, v_item->>'productName',
      (v_item->>'variantId')::uuid, v_item->>'variantName', (v_item->>'quantity')::integer,
      (v_item->>'unitPriceCents')::integer, (v_item->>'extrasCents')::integer, (v_item->>'totalCents')::integer,
      COALESCE(v_item->>'itemKind', 'simple'), (v_item->>'comboVersion')::integer, v_item->'composition', v_item->>'compositionHash', v_checkout_line_index
    ) RETURNING id INTO v_item_id;
    v_checkout_line_index := v_checkout_line_index + 1;

    FOR v_modifier IN SELECT value FROM jsonb_array_elements(COALESCE(v_item->'modifiers', '[]'::jsonb)) LOOP
      INSERT INTO public.order_item_modifiers (tenant_id, order_item_id, group_id, group_name, option_id, option_name, quantity, unit_price_cents, total_cents)
      VALUES (
        p_tenant_id, v_item_id, (v_modifier->>'groupId')::uuid, v_modifier->>'groupName',
        (v_modifier->>'optionId')::uuid, v_modifier->>'optionName', (v_modifier->>'quantity')::integer,
        (v_modifier->>'unitPriceCents')::integer, (v_modifier->>'totalCents')::integer
      );
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'id', v_order_id,
    'publicToken', (SELECT public_token FROM public.orders WHERE id = v_order_id),
    'orderNumber', v_number,
    'subtotalCents', v_subtotal,
    'discountCents', v_discount,
    'totalCents', v_total,
    'deliveryFeeCents', v_delivery_fee,
    'couponCode', v_coupon_code,
    'cashbackRedeemedCents', v_cashback_redeem,
    'pointsRedeemed', v_points_redeemed,
    'operationalStatus', 'pending',
    'paymentStatus', 'pending',
    'replayed', false
  );
END;
$$;
REVOKE ALL ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_public_order(uuid, uuid, uuid, text, jsonb) TO service_role;

-- ============================================================================
-- 9. Estoque: consumo de componentes e complementos de combos (sem duplicar no produto pai)
--    Reversão (reverse_order_inventory_consumption) já consome exclusivamente snapshot_json.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.apply_order_inventory_consumption(
  p_tenant_id uuid,
  p_store_id uuid,
  p_order_id uuid,
  p_actor_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_block_on_insufficient boolean := false;
  v_row record;
  v_bal public.inventory_store_balances%ROWTYPE;
  v_new_qty bigint;
  v_unit_factor bigint;
  v_item_cost_cents bigint;
  v_total_cost_cents bigint := 0;
  v_snapshot jsonb := '[]'::jsonb;
  v_has_items boolean := false;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('inv_order:' || p_order_id::text, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.order_inventory_consumptions
    WHERE order_id = p_order_id
  ) THEN
    RETURN;
  END IF;

  SELECT COALESCE(sos.inventory_block_on_insufficient, false)
  INTO v_block_on_insufficient
  FROM public.store_order_settings sos
  WHERE sos.tenant_id = p_tenant_id
    AND sos.store_id = p_store_id;

  v_block_on_insufficient := COALESCE(v_block_on_insufficient, false);

  FOR v_row IN
    WITH required AS (
      -- Itens simples: variantes
      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'variant'
       AND r.variant_id = oi.variant_id
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oi.item_kind = 'simple'
        AND oi.variant_id IS NOT NULL
      GROUP BY ri.ingredient_id

      UNION ALL

      -- Itens simples: complementos
      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * COALESCE(oim.quantity, 1)::bigint * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      JOIN public.order_item_modifiers oim
        ON oim.order_item_id = oi.id
       AND oim.tenant_id = p_tenant_id
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'modifier_option'
       AND r.modifier_option_id = oim.option_id
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oi.item_kind = 'simple'
        AND oim.option_id IS NOT NULL
      GROUP BY ri.ingredient_id

      UNION ALL

      -- Combos: variantes dos componentes reais (nunca consome receita do produto pai do combo)
      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'variant'
       AND public.mvp17_is_uuid(comp.value->>'variantId')
       AND r.variant_id = (comp.value->>'variantId')::uuid
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oi.item_kind = 'combo'
      GROUP BY ri.ingredient_id

      UNION ALL

      -- Combos: complementos dos componentes reais
      SELECT
        ri.ingredient_id,
        SUM(oi.quantity::bigint * COALESCE((mod.value->>'quantity')::bigint, 1) * ri.quantity_milli)::bigint AS req_qty_milli
      FROM public.order_items oi
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(oi.composition_snapshot->'components', '[]'::jsonb)) AS comp
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(comp.value->'modifiers', '[]'::jsonb)) AS mod
      JOIN public.inventory_recipes r
        ON r.tenant_id = p_tenant_id
       AND r.target_type = 'modifier_option'
       AND public.mvp17_is_uuid(mod.value->>'optionId')
       AND r.modifier_option_id = (mod.value->>'optionId')::uuid
      JOIN public.inventory_recipe_items ri
        ON ri.recipe_id = r.id
      WHERE oi.order_id = p_order_id
        AND oi.tenant_id = p_tenant_id
        AND oi.item_kind = 'combo'
      GROUP BY ri.ingredient_id
    )
    SELECT
      req.ingredient_id,
      SUM(req.req_qty_milli)::bigint AS total_qty_milli,
      ing.name AS ingredient_name,
      ing.unit AS ingredient_unit,
      ing.unit_cost_cents
    FROM required req
    JOIN public.inventory_ingredients ing
      ON ing.id = req.ingredient_id
     AND ing.tenant_id = p_tenant_id
    GROUP BY req.ingredient_id, ing.name, ing.unit, ing.unit_cost_cents
    HAVING SUM(req.req_qty_milli) > 0
    ORDER BY req.ingredient_id
  LOOP
    v_has_items := true;

    INSERT INTO public.inventory_store_balances (
      tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli
    ) VALUES (
      p_tenant_id, p_store_id, v_row.ingredient_id, 0, 0
    )
    ON CONFLICT (store_id, ingredient_id) DO NOTHING;

    SELECT * INTO v_bal
    FROM public.inventory_store_balances
    WHERE store_id = p_store_id
      AND ingredient_id = v_row.ingredient_id
    FOR UPDATE;

    IF v_block_on_insufficient AND v_bal.current_qty_milli < v_row.total_qty_milli THEN
      RAISE EXCEPTION 'insufficient_inventory:%', v_row.ingredient_name USING ERRCODE = 'P0001';
    END IF;

    v_new_qty := v_bal.current_qty_milli - v_row.total_qty_milli;
    v_unit_factor := public.inventory_unit_factor_milli(v_row.ingredient_unit);
    v_item_cost_cents := ROUND((v_row.total_qty_milli::numeric * v_row.unit_cost_cents::numeric) / v_unit_factor::numeric)::bigint;
    v_total_cost_cents := v_total_cost_cents + v_item_cost_cents;

    UPDATE public.inventory_store_balances
    SET current_qty_milli = v_new_qty, updated_at = now()
    WHERE id = v_bal.id;

    INSERT INTO public.inventory_movements (
      tenant_id, store_id, ingredient_id, movement_type,
      qty_delta_milli, balance_after_milli, unit_cost_cents, total_cost_cents,
      reason, order_id, actor_user_id
    ) VALUES (
      p_tenant_id, p_store_id, v_row.ingredient_id, 'order_consumption',
      -v_row.total_qty_milli, v_new_qty, v_row.unit_cost_cents, v_item_cost_cents,
      'Baixa automática por confirmação do pedido', p_order_id, p_actor_id
    );

    v_snapshot := v_snapshot || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'ingredientId', v_row.ingredient_id,
        'ingredientName', v_row.ingredient_name,
        'unit', v_row.ingredient_unit,
        'quantityMilli', v_row.total_qty_milli,
        'unitCostCents', v_row.unit_cost_cents,
        'totalCostCents', v_item_cost_cents
      )
    );
  END LOOP;

  IF v_has_items THEN
    INSERT INTO public.order_inventory_consumptions (
      tenant_id, store_id, order_id, status, consumed_at, snapshot_json, total_cost_cents
    ) VALUES (
      p_tenant_id, p_store_id, p_order_id, 'consumed', now(), v_snapshot, v_total_cost_cents
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_order_inventory_consumption(uuid, uuid, uuid, uuid) TO service_role;


-- ============================================================================
-- 10. Conversão: regras de upsell/cross-sell, telemetria, atribuição e visão geral (Fase 4)
-- ============================================================================
CREATE TABLE public.conversion_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 140),
  description text CHECK (description IS NULL OR length(description) <= 500),
  kind text NOT NULL CHECK (kind IN ('upsell', 'cross_sell')),
  placement text NOT NULL CHECK (placement IN ('product_detail', 'post_add', 'cart')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived')),
  priority integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 10000),
  trigger_product_id uuid,
  trigger_variant_id uuid,
  trigger_category_id uuid,
  trigger_cart_product_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  trigger_min_cart_cents integer CHECK (trigger_min_cart_cents IS NULL OR (trigger_min_cart_cents >= 0 AND trigger_min_cart_cents <= 100000000)),
  trigger_max_cart_cents integer CHECK (trigger_max_cart_cents IS NULL OR (trigger_max_cart_cents >= 0 AND trigger_max_cart_cents <= 100000000)),
  target_product_id uuid NOT NULL,
  target_variant_id uuid,
  action_mode text NOT NULL DEFAULT 'add' CHECK (action_mode IN ('add', 'replace')),
  preserve_modifiers boolean NOT NULL DEFAULT true,
  headline text CHECK (headline IS NULL OR length(trim(headline)) <= 120),
  valid_from timestamptz,
  valid_until timestamptz,
  days_of_week smallint[],
  time_start time,
  time_end time,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, trigger_product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, trigger_product_id, trigger_variant_id) REFERENCES public.catalog_variants(tenant_id, product_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, trigger_category_id) REFERENCES public.catalog_categories(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, target_product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, target_product_id, target_variant_id) REFERENCES public.catalog_variants(tenant_id, product_id, id) ON DELETE RESTRICT,
  CHECK (trigger_variant_id IS NULL OR trigger_product_id IS NOT NULL),
  CHECK (trigger_max_cart_cents IS NULL OR trigger_min_cart_cents IS NULL OR trigger_max_cart_cents >= trigger_min_cart_cents),
  CHECK (kind = 'upsell' OR action_mode = 'add'),
  CHECK (action_mode <> 'replace' OR trigger_product_id IS DISTINCT FROM target_product_id OR trigger_variant_id IS DISTINCT FROM target_variant_id),
  CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from),
  CHECK (days_of_week IS NULL OR (cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[1,2,3,4,5,6,7]::smallint[])),
  CHECK ((time_start IS NULL) = (time_end IS NULL)),
  CHECK (time_start IS NULL OR time_start <> time_end)
);
CREATE INDEX conversion_rules_lookup_idx ON public.conversion_rules (tenant_id, status, placement, priority ASC, id ASC);
CREATE TRIGGER conversion_rules_updated BEFORE UPDATE ON public.conversion_rules
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE public.conversion_rule_stores (
  tenant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  store_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, rule_id, store_id),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES public.conversion_rules(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX conversion_rule_stores_store_idx ON public.conversion_rule_stores (tenant_id, store_id, rule_id);

CREATE TABLE public.conversion_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  session_hash text NOT NULL CHECK (session_hash ~ '^[a-f0-9]{16,64}$'),
  attribution_token text CHECK (attribution_token IS NULL OR attribution_token ~ '^[a-f0-9]{16,64}$'),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 8 AND 160),
  event_type text NOT NULL CHECK (event_type IN (
    'session_start', 'showcase_view', 'product_view',
    'recommendation_impression', 'recommendation_click', 'recommendation_config_start', 'recommendation_accept',
    'cart_add', 'cart_remove', 'checkout_start', 'order_confirmed'
  )),
  placement text CHECK (placement IS NULL OR placement IN ('menu', 'showcase', 'product_detail', 'post_add', 'cart', 'checkout')),
  source_kind text CHECK (source_kind IS NULL OR source_kind IN ('manual_rule', 'co_purchase', 'showcase', 'direct')),
  rule_id uuid,
  showcase_id uuid,
  product_id uuid,
  variant_id uuid,
  item_kind text CHECK (item_kind IS NULL OR item_kind IN ('simple', 'combo')),
  order_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES public.conversion_rules(tenant_id, id) ON DELETE SET NULL (rule_id),
  FOREIGN KEY (tenant_id, showcase_id) REFERENCES public.catalog_showcases(tenant_id, id) ON DELETE SET NULL (showcase_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE SET NULL (product_id),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE SET NULL (order_id)
);
CREATE UNIQUE INDEX conversion_events_dedupe_uidx ON public.conversion_events (tenant_id, store_id, session_hash, event_key);
CREATE INDEX conversion_events_store_time_idx ON public.conversion_events (tenant_id, store_id, occurred_at DESC);
CREATE INDEX conversion_events_token_idx ON public.conversion_events (tenant_id, store_id, attribution_token, occurred_at DESC)
  WHERE attribution_token IS NOT NULL;
CREATE INDEX conversion_events_rule_idx ON public.conversion_events (tenant_id, store_id, rule_id, event_type, occurred_at DESC)
  WHERE rule_id IS NOT NULL;

CREATE TABLE public.conversion_order_attributions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  session_hash text CHECK (session_hash IS NULL OR session_hash ~ '^[a-f0-9]{16,64}$'),
  attribution_token text NOT NULL CHECK (attribution_token ~ '^[a-f0-9]{16,64}$'),
  accept_event_id uuid NOT NULL REFERENCES public.conversion_events(id) ON DELETE RESTRICT,
  source_kind text NOT NULL CHECK (source_kind IN ('manual_rule', 'co_purchase')),
  rule_id uuid,
  placement text NOT NULL CHECK (placement IN ('product_detail', 'post_add', 'cart')),
  product_id uuid NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN ('simple', 'combo')),
  gross_item_cents integer NOT NULL CHECK (gross_item_cents >= 0),
  attributed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_item_id),
  UNIQUE (accept_event_id),
  FOREIGN KEY (tenant_id, store_id, order_id) REFERENCES public.orders(tenant_id, store_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES public.order_items(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, rule_id) REFERENCES public.conversion_rules(tenant_id, id) ON DELETE SET NULL (rule_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX conversion_order_attributions_store_idx ON public.conversion_order_attributions (tenant_id, store_id, attributed_at DESC);
CREATE INDEX conversion_order_attributions_rule_idx ON public.conversion_order_attributions (tenant_id, store_id, rule_id)
  WHERE rule_id IS NOT NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'conversion_rules', 'conversion_rule_stores', 'conversion_events', 'conversion_order_attributions'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.save_conversion_rule(
  p_tenant_id uuid, p_rule_id uuid, p_expected_revision integer, p_actor_id uuid, p_fields jsonb, p_store_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row public.conversion_rules%ROWTYPE;
  v_id uuid := p_rule_id;
  v_kind text := p_fields->>'kind';
  v_placement text := p_fields->>'placement';
  v_action_mode text := COALESCE(p_fields->>'actionMode', 'add');
  v_trig_prod uuid := (p_fields->>'triggerProductId')::uuid;
  v_trig_var uuid := (p_fields->>'triggerVariantId')::uuid;
  v_trig_cat uuid := (p_fields->>'triggerCategoryId')::uuid;
  v_targ_prod uuid := (p_fields->>'targetProductId')::uuid;
  v_targ_var uuid := (p_fields->>'targetVariantId')::uuid;
  v_cart_prods uuid[] := '{}'::uuid[];
  v_days smallint[];
  v_sched jsonb := COALESCE(p_fields->'schedule', '{}'::jsonb);
  v_sid uuid;
  v_pid uuid;
BEGIN
  IF v_kind = 'cross_sell' AND v_action_mode <> 'add' THEN
    RAISE EXCEPTION 'rule_invalid_action_mode' USING ERRCODE = 'P0001';
  END IF;
  IF v_action_mode = 'replace'
     AND v_trig_prod IS NOT NULL
     AND v_trig_prod = v_targ_prod
     AND COALESCE(v_trig_var::text, '') = COALESCE(v_targ_var::text, '') THEN
    RAISE EXCEPTION 'rule_self_replace' USING ERRCODE = 'P0001';
  END IF;
  IF v_trig_var IS NOT NULL AND v_trig_prod IS NULL THEN
    RAISE EXCEPTION 'rule_invalid_trigger' USING ERRCODE = 'P0001';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = v_targ_prod AND p.status <> 'archived') THEN
    RAISE EXCEPTION 'rule_invalid_target' USING ERRCODE = 'P0001';
  END IF;
  IF v_targ_var IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.catalog_variants v WHERE v.tenant_id = p_tenant_id AND v.product_id = v_targ_prod AND v.id = v_targ_var
  ) THEN
    RAISE EXCEPTION 'rule_invalid_target' USING ERRCODE = 'P0001';
  END IF;
  IF v_trig_prod IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = v_trig_prod) THEN
    RAISE EXCEPTION 'rule_invalid_trigger' USING ERRCODE = 'P0001';
  END IF;
  IF v_trig_var IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.catalog_variants v WHERE v.tenant_id = p_tenant_id AND v.product_id = v_trig_prod AND v.id = v_trig_var
  ) THEN
    RAISE EXCEPTION 'rule_invalid_trigger' USING ERRCODE = 'P0001';
  END IF;
  IF v_trig_cat IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.catalog_categories c WHERE c.tenant_id = p_tenant_id AND c.id = v_trig_cat) THEN
    RAISE EXCEPTION 'rule_invalid_trigger' USING ERRCODE = 'P0001';
  END IF;

  IF pg_catalog.jsonb_typeof(p_fields->'triggerCartProductIds') = 'array' THEN
    SELECT COALESCE(pg_catalog.array_agg(DISTINCT x::uuid), '{}'::uuid[]) INTO v_cart_prods
    FROM pg_catalog.jsonb_array_elements_text(p_fields->'triggerCartProductIds') x;
    FOREACH v_pid IN ARRAY v_cart_prods LOOP
      IF NOT EXISTS (SELECT 1 FROM public.catalog_products p WHERE p.tenant_id = p_tenant_id AND p.id = v_pid) THEN
        RAISE EXCEPTION 'rule_invalid_trigger' USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END IF;

  IF pg_catalog.jsonb_typeof(v_sched->'daysOfWeek') = 'array' THEN
    SELECT pg_catalog.array_agg(DISTINCT x::smallint ORDER BY x::smallint) INTO v_days
    FROM pg_catalog.jsonb_array_elements_text(v_sched->'daysOfWeek') x;
  END IF;

  IF p_store_ids IS NOT NULL THEN
    FOREACH v_sid IN ARRAY p_store_ids LOOP
      IF NOT EXISTS (SELECT 1 FROM public.stores s WHERE s.tenant_id = p_tenant_id AND s.id = v_sid) THEN
        RAISE EXCEPTION 'rule_invalid_store' USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END IF;

  IF v_id IS NULL THEN
    INSERT INTO public.conversion_rules (
      tenant_id, name, description, kind, placement, priority,
      trigger_product_id, trigger_variant_id, trigger_category_id, trigger_cart_product_ids,
      trigger_min_cart_cents, trigger_max_cart_cents,
      target_product_id, target_variant_id, action_mode, preserve_modifiers, headline,
      valid_from, valid_until, days_of_week, time_start, time_end, created_by, updated_by
    ) VALUES (
      p_tenant_id, p_fields->>'name', p_fields->>'description', v_kind, v_placement,
      COALESCE((p_fields->>'priority')::integer, 100),
      v_trig_prod, v_trig_var, v_trig_cat, v_cart_prods,
      (p_fields->>'triggerMinCartCents')::integer, (p_fields->>'triggerMaxCartCents')::integer,
      v_targ_prod, v_targ_var, v_action_mode, COALESCE((p_fields->>'preserveModifiers')::boolean, true),
      NULLIF(pg_catalog.btrim(COALESCE(p_fields->>'headline', '')), ''),
      (v_sched->>'validFrom')::timestamptz, (v_sched->>'validUntil')::timestamptz,
      v_days, (v_sched->>'timeStart')::time, (v_sched->>'timeEnd')::time, p_actor_id, p_actor_id
    ) RETURNING id INTO v_id;

    FOREACH v_sid IN ARRAY COALESCE(p_store_ids, '{}'::uuid[]) LOOP
      INSERT INTO public.conversion_rule_stores (tenant_id, rule_id, store_id)
      VALUES (p_tenant_id, v_id, v_sid) ON CONFLICT DO NOTHING;
    END LOOP;
  ELSE
    SELECT * INTO v_row FROM public.conversion_rules WHERE tenant_id = p_tenant_id AND id = v_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'rule_not_found' USING ERRCODE = 'P0001'; END IF;
    IF v_row.status = 'archived' THEN RAISE EXCEPTION 'rule_archived' USING ERRCODE = 'P0001'; END IF;
    IF p_expected_revision IS NULL OR v_row.revision <> p_expected_revision THEN
      RAISE EXCEPTION 'rule_revision_conflict' USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.conversion_rules SET
      name = p_fields->>'name',
      description = p_fields->>'description',
      kind = v_kind,
      placement = v_placement,
      priority = COALESCE((p_fields->>'priority')::integer, 100),
      trigger_product_id = v_trig_prod,
      trigger_variant_id = v_trig_var,
      trigger_category_id = v_trig_cat,
      trigger_cart_product_ids = v_cart_prods,
      trigger_min_cart_cents = (p_fields->>'triggerMinCartCents')::integer,
      trigger_max_cart_cents = (p_fields->>'triggerMaxCartCents')::integer,
      target_product_id = v_targ_prod,
      target_variant_id = v_targ_var,
      action_mode = v_action_mode,
      preserve_modifiers = COALESCE((p_fields->>'preserveModifiers')::boolean, true),
      headline = NULLIF(pg_catalog.btrim(COALESCE(p_fields->>'headline', '')), ''),
      valid_from = (v_sched->>'validFrom')::timestamptz,
      valid_until = (v_sched->>'validUntil')::timestamptz,
      days_of_week = v_days,
      time_start = (v_sched->>'timeStart')::time,
      time_end = (v_sched->>'timeEnd')::time,
      revision = revision + 1,
      updated_by = p_actor_id
    WHERE tenant_id = p_tenant_id AND id = v_id;

    IF p_store_ids IS NOT NULL THEN
      DELETE FROM public.conversion_rule_stores WHERE tenant_id = p_tenant_id AND rule_id = v_id;
      FOREACH v_sid IN ARRAY p_store_ids LOOP
        INSERT INTO public.conversion_rule_stores (tenant_id, rule_id, store_id)
        VALUES (p_tenant_id, v_id, v_sid) ON CONFLICT DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  SELECT * INTO v_row FROM public.conversion_rules WHERE tenant_id = p_tenant_id AND id = v_id;
  RETURN pg_catalog.jsonb_build_object('id', v_id, 'revision', v_row.revision, 'status', v_row.status);
END;
$$;

CREATE OR REPLACE FUNCTION public.conversion_rules_for_store(
  p_tenant_id uuid, p_store_id uuid, p_placement text, p_at timestamptz DEFAULT pg_catalog.clock_timestamp()
) RETURNS SETOF public.conversion_rules
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.*
  FROM public.conversion_rules r
  JOIN public.conversion_rule_stores rs ON rs.tenant_id = r.tenant_id AND rs.rule_id = r.id AND rs.store_id = p_store_id
  WHERE r.tenant_id = p_tenant_id
    AND r.status = 'active'
    AND r.placement = p_placement
    AND public.mvp17_schedule_ok(
      r.valid_from, r.valid_until, r.days_of_week, r.time_start, r.time_end,
      public.mvp17_store_timezone(p_tenant_id, p_store_id), p_at
    )
  ORDER BY r.priority ASC, r.id ASC;
$$;

-- Co-compra real baseada no histórico recente da própria unidade (exige co-ocorrência em >= 2 pedidos válidos).
CREATE OR REPLACE FUNCTION public.conversion_co_purchase_candidates(
  p_tenant_id uuid, p_store_id uuid, p_seed_product_ids uuid[], p_exclude_product_ids uuid[], p_limit integer DEFAULT 6
) RETURNS TABLE (product_id uuid, co_orders bigint, total_qty bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH sellable_combos AS (
    SELECT (el->>'productId')::uuid AS combo_product_id
    FROM pg_catalog.jsonb_array_elements(public.combo_storefront_summary(p_tenant_id, p_store_id)) el
  ),
  seed_orders AS (
    SELECT DISTINCT o.id AS order_id
    FROM public.orders o
    JOIN public.order_items oi ON oi.tenant_id = o.tenant_id AND oi.order_id = o.id
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.created_at >= pg_catalog.clock_timestamp() - interval '90 days'
      AND o.operational_status <> 'canceled'
      AND o.payment_status NOT IN ('canceled', 'refunded')
      AND oi.product_id = ANY(COALESCE(p_seed_product_ids, '{}'::uuid[]))
      AND NOT oi.is_unmapped
  )
  SELECT
    oi.product_id,
    pg_catalog.count(DISTINCT oi.order_id)::bigint AS co_orders,
    pg_catalog.sum(oi.quantity)::bigint AS total_qty
  FROM seed_orders so
  JOIN public.order_items oi ON oi.tenant_id = p_tenant_id AND oi.order_id = so.order_id
  JOIN public.catalog_products p ON p.tenant_id = p_tenant_id AND p.id = oi.product_id
  JOIN public.catalog_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
  WHERE oi.product_id IS NOT NULL
    AND NOT oi.is_unmapped
    AND NOT (oi.product_id = ANY(COALESCE(p_seed_product_ids, '{}'::uuid[])))
    AND NOT (oi.product_id = ANY(COALESCE(p_exclude_product_ids, '{}'::uuid[])))
    AND (
      (p.product_kind = 'simple' AND p.status = 'active' AND EXISTS (
        SELECT 1
        FROM public.catalog_store_variants sv
        JOIN public.catalog_variants v ON v.tenant_id = sv.tenant_id AND v.product_id = sv.product_id AND v.id = sv.variant_id
        WHERE sv.tenant_id = p_tenant_id AND sv.store_id = p_store_id AND sv.product_id = p.id AND sv.available AND v.active
      ))
      OR (p.product_kind = 'combo' AND EXISTS (SELECT 1 FROM sellable_combos sc WHERE sc.combo_product_id = p.id))
    )
  GROUP BY oi.product_id
  HAVING pg_catalog.count(DISTINCT oi.order_id) >= 2
  ORDER BY 2 DESC, 3 DESC, oi.product_id ASC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 6), 1), 12);
$$;

-- Atribuição last-touch por item derivada exclusivamente no backend sobre o pedido e itens gravados.
CREATE OR REPLACE FUNCTION public.record_order_conversion_attribution(
  p_tenant_id uuid, p_store_id uuid, p_order_id uuid, p_session_hash text, p_attribution_token text,
  p_accepted_items jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_order record;
  v_item record;
  v_accept record;
  v_session text := NULLIF(pg_catalog.btrim(COALESCE(p_session_hash, '')), '');
  v_token text := NULLIF(pg_catalog.btrim(COALESCE(p_attribution_token, '')), '');
  v_recorded_order boolean := false;
  v_attributed integer := 0;
  v_has_accepted_filter boolean := p_accepted_items IS NOT NULL AND pg_catalog.jsonb_typeof(p_accepted_items) = 'array';
  v_matched_accept jsonb;
BEGIN
  SELECT id, created_at, operational_status, payment_status INTO v_order
  FROM public.orders
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND id = p_order_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('recordedOrderEvent', false, 'attributedItems', 0);
  END IF;

  -- Proteção contra reatribuição de pedido já processado (ex.: replay com contexto alterado).
  IF EXISTS (
    SELECT 1 FROM public.conversion_order_attributions a
    WHERE a.tenant_id = p_tenant_id AND a.order_id = p_order_id
  ) OR EXISTS (
    SELECT 1 FROM public.conversion_events e
    WHERE e.tenant_id = p_tenant_id AND e.store_id = p_store_id AND e.order_id = p_order_id AND e.event_type = 'order_confirmed'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('recordedOrderEvent', false, 'attributedItems', 0);
  END IF;

  IF v_session IS NOT NULL AND v_session !~ '^[a-f0-9]{16,64}$' THEN
    v_session := NULL;
  END IF;
  IF v_token IS NOT NULL AND v_token !~ '^[a-f0-9]{16,64}$' THEN
    v_token := NULL;
  END IF;

  IF v_session IS NOT NULL THEN
    INSERT INTO public.conversion_events (
      tenant_id, store_id, session_hash, attribution_token, event_key,
      event_type, placement, source_kind, order_id, occurred_at
    ) VALUES (
      p_tenant_id, p_store_id, v_session, v_token, 'order_confirmed:' || p_order_id::text,
      'order_confirmed', 'checkout', 'direct', p_order_id, v_order.created_at
    ) ON CONFLICT (tenant_id, store_id, session_hash, event_key) DO NOTHING;
    v_recorded_order := true;
  END IF;

  IF v_token IS NOT NULL AND v_session IS NOT NULL AND v_has_accepted_filter THEN
    FOR v_item IN
      SELECT oi.id, oi.product_id, oi.variant_id, oi.item_kind, oi.total_cents, oi.checkout_line_index
      FROM public.order_items oi
      WHERE oi.tenant_id = p_tenant_id
        AND oi.order_id = p_order_id
        AND oi.product_id IS NOT NULL
        AND NOT oi.is_unmapped
      ORDER BY oi.id
    LOOP
      v_matched_accept := NULL;
      SELECT elem INTO v_matched_accept
        FROM pg_catalog.jsonb_array_elements(p_accepted_items) elem
        WHERE elem->>'lineIndex' = v_item.checkout_line_index::text
          AND elem->>'productId' = v_item.product_id::text
          AND elem->>'itemKind' = v_item.item_kind
          AND elem->>'variantId' = v_item.variant_id::text
          AND NULLIF(elem->>'acceptEventKey', '') IS NOT NULL
        LIMIT 1;

      IF v_matched_accept IS NULL THEN
        CONTINUE;
      END IF;
      -- Ambiguidade no contexto fornecido pelo cliente falha fechada para ambas as linhas.
      IF (SELECT count(*) FROM pg_catalog.jsonb_array_elements(p_accepted_items) elem
          WHERE elem->>'lineIndex' = v_matched_accept->>'lineIndex') <> 1
         OR (SELECT count(*) FROM pg_catalog.jsonb_array_elements(p_accepted_items) elem
             WHERE elem->>'acceptEventKey' = v_matched_accept->>'acceptEventKey') <> 1 THEN
        CONTINUE;
      END IF;

      SELECT ev.id, ev.session_hash, ev.source_kind, ev.rule_id, ev.placement
      INTO v_accept
      FROM public.conversion_events ev
      WHERE ev.tenant_id = p_tenant_id
        AND ev.store_id = p_store_id
        AND ev.attribution_token = v_token
        AND ev.session_hash = v_session
        AND ev.event_key = v_matched_accept->>'acceptEventKey'
        AND ev.item_kind = v_item.item_kind
        AND ev.event_type = 'recommendation_accept'
        AND ev.placement IN ('product_detail', 'post_add', 'cart')
        AND ev.source_kind IN ('manual_rule', 'co_purchase')
        AND ev.product_id = v_item.product_id
        AND ev.variant_id = v_item.variant_id
        AND ev.placement = v_matched_accept->>'placement'
        AND ev.source_kind = v_matched_accept->>'sourceKind'
        AND (
          ev.source_kind <> 'manual_rule'
          OR ev.rule_id::text = NULLIF(v_matched_accept->>'ruleId', '')
        )
        AND (
          ev.source_kind <> 'manual_rule'
          OR (
            ev.rule_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM public.conversion_rules r
              JOIN public.conversion_rule_stores rs ON rs.tenant_id = r.tenant_id AND rs.rule_id = r.id
              WHERE r.tenant_id = p_tenant_id
                AND r.id = ev.rule_id
                AND rs.store_id = p_store_id
                AND r.target_product_id = v_item.product_id
                AND (r.target_variant_id IS NULL OR v_item.item_kind = 'combo' OR r.target_variant_id = v_item.variant_id)
            )
          )
        )
        AND ev.occurred_at >= v_order.created_at - interval '24 hours'
        AND ev.occurred_at <= v_order.created_at + interval '10 seconds'
      ORDER BY ev.occurred_at DESC, ev.id DESC
      LIMIT 1;

      IF FOUND THEN
        INSERT INTO public.conversion_order_attributions (
          tenant_id, store_id, order_id, order_item_id, session_hash, attribution_token,
          accept_event_id, source_kind, rule_id, placement, product_id, item_kind,
          gross_item_cents, attributed_at
        ) VALUES (
          p_tenant_id, p_store_id, p_order_id, v_item.id, v_accept.session_hash, v_token,
          v_accept.id, v_accept.source_kind, v_accept.rule_id, v_accept.placement,
          v_item.product_id, v_item.item_kind, v_item.total_cents, v_order.created_at
        ) ON CONFLICT DO NOTHING;

        IF FOUND THEN
          v_attributed := v_attributed + 1;
        END IF;
      END IF;
    END LOOP;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'recordedOrderEvent', v_recorded_order,
    'attributedItems', v_attributed
  );
END;
$$;

-- Central de Conversão: métricas formais (P1 #5), janelas fechadas, descontos/estornos reais e zero causalidade fictícia.
CREATE OR REPLACE FUNCTION public.conversion_store_overview(
  p_tenant_id uuid, p_store_id uuid, p_from timestamptz, p_to timestamptz, p_inactivity_minutes integer DEFAULT 30
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_cutoff timestamptz := pg_catalog.clock_timestamp() - pg_catalog.make_interval(mins => GREATEST(COALESCE(p_inactivity_minutes, 30), 1));
  v_sess record;
  v_orders record;
  v_combos record;
  v_funnel record;
  v_attr record;
  v_rules jsonb;
BEGIN
  WITH period_sessions AS (
    SELECT DISTINCT e.session_hash
    FROM public.conversion_events e
    WHERE e.tenant_id = p_tenant_id
      AND e.store_id = p_store_id
      AND e.occurred_at >= p_from
      AND e.occurred_at <= p_to
  ),
  per_session AS (
    SELECT
      e.session_hash,
      pg_catalog.max(e.occurred_at) FILTER (WHERE e.occurred_at >= p_from AND e.occurred_at <= p_to) AS last_event_at,
      bool_or(e.event_type = 'cart_add' AND e.occurred_at >= p_from AND e.occurred_at <= p_to) AS had_cart,
      bool_or(e.event_type = 'checkout_start' AND e.occurred_at >= p_from AND e.occurred_at <= p_to) AS had_checkout,
      bool_or(
        e.event_type = 'order_confirmed'
        AND o.id IS NOT NULL
        AND o.operational_status <> 'canceled'
        AND o.payment_status NOT IN ('canceled', 'refunded')
      ) AS has_valid_order,
      pg_catalog.count(DISTINCT CASE
        WHEN e.event_type = 'order_confirmed'
             AND e.occurred_at >= p_from AND e.occurred_at <= p_to
             AND o.id IS NOT NULL
             AND o.operational_status <> 'canceled'
             AND o.payment_status NOT IN ('canceled', 'refunded')
        THEN e.order_id
      END) AS valid_orders_count
    FROM period_sessions ps
    JOIN public.conversion_events e ON e.tenant_id = p_tenant_id AND e.store_id = p_store_id AND e.session_hash = ps.session_hash
    LEFT JOIN public.orders o ON o.tenant_id = e.tenant_id AND o.store_id = e.store_id AND o.id = e.order_id
    WHERE e.occurred_at >= p_from
      AND e.occurred_at <= p_to + pg_catalog.make_interval(mins => GREATEST(COALESCE(p_inactivity_minutes, 30), 1))
    GROUP BY e.session_hash
  )
  SELECT
    pg_catalog.count(*)::integer AS eligible_sessions,
    pg_catalog.count(*) FILTER (WHERE has_valid_order)::integer AS sessions_with_confirmed_order,
    COALESCE(pg_catalog.sum(valid_orders_count), 0)::integer AS session_confirmed_orders,
    pg_catalog.count(*) FILTER (WHERE had_cart AND last_event_at <= v_cutoff)::integer AS closed_cart_sessions,
    pg_catalog.count(*) FILTER (WHERE had_cart AND last_event_at <= v_cutoff AND NOT has_valid_order)::integer AS abandoned_cart_sessions,
    pg_catalog.count(*) FILTER (WHERE had_cart AND last_event_at > v_cutoff AND NOT has_valid_order)::integer AS open_cart_sessions,
    pg_catalog.count(*) FILTER (WHERE had_checkout AND last_event_at <= v_cutoff)::integer AS closed_checkout_sessions,
    pg_catalog.count(*) FILTER (WHERE had_checkout AND last_event_at <= v_cutoff AND NOT has_valid_order)::integer AS abandoned_checkout_sessions,
    pg_catalog.count(*) FILTER (WHERE had_checkout AND last_event_at > v_cutoff AND NOT has_valid_order)::integer AS open_checkout_sessions
  INTO v_sess
  FROM per_session;

  WITH valid_orders AS (
    SELECT
      o.id,
      o.total_cents,
      COALESCE((
        SELECT pg_catalog.sum(COALESCE(pc.refunded_cents, 0))
        FROM public.payment_charges pc
        WHERE pc.tenant_id = o.tenant_id AND pc.order_id = o.id
      ), 0) AS refunded_cents
    FROM public.orders o
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.source = 'storefront'
      AND o.created_at >= p_from
      AND o.created_at <= p_to
      AND o.operational_status <> 'canceled'
      AND o.payment_status NOT IN ('canceled', 'refunded')
  )
  SELECT
    pg_catalog.count(*)::integer AS order_count,
    COALESCE(pg_catalog.sum(GREATEST(0, total_cents - LEAST(refunded_cents, total_cents))), 0)::bigint AS net_total_cents
  INTO v_orders
  FROM valid_orders;

  WITH combo_lines AS (
    SELECT
      oi.quantity,
      oi.total_cents AS gross_cents,
      GREATEST(0::bigint, (
        oi.total_cents::bigint
        - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint)
      ) - (
        ((oi.total_cents::bigint - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint))
          * LEAST(COALESCE((
              SELECT pg_catalog.sum(COALESCE(pc.refunded_cents, 0))
              FROM public.payment_charges pc WHERE pc.tenant_id = o.tenant_id AND pc.order_id = o.id
            ), 0)::bigint, o.total_cents::bigint))
        / GREATEST(o.total_cents, 1)::bigint
      )) AS net_cents
    FROM public.order_items oi
    JOIN public.orders o ON o.tenant_id = oi.tenant_id AND o.id = oi.order_id
    WHERE o.tenant_id = p_tenant_id
      AND o.store_id = p_store_id
      AND o.source = 'storefront'
      AND o.created_at >= p_from
      AND o.created_at <= p_to
      AND o.operational_status <> 'canceled'
      AND o.payment_status NOT IN ('canceled', 'refunded')
      AND oi.item_kind = 'combo'
  )
  SELECT
    COALESCE(pg_catalog.sum(quantity), 0)::integer AS units,
    COALESCE(pg_catalog.sum(gross_cents), 0)::bigint AS gross_cents,
    COALESCE(pg_catalog.sum(net_cents), 0)::bigint AS net_cents
  INTO v_combos
  FROM combo_lines;

  SELECT
    pg_catalog.count(*) FILTER (WHERE event_type = 'showcase_view')::integer AS showcase_views,
    pg_catalog.count(*) FILTER (WHERE event_type = 'product_view')::integer AS product_views,
    pg_catalog.count(*) FILTER (WHERE event_type = 'recommendation_impression')::integer AS recommendation_impressions,
    pg_catalog.count(*) FILTER (WHERE event_type = 'recommendation_click')::integer AS recommendation_clicks,
    pg_catalog.count(*) FILTER (WHERE event_type = 'recommendation_accept')::integer AS recommendation_accepts,
    pg_catalog.count(*) FILTER (WHERE event_type = 'cart_add')::integer AS cart_adds,
    pg_catalog.count(*) FILTER (WHERE event_type = 'cart_remove')::integer AS cart_removes,
    pg_catalog.count(*) FILTER (WHERE event_type = 'checkout_start')::integer AS checkout_starts,
    pg_catalog.count(DISTINCT order_id) FILTER (
      WHERE event_type = 'order_confirmed'
        AND EXISTS (
          SELECT 1 FROM public.orders o
          WHERE o.tenant_id = p_tenant_id AND o.store_id = p_store_id AND o.id = order_id
            AND o.operational_status <> 'canceled' AND o.payment_status NOT IN ('canceled', 'refunded')
        )
    )::integer AS confirmed_orders
  INTO v_funnel
  FROM public.conversion_events
  WHERE tenant_id = p_tenant_id AND store_id = p_store_id
    AND occurred_at >= p_from AND occurred_at <= p_to;

  WITH attr_lines AS (
    SELECT
      a.id,
      a.order_id,
      a.source_kind,
      a.rule_id,
      a.gross_item_cents,
      (o.operational_status <> 'canceled' AND o.payment_status NOT IN ('canceled', 'refunded')) AS is_valid,
      CASE
        WHEN o.operational_status = 'canceled' OR o.payment_status IN ('canceled', 'refunded') THEN 0::bigint
        ELSE GREATEST(0::bigint, (
          oi.total_cents::bigint
          - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint)
        ) - (
          ((oi.total_cents::bigint - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint))
            * LEAST(COALESCE((
                SELECT pg_catalog.sum(COALESCE(pc.refunded_cents, 0))
                FROM public.payment_charges pc WHERE pc.tenant_id = o.tenant_id AND pc.order_id = o.id
              ), 0)::bigint, o.total_cents::bigint))
          / GREATEST(o.total_cents, 1)::bigint
        ))
      END AS net_cents
    FROM public.conversion_order_attributions a
    JOIN public.orders o ON o.tenant_id = a.tenant_id AND o.store_id = a.store_id AND o.id = a.order_id
    JOIN public.order_items oi ON oi.tenant_id = a.tenant_id AND oi.id = a.order_item_id
    WHERE a.tenant_id = p_tenant_id AND a.store_id = p_store_id
      AND o.created_at >= p_from AND o.created_at <= p_to
  )
  SELECT
    pg_catalog.count(DISTINCT CASE WHEN is_valid THEN order_id END)::integer AS attributed_orders,
    pg_catalog.count(*) FILTER (WHERE is_valid)::integer AS attributed_items,
    COALESCE(pg_catalog.sum(gross_item_cents) FILTER (WHERE is_valid), 0)::bigint AS attributed_gross_cents,
    COALESCE(pg_catalog.sum(net_cents) FILTER (WHERE is_valid), 0)::bigint AS attributed_net_cents,
    pg_catalog.count(*) FILTER (WHERE NOT is_valid)::integer AS canceled_or_refunded_items,
    COALESCE(pg_catalog.sum(net_cents) FILTER (WHERE is_valid AND source_kind = 'manual_rule'), 0)::bigint AS manual_rule_net_cents,
    COALESCE(pg_catalog.sum(net_cents) FILTER (WHERE is_valid AND source_kind = 'co_purchase'), 0)::bigint AS co_purchase_net_cents
  INTO v_attr
  FROM attr_lines;

  WITH store_rules AS (
    SELECT DISTINCT r.id, r.name, r.kind, r.placement, r.status
    FROM public.conversion_rules r
    LEFT JOIN public.conversion_rule_stores rs ON rs.tenant_id = r.tenant_id AND rs.rule_id = r.id AND rs.store_id = p_store_id
    WHERE r.tenant_id = p_tenant_id
      AND (
        (rs.store_id IS NOT NULL AND r.status <> 'archived')
        OR EXISTS (
          SELECT 1 FROM public.conversion_events ev
          WHERE ev.tenant_id = p_tenant_id AND ev.store_id = p_store_id AND ev.rule_id = r.id
            AND ev.occurred_at >= p_from AND ev.occurred_at <= p_to
        )
        OR EXISTS (
          SELECT 1 FROM public.conversion_order_attributions a
          JOIN public.orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
          WHERE a.tenant_id = p_tenant_id AND a.store_id = p_store_id AND a.rule_id = r.id
            AND o.created_at >= p_from AND o.created_at <= p_to
        )
      )
  ),
  ev_stats AS (
    SELECT
      ev.rule_id,
      pg_catalog.count(*) FILTER (WHERE ev.event_type = 'recommendation_impression')::integer AS impressions,
      pg_catalog.count(*) FILTER (WHERE ev.event_type = 'recommendation_click')::integer AS clicks,
      pg_catalog.count(*) FILTER (WHERE ev.event_type = 'recommendation_accept')::integer AS accepts
    FROM public.conversion_events ev
    WHERE ev.tenant_id = p_tenant_id AND ev.store_id = p_store_id AND ev.rule_id IS NOT NULL
      AND ev.occurred_at >= p_from AND ev.occurred_at <= p_to
    GROUP BY ev.rule_id
  ),
  attr_stats AS (
    SELECT
      a.rule_id,
      pg_catalog.count(*)::integer AS items,
      pg_catalog.count(DISTINCT a.order_id)::integer AS orders,
      COALESCE(pg_catalog.sum(oi.total_cents), 0)::bigint AS gross_cents,
      COALESCE(pg_catalog.sum(
        GREATEST(0::bigint, (
          oi.total_cents::bigint
          - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint)
        ) - (
          ((oi.total_cents::bigint - ((oi.total_cents::bigint * LEAST(o.discount_cents, o.subtotal_cents)::bigint) / GREATEST(o.subtotal_cents, 1)::bigint))
            * LEAST(COALESCE((
                SELECT pg_catalog.sum(COALESCE(pc.refunded_cents, 0))
                FROM public.payment_charges pc WHERE pc.tenant_id = o.tenant_id AND pc.order_id = o.id
              ), 0)::bigint, o.total_cents::bigint))
          / GREATEST(o.total_cents, 1)::bigint
        ))
      ), 0)::bigint AS net_cents
    FROM public.conversion_order_attributions a
    JOIN public.orders o ON o.tenant_id = a.tenant_id AND o.store_id = a.store_id AND o.id = a.order_id
    JOIN public.order_items oi ON oi.tenant_id = a.tenant_id AND oi.id = a.order_item_id
    WHERE a.tenant_id = p_tenant_id AND a.store_id = p_store_id AND a.rule_id IS NOT NULL
      AND o.created_at >= p_from AND o.created_at <= p_to
      AND o.operational_status <> 'canceled'
      AND o.payment_status NOT IN ('canceled', 'refunded')
    GROUP BY a.rule_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'ruleId', sr.id,
    'ruleName', sr.name,
    'kind', sr.kind,
    'placement', sr.placement,
    'status', sr.status,
    'impressions', COALESCE(es.impressions, 0),
    'clicks', COALESCE(es.clicks, 0),
    'accepts', COALESCE(es.accepts, 0),
    'clickThroughRatePct', COALESCE(ROUND((COALESCE(es.clicks, 0)::numeric / NULLIF(es.impressions, 0)) * 100, 2), 0)::double precision,
    'acceptRatePct', COALESCE(ROUND((COALESCE(es.accepts, 0)::numeric / NULLIF(es.impressions, 0)) * 100, 2), 0)::double precision,
    'attributedItems', COALESCE(ast.items, 0),
    'attributedOrders', COALESCE(ast.orders, 0),
    'attributedGrossCents', COALESCE(ast.gross_cents, 0),
    'attributedNetCents', COALESCE(ast.net_cents, 0)
  ) ORDER BY COALESCE(ast.net_cents, 0) DESC, COALESCE(es.accepts, 0) DESC, COALESCE(es.impressions, 0) DESC, sr.name ASC), '[]'::jsonb)
  INTO v_rules
  FROM store_rules sr
  LEFT JOIN ev_stats es ON es.rule_id = sr.id
  LEFT JOIN attr_stats ast ON ast.rule_id = sr.id;

  RETURN pg_catalog.jsonb_build_object(
    'sessions', pg_catalog.jsonb_build_object(
      'eligibleSessions', v_sess.eligible_sessions,
      'sessionsWithConfirmedOrder', v_sess.sessions_with_confirmed_order,
      'sessionConfirmedOrders', v_sess.session_confirmed_orders,
      'closedCartSessions', v_sess.closed_cart_sessions,
      'abandonedCartSessions', v_sess.abandoned_cart_sessions,
      'openCartSessions', v_sess.open_cart_sessions,
      'closedCheckoutSessions', v_sess.closed_checkout_sessions,
      'abandonedCheckoutSessions', v_sess.abandoned_checkout_sessions,
      'openCheckoutSessions', v_sess.open_checkout_sessions,
      'conversionRatePct', COALESCE(ROUND((v_sess.sessions_with_confirmed_order::numeric / NULLIF(v_sess.eligible_sessions, 0)) * 100, 2), 0)::double precision,
      'cartAbandonmentRatePct', COALESCE(ROUND((v_sess.abandoned_cart_sessions::numeric / NULLIF(v_sess.closed_cart_sessions, 0)) * 100, 2), 0)::double precision,
      'checkoutAbandonmentRatePct', COALESCE(ROUND((v_sess.abandoned_checkout_sessions::numeric / NULLIF(v_sess.closed_checkout_sessions, 0)) * 100, 2), 0)::double precision,
      'ordersPerSession', COALESCE(ROUND((v_sess.session_confirmed_orders::numeric / NULLIF(v_sess.eligible_sessions, 0)), 4), 0)::double precision
    ),
    'orders', pg_catalog.jsonb_build_object(
      'storefrontValidOrders', v_orders.order_count,
      'storefrontNetRevenueCents', v_orders.net_total_cents,
      'averageTicketCents', COALESCE(pg_catalog.floor(v_orders.net_total_cents::numeric / NULLIF(v_orders.order_count, 0))::bigint, 0)
    ),
    'combos', pg_catalog.jsonb_build_object(
      'unitsSold', v_combos.units,
      'grossRevenueCents', v_combos.gross_cents,
      'netRevenueCents', v_combos.net_cents
    ),
    'funnel', pg_catalog.jsonb_build_object(
      'showcaseViews', v_funnel.showcase_views,
      'productViews', v_funnel.product_views,
      'recommendationImpressions', v_funnel.recommendation_impressions,
      'recommendationClicks', v_funnel.recommendation_clicks,
      'recommendationAccepts', v_funnel.recommendation_accepts,
      'cartAdds', v_funnel.cart_adds,
      'cartRemoves', v_funnel.cart_removes,
      'checkoutStarts', v_funnel.checkout_starts,
      'confirmedOrders', v_funnel.confirmed_orders
    ),
    'attribution', pg_catalog.jsonb_build_object(
      'attributedOrders', v_attr.attributed_orders,
      'attributedItems', v_attr.attributed_items,
      'attributedGrossCents', v_attr.attributed_gross_cents,
      'attributedNetCents', v_attr.attributed_net_cents,
      'canceledOrRefundedItems', v_attr.canceled_or_refunded_items,
      'manualRuleNetCents', v_attr.manual_rule_net_cents,
      'coPurchaseNetCents', v_attr.co_purchase_net_cents
    ),
    'rulePerformance', v_rules
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_old_conversion_events(
  p_retention_days integer DEFAULT 90,
  p_attribution_retention_days integer DEFAULT 365
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_deleted integer := 0;
  v_days integer := GREATEST(COALESCE(p_retention_days, 90), 30);
  v_attr_days integer := GREATEST(COALESCE(p_attribution_retention_days, 365), v_days);
BEGIN
  DELETE FROM public.conversion_order_attributions a
  WHERE a.attributed_at < pg_catalog.clock_timestamp() - pg_catalog.make_interval(days => v_attr_days);

  DELETE FROM public.conversion_events e
  WHERE e.occurred_at < pg_catalog.clock_timestamp() - pg_catalog.make_interval(days => v_days)
    AND NOT EXISTS (
      SELECT 1 FROM public.conversion_order_attributions a WHERE a.accept_event_id = e.id
    );
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION
  public.save_conversion_rule(uuid, uuid, integer, uuid, jsonb, uuid[]),
  public.conversion_rules_for_store(uuid, uuid, text, timestamptz),
  public.conversion_co_purchase_candidates(uuid, uuid, uuid[], uuid[], integer),
  public.record_order_conversion_attribution(uuid, uuid, uuid, text, text, jsonb),
  public.conversion_store_overview(uuid, uuid, timestamptz, timestamptz, integer),
  public.cleanup_old_conversion_events(integer, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.save_conversion_rule(uuid, uuid, integer, uuid, jsonb, uuid[]),
  public.conversion_rules_for_store(uuid, uuid, text, timestamptz),
  public.conversion_co_purchase_candidates(uuid, uuid, uuid[], uuid[], integer),
  public.record_order_conversion_attribution(uuid, uuid, uuid, text, text, jsonb),
  public.conversion_store_overview(uuid, uuid, timestamptz, timestamptz, integer),
  public.cleanup_old_conversion_events(integer, integer)
TO service_role;
