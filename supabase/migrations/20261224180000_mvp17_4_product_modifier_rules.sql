-- =====================================================================================
-- MVP-17.4 — Complementos e Adicionais Reutilizáveis por Produto
-- Arquivo: supabase/migrations/20261224180000_mvp17_4_product_modifier_rules.sql
--
-- Separa a lista compartilhada de complementos (catalog_modifier_groups /
-- catalog_modifier_options) das regras específicas de uso em cada produto
-- (catalog_product_groups / catalog_product_group_options).
--
-- Retrocompatibilidade 100%: colunas NULL herdam automaticamente o padrão do grupo/opção.
-- =====================================================================================

-- 1. Regras opcionais por produto no vínculo catalog_product_groups
ALTER TABLE public.catalog_product_groups
  ADD COLUMN IF NOT EXISTS min_quantity integer CHECK (min_quantity IS NULL OR min_quantity >= 0),
  ADD COLUMN IF NOT EXISTS max_quantity integer CHECK (max_quantity IS NULL OR max_quantity > 0),
  ADD COLUMN IF NOT EXISTS free_quantity integer CHECK (free_quantity IS NULL OR free_quantity >= 0),
  ADD COLUMN IF NOT EXISTS max_per_option integer CHECK (max_per_option IS NULL OR max_per_option > 0),
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'catalog_product_groups_updated'
      AND tgrelid = 'public.catalog_product_groups'::regclass
  ) THEN
    CREATE TRIGGER catalog_product_groups_updated
      BEFORE UPDATE ON public.catalog_product_groups
      FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
  END IF;
END $$;

-- 2. Ajustes opcionais de opção por produto (preço, limite, pausa local e ordem)
CREATE TABLE IF NOT EXISTS public.catalog_product_group_options (
  tenant_id uuid NOT NULL,
  product_id uuid NOT NULL,
  group_id uuid NOT NULL,
  option_id uuid NOT NULL,
  price_cents integer CHECK (price_cents IS NULL OR (price_cents BETWEEN 0 AND 100000000)),
  max_quantity integer CHECK (max_quantity IS NULL OR max_quantity > 0),
  active boolean,
  position integer CHECK (position IS NULL OR position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, product_id, group_id, option_id),
  FOREIGN KEY (tenant_id, product_id, group_id)
    REFERENCES public.catalog_product_groups(tenant_id, product_id, group_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, group_id, option_id)
    REFERENCES public.catalog_modifier_options(tenant_id, group_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS catalog_product_group_options_product_idx
  ON public.catalog_product_group_options(tenant_id, product_id, group_id);

ALTER TABLE public.catalog_product_group_options ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_product_group_options FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.catalog_product_group_options TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'catalog_product_group_options_updated'
      AND tgrelid = 'public.catalog_product_group_options'::regclass
  ) THEN
    CREATE TRIGGER catalog_product_group_options_updated
      BEFORE UPDATE ON public.catalog_product_group_options
      FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
  END IF;
END $$;

-- 3. Atualiza publish_catalog_product para validar regras efetivas por produto
CREATE OR REPLACE FUNCTION public.publish_catalog_product(
  p_tenant_id uuid,
  p_store_id uuid,
  p_product_id uuid,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_store public.stores%ROWTYPE;
  v_product public.catalog_products%ROWTYPE;
  v_category public.catalog_categories%ROWTYPE;
  v_active_variants_count integer;
  v_invalid_group_name text;
  v_updated_product public.catalog_products%ROWTYPE;
BEGIN
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant inexistente ou inativo' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id AND tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loja informada não pertence ao tenant autenticado' USING ERRCODE = '42501';
  END IF;

  IF v_store.status != 'active' THEN
    RAISE EXCEPTION 'A loja informada não está ativa para publicação de produtos' USING ERRCODE = '22000';
  END IF;

  SELECT * INTO v_product
  FROM public.catalog_products
  WHERE id = p_product_id AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produto não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_product.status = 'archived' THEN
    RAISE EXCEPTION 'Produtos arquivados não podem ser publicados' USING ERRCODE = '22000';
  END IF;

  IF p_expected_updated_at IS NOT NULL AND v_product.updated_at != p_expected_updated_at THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Conflito de concorrência: o produto foi modificado por outro processo';
  END IF;

  SELECT * INTO v_category
  FROM public.catalog_categories
  WHERE id = v_product.category_id AND tenant_id = p_tenant_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Categoria vinculada não encontrada' USING ERRCODE = '23503';
  END IF;

  IF NOT v_category.active THEN
    RAISE EXCEPTION 'A categoria vinculada "%" está inativa', v_category.name USING ERRCODE = '22000';
  END IF;

  PERFORM 1
  FROM (
    SELECT id
    FROM public.catalog_variants
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id
    ORDER BY id ASC
    FOR SHARE
  ) v;

  IF EXISTS (
    SELECT 1 FROM public.catalog_variants
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id AND active = true AND (price_cents IS NULL OR price_cents < 0)
  ) THEN
    RAISE EXCEPTION 'Existem variações ativas sem preço válido ou com preço negativo' USING ERRCODE = '22000';
  END IF;

  SELECT count(*) INTO v_active_variants_count
  FROM public.catalog_variants
  WHERE tenant_id = p_tenant_id
    AND product_id = p_product_id
    AND active = true;

  IF v_active_variants_count = 0 THEN
    RAISE EXCEPTION 'O produto precisa possuir ao menos uma variação ou tamanho ativo para venda' USING ERRCODE = '22000';
  END IF;

  -- Locks determinísticos nos vínculos, grupos, opções e overrides do produto
  PERFORM 1
  FROM (
    SELECT group_id
    FROM public.catalog_product_groups
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id
    ORDER BY group_id ASC
    FOR SHARE
  ) pg;

  PERFORM 1
  FROM (
    SELECT g.id
    FROM public.catalog_modifier_groups g
    JOIN public.catalog_product_groups pg ON pg.group_id = g.id AND pg.tenant_id = p_tenant_id
    WHERE pg.product_id = p_product_id AND g.tenant_id = p_tenant_id
    ORDER BY g.id ASC
    FOR SHARE
  ) mg;

  PERFORM 1
  FROM (
    SELECT o.id
    FROM public.catalog_modifier_options o
    JOIN public.catalog_product_groups pg ON pg.group_id = o.group_id AND pg.tenant_id = p_tenant_id
    WHERE pg.product_id = p_product_id AND o.tenant_id = p_tenant_id
    ORDER BY o.id ASC
    FOR SHARE
  ) mo;

  PERFORM 1
  FROM (
    SELECT option_id
    FROM public.catalog_product_group_options
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id
    ORDER BY group_id ASC, option_id ASC
    FOR SHARE
  ) pgo;

  -- 8A. Grupos ativos no produto mas inativos globalmente
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND pg.active = true
    AND g.active = false
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" associado está inativo', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8B. Consistência de limites efetivos por produto
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND pg.active = true
    AND (
      COALESCE(pg.min_quantity, g.min_quantity) > COALESCE(pg.max_quantity, g.max_quantity)
      OR COALESCE(pg.free_quantity, g.free_quantity) > COALESCE(pg.max_quantity, g.max_quantity)
      OR COALESCE(pg.max_per_option, g.max_per_option) > COALESCE(pg.max_quantity, g.max_quantity)
    )
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" possui limites de quantidade inconsistentes', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8C. Grupos obrigatórios (min efetivo > 0) com capacidade efetiva insuficiente
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND pg.active = true
    AND COALESCE(pg.min_quantity, g.min_quantity) > 0
    AND (
      SELECT COALESCE(
        SUM(
          LEAST(
            COALESCE(pg.max_per_option, g.max_per_option),
            COALESCE(pgo.max_quantity, o.max_quantity, COALESCE(pg.max_per_option, g.max_per_option))
          )
        ),
        0
      )
      FROM public.catalog_modifier_options o
      LEFT JOIN public.catalog_product_group_options pgo
        ON pgo.tenant_id = p_tenant_id
        AND pgo.product_id = p_product_id
        AND pgo.group_id = g.id
        AND pgo.option_id = o.id
      WHERE o.tenant_id = p_tenant_id
        AND o.group_id = g.id
        AND o.active = true
        AND COALESCE(pgo.active, true) = true
        AND COALESCE(pgo.price_cents, o.price_cents) >= 0
    ) < COALESCE(pg.min_quantity, g.min_quantity)
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo obrigatório "%" não possui opções ativas suficientes para atender à quantidade mínima exigida no checkout', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8D. Opções ativas com preços efetivos inválidos
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  JOIN public.catalog_modifier_options o ON o.group_id = g.id AND o.tenant_id = p_tenant_id
  LEFT JOIN public.catalog_product_group_options pgo
    ON pgo.tenant_id = p_tenant_id
    AND pgo.product_id = p_product_id
    AND pgo.group_id = g.id
    AND pgo.option_id = o.id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND pg.active = true
    AND o.active = true
    AND COALESCE(pgo.active, true) = true
    AND (COALESCE(pgo.price_cents, o.price_cents) IS NULL OR COALESCE(pgo.price_cents, o.price_cents) < 0)
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" possui opções ativas com preço inválido', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  INSERT INTO public.catalog_store_variants (
    tenant_id,
    store_id,
    product_id,
    variant_id,
    available,
    price_override_cents
  )
  SELECT
    p_tenant_id,
    p_store_id,
    p_product_id,
    v.id,
    true,
    NULL
  FROM public.catalog_variants v
  WHERE v.tenant_id = p_tenant_id
    AND v.product_id = p_product_id
    AND v.active = true
  ON CONFLICT (tenant_id, store_id, variant_id) DO NOTHING;

  UPDATE public.catalog_products
  SET status = 'active',
      updated_at = now()
  WHERE tenant_id = p_tenant_id
    AND id = p_product_id
  RETURNING * INTO v_updated_product;

  RETURN jsonb_build_object(
    'id', v_updated_product.id,
    'tenant_id', v_updated_product.tenant_id,
    'category_id', v_updated_product.category_id,
    'name', v_updated_product.name,
    'description', v_updated_product.description,
    'internal_code', v_updated_product.internal_code,
    'image_path', v_updated_product.image_path,
    'status', v_updated_product.status,
    'position', v_updated_product.position,
    'created_at', v_updated_product.created_at,
    'updated_at', v_updated_product.updated_at,
    'message', 'Produto publicado com sucesso.'
  );
END;
$$;
REVOKE ALL ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz, uuid) TO service_role;

-- 4. Atualiza price_component_modifiers para respeitar regras e preços efetivos por produto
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
    SELECT
      g.id,
      g.name,
      COALESCE(pg.min_quantity, g.min_quantity) AS min_quantity,
      COALESCE(pg.max_quantity, g.max_quantity) AS max_quantity,
      COALESCE(pg.free_quantity, g.free_quantity) AS free_quantity,
      COALESCE(pg.max_per_option, g.max_per_option) AS max_per_option,
      (g.active AND pg.active) AS active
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
    FOR v_opt IN
      SELECT
        o.id,
        o.name,
        COALESCE(pgo.price_cents, o.price_cents) AS price_cents,
        COALESCE(pgo.max_quantity, o.max_quantity) AS max_quantity,
        (o.active AND COALESCE(pgo.active, true)) AS active,
        (v_requested->>o.id::text)::integer AS qty
      FROM public.catalog_modifier_options o
      LEFT JOIN public.catalog_product_group_options pgo
        ON pgo.tenant_id = p_tenant_id
        AND pgo.product_id = p_product_id
        AND pgo.group_id = v_group.id
        AND pgo.option_id = o.id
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
    FOR v_opt IN
      SELECT
        o.id,
        o.name,
        COALESCE(pgo.price_cents, o.price_cents) AS price_cents,
        (v_requested->>o.id::text)::integer AS qty
      FROM public.catalog_modifier_options o
      LEFT JOIN public.catalog_product_group_options pgo
        ON pgo.tenant_id = p_tenant_id
        AND pgo.product_id = p_product_id
        AND pgo.group_id = v_group.id
        AND pgo.option_id = o.id
      WHERE o.tenant_id = p_tenant_id AND o.group_id = v_group.id AND v_requested ? o.id::text
      ORDER BY COALESCE(pgo.price_cents, o.price_cents), o.id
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
REVOKE ALL ON FUNCTION public.price_component_modifiers(uuid, uuid, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.price_component_modifiers(uuid, uuid, jsonb, boolean) TO service_role;

-- 5. Atualiza mvp17_min_modifier_cost e catalog_max_modifier_cost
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
    SELECT
      g.id,
      COALESCE(pg.min_quantity, g.min_quantity) AS min_quantity,
      COALESCE(pg.free_quantity, g.free_quantity) AS free_quantity,
      COALESCE(pg.max_per_option, g.max_per_option) AS max_per_option
    FROM public.catalog_product_groups pg
    JOIN public.catalog_modifier_groups g ON g.tenant_id = pg.tenant_id AND g.id = pg.group_id AND g.active
    WHERE pg.tenant_id = p_tenant_id
      AND pg.product_id = p_product_id
      AND pg.active = true
      AND COALESCE(pg.min_quantity, g.min_quantity) > 0
  LOOP
    v_need := v_group.min_quantity;
    v_free := v_group.free_quantity;
    FOR v_opt IN
      SELECT
        COALESCE(pgo.price_cents, o.price_cents) AS price_cents,
        LEAST(v_group.max_per_option, COALESCE(pgo.max_quantity, o.max_quantity, v_group.max_per_option)) AS cap
      FROM public.catalog_modifier_options o
      LEFT JOIN public.catalog_product_group_options pgo
        ON pgo.tenant_id = p_tenant_id
        AND pgo.product_id = p_product_id
        AND pgo.group_id = v_group.id
        AND pgo.option_id = o.id
      WHERE o.tenant_id = p_tenant_id
        AND o.group_id = v_group.id
        AND o.active = true
        AND COALESCE(pgo.active, true) = true
      ORDER BY COALESCE(pgo.price_cents, o.price_cents), o.id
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
REVOKE ALL ON FUNCTION public.mvp17_min_modifier_cost(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mvp17_min_modifier_cost(uuid, uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.catalog_max_modifier_cost(p_tenant_id uuid, p_product_id uuid, p_included boolean)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE g record; o record; capacity integer; paid integer; take integer; total bigint := 0;
BEGIN
  FOR g IN
    SELECT
      mg.id,
      COALESCE(pg.min_quantity, mg.min_quantity) AS min_quantity,
      COALESCE(pg.free_quantity, mg.free_quantity) AS free_quantity,
      COALESCE(pg.max_per_option, mg.max_per_option) AS max_per_option
    FROM public.catalog_product_groups pg
    JOIN public.catalog_modifier_groups mg ON mg.tenant_id = pg.tenant_id AND mg.id = pg.group_id AND mg.active
    WHERE pg.tenant_id = p_tenant_id AND pg.product_id = p_product_id AND pg.active = true
  LOOP
    SELECT COALESCE(SUM(LEAST(g.max_per_option, COALESCE(pgo.max_quantity, mo.max_quantity, g.max_per_option))), 0)
      INTO capacity
    FROM public.catalog_modifier_options mo
    LEFT JOIN public.catalog_product_group_options pgo
      ON pgo.tenant_id = p_tenant_id
      AND pgo.product_id = p_product_id
      AND pgo.group_id = g.id
      AND pgo.option_id = mo.id
    WHERE mo.tenant_id = p_tenant_id
      AND mo.group_id = g.id
      AND mo.active = true
      AND COALESCE(pgo.active, true) = true;
    IF capacity < g.min_quantity THEN RETURN NULL; END IF;
    paid := GREATEST(0, g.min_quantity - g.free_quantity);
    FOR o IN
      SELECT
        COALESCE(pgo.price_cents, mo.price_cents) AS price_cents,
        COALESCE(pgo.max_quantity, mo.max_quantity) AS max_quantity
      FROM public.catalog_modifier_options mo
      LEFT JOIN public.catalog_product_group_options pgo
        ON pgo.tenant_id = p_tenant_id
        AND pgo.product_id = p_product_id
        AND pgo.group_id = g.id
        AND pgo.option_id = mo.id
      WHERE mo.tenant_id = p_tenant_id
        AND mo.group_id = g.id
        AND mo.active = true
        AND COALESCE(pgo.active, true) = true
      ORDER BY COALESCE(pgo.price_cents, mo.price_cents) DESC, mo.id
    LOOP
      take := LEAST(paid, g.max_per_option, COALESCE(o.max_quantity, g.max_per_option));
      total := total + take::bigint * o.price_cents;
      paid := paid - take;
    END LOOP;
  END LOOP;
  RETURN CASE WHEN p_included THEN 0 ELSE total END;
END; $$;
REVOKE ALL ON FUNCTION public.catalog_max_modifier_cost(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_max_modifier_cost(uuid, uuid, boolean) TO service_role;

-- 6. Atualiza catalog_duplicate_product para preservar regras e overrides de complementos
CREATE OR REPLACE FUNCTION public.catalog_duplicate_product(p_tenant_id uuid, p_store_id uuid, p_source_id uuid, p_request_id uuid, p_product_id uuid, p_image_path text, p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_source public.catalog_products%ROWTYPE; v_copy public.catalog_product_copies%ROWTYPE; v_variant record; v_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || p_request_id::text, 0));
  SELECT * INTO v_copy FROM public.catalog_product_copies WHERE tenant_id = p_tenant_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_copy.source_id <> p_source_id OR v_copy.store_id <> p_store_id THEN RAISE EXCEPTION 'duplicate_request_conflict'; END IF;
    RETURN jsonb_build_object('id', v_copy.product_id);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.stores WHERE tenant_id = p_tenant_id AND id = p_store_id AND status = 'active') THEN RAISE EXCEPTION 'invalid_store'; END IF;
  SELECT * INTO v_source FROM public.catalog_products WHERE tenant_id = p_tenant_id AND id = p_source_id AND product_kind = 'simple' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;
  IF p_image_path IS NOT NULL AND p_image_path NOT LIKE p_tenant_id::text || '/' || p_product_id::text || '/%' THEN RAISE EXCEPTION 'invalid_image_path'; END IF;
  IF v_source.image_path IS NOT NULL AND p_image_path IS NULL THEN RAISE EXCEPTION 'image_copy_required'; END IF;
  INSERT INTO public.catalog_products(id, tenant_id, category_id, name, description, image_path, status, position, sales_mode)
  VALUES(p_product_id, p_tenant_id, v_source.category_id, left(v_source.name, 112) || ' (cópia)', v_source.description, p_image_path, 'draft', v_source.position, v_source.sales_mode);
  FOR v_variant IN SELECT * FROM public.catalog_variants WHERE tenant_id = p_tenant_id AND product_id = p_source_id ORDER BY id FOR SHARE LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active, position)
    VALUES(v_id, p_tenant_id, p_product_id, v_variant.name, v_variant.price_cents, v_variant.active, v_variant.position);
    INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available, price_override_cents)
    SELECT tenant_id, store_id, p_product_id, v_id, available, price_override_cents FROM public.catalog_store_variants
    WHERE tenant_id = p_tenant_id AND store_id = p_store_id AND variant_id = v_variant.id
    ON CONFLICT(tenant_id, store_id, variant_id) DO UPDATE SET available = EXCLUDED.available, price_override_cents = EXCLUDED.price_override_cents;
  END LOOP;
  INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id, position, min_quantity, max_quantity, free_quantity, max_per_option, active)
  SELECT tenant_id, p_product_id, group_id, position, min_quantity, max_quantity, free_quantity, max_per_option, active
  FROM public.catalog_product_groups
  WHERE tenant_id = p_tenant_id AND product_id = p_source_id;
  INSERT INTO public.catalog_product_group_options(tenant_id, product_id, group_id, option_id, price_cents, max_quantity, active, position)
  SELECT tenant_id, p_product_id, group_id, option_id, price_cents, max_quantity, active, position
  FROM public.catalog_product_group_options
  WHERE tenant_id = p_tenant_id AND product_id = p_source_id;
  INSERT INTO public.catalog_product_labels(tenant_id, product_id, label_id)
  SELECT tenant_id, p_product_id, label_id FROM public.catalog_product_labels WHERE tenant_id = p_tenant_id AND product_id = p_source_id;
  INSERT INTO public.catalog_product_copies(tenant_id, request_id, store_id, source_id, product_id) VALUES(p_tenant_id, p_request_id, p_store_id, p_source_id, p_product_id);
  INSERT INTO public.audit_logs(tenant_id, user_id, action, entity_type, entity_id, new_values)
  VALUES(p_tenant_id, p_actor_id, 'CATALOG_PRODUCT_DUPLICATED', 'catalog_products', p_product_id, jsonb_build_object('sourceProductId', p_source_id));
  RETURN jsonb_build_object('id', p_product_id);
END; $$;
REVOKE ALL ON FUNCTION public.catalog_duplicate_product(uuid, uuid, uuid, uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_duplicate_product(uuid, uuid, uuid, uuid, uuid, text, uuid) TO service_role;
