-- MVP-17.3: Unified Catalog, Pizza UX, Category Default Product Kind, and Homologation Fixes.
-- Local validation required on disposable PostgreSQL 17.11 before any remote promotion gate.
-- Preserves 20261206215855_mvp17_2_fractional_pizzas.sql untouched and remains independent of Print Agent migration.
BEGIN;

-- 1. Category default product kind (suggests editor engine; product_kind remains authoritative on catalog_products).
ALTER TABLE public.catalog_categories
  ADD COLUMN IF NOT EXISTS default_product_kind text NOT NULL DEFAULT 'simple';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.catalog_categories'::regclass
      AND conname = 'catalog_categories_default_product_kind_check'
  ) THEN
    ALTER TABLE public.catalog_categories
      ADD CONSTRAINT catalog_categories_default_product_kind_check
      CHECK (default_product_kind IN ('simple', 'pizza', 'combo', 'mixed'));
  END IF;
END $$;

-- 2. Separate configuration validity from commercial availability in pizza_validate_definition.
-- Paused flavors (catalog_pizza_flavors.active = false) and paused modifier groups
-- (catalog_modifier_groups.active = false) that belong to the same tenant remain valid
-- configuration references during draft saves and publication, while resolve_pizza_sale
-- and pizza_public_menu continue to enforce live availability strictly.
CREATE OR REPLACE FUNCTION public.pizza_validate_definition(p_tenant_id uuid, p_product_id uuid, p_definition jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s jsonb;
  f jsonb;
  d jsonb;
  seen text[] := '{}';
  variants text[] := '{}';
  flavors text[];
  gid text;
  size_label text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.catalog_products
    WHERE tenant_id = p_tenant_id AND id = p_product_id AND product_kind = 'pizza'
  ) THEN
    RAISE EXCEPTION 'pizza_invalid_product';
  END IF;

  IF jsonb_typeof(p_definition->'sizes') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_definition->'sizes') NOT BETWEEN 1 AND 20
  THEN
    RAISE EXCEPTION 'pizza_invalid_sizes';
  END IF;

  FOR s IN SELECT value FROM jsonb_array_elements(p_definition->'sizes') LOOP
    size_label := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(s->>'name', '')), ''), 'sem nome');

    IF NOT public.mvp17_is_uuid(s->>'id')
      OR NOT public.mvp17_is_uuid(s->>'variantId')
      OR pg_catalog.length(pg_catalog.btrim(COALESCE(s->>'name', ''))) NOT BETWEEN 1 AND 80
      OR (s->>'id') = ANY(seen)
      OR (s->>'variantId') = ANY(variants)
      OR NOT EXISTS (
        SELECT 1 FROM public.catalog_variants v
        WHERE v.tenant_id = p_tenant_id
          AND v.product_id = p_product_id
          AND v.id = (s->>'variantId')::uuid
          AND v.active
      )
    THEN
      RAISE EXCEPTION 'pizza_invalid_size:%', size_label;
    END IF;

    seen := pg_catalog.array_append(seen, s->>'id');
    variants := pg_catalog.array_append(variants, s->>'variantId');

    IF jsonb_typeof(s->'divisions') IS DISTINCT FROM 'array'
      OR jsonb_array_length(s->'divisions') NOT BETWEEN 1 AND 4
      OR (SELECT pg_catalog.count(DISTINCT value) FROM jsonb_array_elements(s->'divisions')) <> jsonb_array_length(s->'divisions')
    THEN
      RAISE EXCEPTION 'pizza_invalid_divisions:%', size_label;
    END IF;

    FOR d IN SELECT value FROM jsonb_array_elements(s->'divisions') LOOP
      IF d::text NOT IN ('1', '2', '3', '4') THEN
        RAISE EXCEPTION 'pizza_invalid_divisions:%', size_label;
      END IF;
    END LOOP;

    IF s->>'modifierProductId' IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.catalog_products p
      WHERE p.tenant_id = p_tenant_id
        AND p.id = (s->>'modifierProductId')::uuid
        AND p.product_kind = 'simple'
    ) THEN
      RAISE EXCEPTION 'pizza_invalid_modifier_product:%', size_label;
    END IF;

    IF s->>'modifierProductId' IS NOT NULL
      AND jsonb_array_length(COALESCE(s->'modifierGroupIds', '[]')) > 0
    THEN
      RAISE EXCEPTION 'pizza_invalid_modifier_groups:%', size_label;
    END IF;

    FOR gid IN SELECT value FROM jsonb_array_elements_text(COALESCE(s->'modifierGroupIds', '[]')) LOOP
      IF NOT public.mvp17_is_uuid(gid) OR NOT EXISTS (
        SELECT 1 FROM public.catalog_modifier_groups g
        WHERE g.tenant_id = p_tenant_id AND g.id = gid::uuid
      ) THEN
        RAISE EXCEPTION 'pizza_invalid_modifier_groups:%', size_label;
      END IF;
    END LOOP;

    IF jsonb_typeof(s->'flavors') IS DISTINCT FROM 'array'
      OR jsonb_array_length(s->'flavors') NOT BETWEEN 1 AND 100
    THEN
      RAISE EXCEPTION 'pizza_invalid_flavors:%', size_label;
    END IF;

    flavors := '{}';
    FOR f IN SELECT value FROM jsonb_array_elements(s->'flavors') LOOP
      IF NOT public.mvp17_is_uuid(f->>'flavorId')
        OR (f->>'flavorId') = ANY(flavors)
        OR COALESCE(f->>'priceCents', '') !~ '^[0-9]{1,9}$'
        OR (f->>'priceCents')::bigint > 100000000
        OR NOT EXISTS (
          SELECT 1 FROM public.catalog_pizza_flavors pf
          WHERE pf.tenant_id = p_tenant_id
            AND pf.id = (f->>'flavorId')::uuid
        )
      THEN
        RAISE EXCEPTION 'pizza_invalid_flavor:%', size_label;
      END IF;

      flavors := pg_catalog.array_append(flavors, f->>'flavorId');

      IF f->>'recipeVariantId' IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM public.catalog_variants v
        JOIN public.catalog_products p ON p.tenant_id = v.tenant_id AND p.id = v.product_id
        WHERE v.tenant_id = p_tenant_id
          AND v.id = (f->>'recipeVariantId')::uuid
          AND p.product_kind = 'simple'
      ) THEN
        RAISE EXCEPTION 'pizza_invalid_recipe:%', size_label;
      END IF;
    END LOOP;
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.pizza_validate_definition(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_validate_definition(uuid, uuid, jsonb) TO service_role;

-- 3. Enrich pizza_public_menu per-size payload with dimensions, physical slices, description,
-- and true per-size starting prices (including mandatory modifier minimums).
CREATE OR REPLACE FUNCTION public.pizza_public_menu(p_tenant_id uuid, p_store_id uuid, p_product_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  row record;
  s jsonb;
  f jsonb;
  flavor record;
  price integer;
  extra integer;
  largest_extra bigint;
  largest bigint;
  smallest integer;
  smallest_variant uuid;
  size_smallest integer;
  size_largest bigint;
  diameter_val integer;
  slices_val integer;
  sizes jsonb;
  flavors jsonb;
  groups jsonb;
  output jsonb := '[]';
  group_ids uuid[];
  modifier_pid uuid;
BEGIN
  FOR row IN
    SELECT d.*, p.name, p.description, p.category_id, ps.config, ps.pricing_policy
    FROM public.catalog_pizza_definitions d
    JOIN public.catalog_pizza_stores ps
      ON ps.tenant_id = d.tenant_id AND ps.product_id = d.product_id AND ps.store_id = p_store_id AND ps.available
    JOIN public.catalog_products p
      ON p.tenant_id = d.tenant_id AND p.id = d.product_id AND p.status <> 'archived'
    JOIN public.catalog_categories c
      ON c.tenant_id = p.tenant_id AND c.id = p.category_id AND c.active
    JOIN public.stores st
      ON st.tenant_id = d.tenant_id AND st.id = ps.store_id AND st.status = 'active'
    JOIN public.tenants t
      ON t.id = d.tenant_id AND t.status = 'active'
    WHERE d.tenant_id = p_tenant_id
      AND d.status = 'published'
      AND (p_product_id IS NULL OR d.product_id = p_product_id)
    ORDER BY p.position, p.id
    LIMIT 100
  LOOP
    sizes := '[]';
    smallest := NULL;
    smallest_variant := NULL;
    largest := NULL;

    FOR s IN SELECT value FROM jsonb_array_elements(row.published_snapshot->'sizes') LOOP
      IF row.config->'unavailableSizeIds' ? (s->>'id')
        OR NOT EXISTS (
          SELECT 1 FROM public.catalog_variants
          WHERE tenant_id = p_tenant_id AND product_id = row.product_id AND id = (s->>'variantId')::uuid AND active
        )
      THEN
        CONTINUE;
      END IF;

      modifier_pid := COALESCE((s->>'modifierProductId')::uuid, row.product_id);
      group_ids := CASE
        WHEN s->>'modifierProductId' IS NULL THEN
          ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(s->'modifierGroupIds', '[]')))
        ELSE NULL
      END;

      IF EXISTS (
        SELECT 1
        FROM public.catalog_product_groups pg
        JOIN public.catalog_modifier_groups g ON g.tenant_id = pg.tenant_id AND g.id = pg.group_id
        WHERE pg.tenant_id = p_tenant_id
          AND pg.product_id = modifier_pid
          AND (group_ids IS NULL OR g.id = ANY(group_ids))
          AND NOT g.active
          AND g.min_quantity > 0
      ) THEN
        CONTINUE;
      END IF;

      extra := public.mvp17_min_modifier_cost(p_tenant_id, modifier_pid, false, group_ids);
      IF extra IS NULL THEN
        CONTINUE;
      END IF;
      largest_extra := public.catalog_max_modifier_cost(p_tenant_id, modifier_pid, false, group_ids);

      flavors := '[]';
      size_smallest := NULL;
      size_largest := NULL;

      FOR f IN SELECT value FROM jsonb_array_elements(s->'flavors') LOOP
        IF row.config->'unavailableFlavorIds' ? (f->>'flavorId') THEN
          CONTINUE;
        END IF;
        SELECT name, description INTO flavor
        FROM public.catalog_pizza_flavors
        WHERE tenant_id = p_tenant_id AND id = (f->>'flavorId')::uuid AND active;
        IF NOT FOUND THEN
          CONTINUE;
        END IF;

        SELECT (value->>'priceCents')::integer INTO price
        FROM jsonb_array_elements(COALESCE(row.config->'prices', '[]'))
        WHERE value->>'sizeId' = s->>'id' AND value->>'flavorId' = f->>'flavorId';

        price := COALESCE(price, (f->>'priceCents')::integer);
        IF price + extra > 100000000 THEN
          CONTINUE;
        END IF;

        IF smallest IS NULL OR price + extra < smallest THEN
          smallest_variant := (s->>'variantId')::uuid;
        END IF;
        smallest := LEAST(smallest, price + extra);
        largest := GREATEST(largest, price + largest_extra);
        size_smallest := LEAST(size_smallest, price + extra);
        size_largest := GREATEST(size_largest, price + largest_extra);

        flavors := flavors || jsonb_build_array(
          jsonb_build_object(
            'id', f->>'flavorId',
            'name', flavor.name,
            'description', flavor.description,
            'priceCents', price
          )
        );
      END LOOP;

      IF jsonb_array_length(flavors) = 0 OR size_smallest IS NULL THEN
        CONTINUE;
      END IF;

      IF p_product_id IS NOT NULL THEN
        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id', g.id,
              'name', g.name,
              'description', g.description,
              'min', g.min_quantity,
              'max', g.max_quantity,
              'free', g.free_quantity,
              'maxPerOption', g.max_per_option,
              'options', (
                SELECT COALESCE(
                  jsonb_agg(
                    jsonb_build_object(
                      'id', o.id,
                      'name', o.name,
                      'description', o.description,
                      'priceCents', o.price_cents,
                      'max', o.max_quantity
                    )
                    ORDER BY o.position, o.id
                  ),
                  '[]'
                )
                FROM public.catalog_modifier_options o
                WHERE o.tenant_id = p_tenant_id AND o.group_id = g.id AND o.active
              )
            )
            ORDER BY pg.position, g.id
          ),
          '[]'
        )
        INTO groups
        FROM public.catalog_product_groups pg
        JOIN public.catalog_modifier_groups g
          ON g.tenant_id = pg.tenant_id AND g.id = pg.group_id AND g.active
        WHERE pg.tenant_id = p_tenant_id
          AND pg.product_id = modifier_pid
          AND (group_ids IS NULL OR g.id = ANY(group_ids));

        diameter_val := CASE
          WHEN jsonb_typeof(s->'diameterCm') = 'number' THEN (s->>'diameterCm')::integer
          ELSE NULL
        END;
        slices_val := CASE
          WHEN jsonb_typeof(s->'slices') = 'number' THEN (s->>'slices')::integer
          ELSE NULL
        END;

        sizes := sizes || jsonb_build_array(
          jsonb_build_object(
            'id', s->>'id',
            'variantId', s->>'variantId',
            'name', s->>'name',
            'description', s->>'description',
            'diameterCm', diameter_val,
            'slices', slices_val,
            'minPriceCents', size_smallest,
            'priceFrom', size_largest > size_smallest,
            'divisions', s->'divisions',
            'flavors', flavors,
            'modifierGroups', groups
          )
        );
      END IF;
    END LOOP;

    IF smallest IS NULL THEN
      CONTINUE;
    END IF;

    output := output || jsonb_build_array(
      jsonb_build_object(
        'id', row.product_id,
        'name', row.name,
        'description', row.description,
        'categoryId', row.category_id,
        'version', row.published_version,
        'pricingPolicy', row.pricing_policy,
        'minPriceCents', smallest,
        'priceFrom', largest > smallest,
        'variantId', smallest_variant,
        'sizes', sizes
      )
    );
  END LOOP;

  RETURN output;
END $$;

REVOKE ALL ON FUNCTION public.pizza_public_menu(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pizza_public_menu(uuid, uuid, uuid) TO service_role;

-- 4. Aggregated categories overview with product counts by engine (zero N+1).
CREATE OR REPLACE FUNCTION public.catalog_categories_overview(p_tenant_id uuid, p_store_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH product_states AS MATERIALIZED (
    SELECT
      p.id,
      p.category_id,
      p.product_kind,
      CASE
        WHEN p.product_kind = 'pizza' THEN
          CASE COALESCE(pd.status, 'draft')
            WHEN 'published' THEN 'active'
            WHEN 'paused' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
        WHEN p.product_kind = 'combo' THEN
          CASE COALESCE(cd.status, 'draft')
            WHEN 'published' THEN 'active'
            WHEN 'paused' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
        ELSE
          CASE p.status
            WHEN 'active' THEN 'active'
            WHEN 'inactive' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
      END AS commercial_status,
      CASE
        WHEN p.product_kind = 'pizza' THEN COALESCE(ps.available, false)
        WHEN p.product_kind = 'combo' THEN COALESCE(csv.available, false)
        ELSE COALESCE((
          SELECT pg_catalog.bool_or(v.active AND COALESCE(sv.available, false))
          FROM public.catalog_variants v
          LEFT JOIN public.catalog_store_variants sv
            ON sv.tenant_id = v.tenant_id AND sv.product_id = v.product_id AND sv.variant_id = v.id AND sv.store_id = p_store_id
          WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id
        ), false)
      END AS available_in_store
    FROM public.catalog_products p
    LEFT JOIN public.catalog_pizza_definitions pd
      ON pd.tenant_id = p.tenant_id AND pd.product_id = p.id AND p.product_kind = 'pizza'
    LEFT JOIN public.catalog_pizza_stores ps
      ON ps.tenant_id = p.tenant_id AND ps.product_id = p.id AND ps.store_id = p_store_id AND p.product_kind = 'pizza'
    LEFT JOIN public.catalog_combo_definitions cd
      ON cd.tenant_id = p.tenant_id AND cd.product_id = p.id AND p.product_kind = 'combo'
    LEFT JOIN public.catalog_store_variants csv
      ON csv.tenant_id = p.tenant_id AND csv.store_id = p_store_id AND csv.variant_id = cd.combo_variant_id AND p.product_kind = 'combo'
    WHERE p.tenant_id = p_tenant_id
  ),
  visible_products AS (
    SELECT * FROM product_states WHERE commercial_status <> 'archived'
  ),
  cat_rows AS (
    SELECT
      c.id,
      c.name,
      c.slug,
      c.description,
      c.position,
      c.active,
      c.default_product_kind,
      c.updated_at,
      COALESCE(cnt.total_count, 0)::integer AS product_count,
      COALESCE(cnt.active_count, 0)::integer AS active_product_count,
      COALESCE(cnt.simple_count, 0)::integer AS simple_count,
      COALESCE(cnt.pizza_count, 0)::integer AS pizza_count,
      COALESCE(cnt.combo_count, 0)::integer AS combo_count
    FROM public.catalog_categories c
    LEFT JOIN (
      SELECT
        vp.category_id,
        pg_catalog.count(*) AS total_count,
        pg_catalog.count(*) FILTER (WHERE vp.commercial_status = 'active') AS active_count,
        pg_catalog.count(*) FILTER (WHERE vp.product_kind = 'simple') AS simple_count,
        pg_catalog.count(*) FILTER (WHERE vp.product_kind = 'pizza') AS pizza_count,
        pg_catalog.count(*) FILTER (WHERE vp.product_kind = 'combo') AS combo_count
      FROM visible_products vp
      GROUP BY vp.category_id
    ) cnt ON cnt.category_id = c.id
    WHERE c.tenant_id = p_tenant_id
    ORDER BY c.position, c.name, c.id
  )
  SELECT jsonb_build_object(
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(cat_rows) ORDER BY position, name, id) FROM cat_rows), '[]'::jsonb),
    'counts', jsonb_build_object(
      'total', (SELECT pg_catalog.count(*) FROM visible_products)::integer,
      'active', (SELECT pg_catalog.count(*) FROM visible_products WHERE commercial_status = 'active')::integer,
      'paused', (SELECT pg_catalog.count(*) FROM visible_products WHERE commercial_status = 'paused')::integer,
      'draft', (SELECT pg_catalog.count(*) FROM visible_products WHERE commercial_status = 'draft')::integer,
      'archived', (SELECT pg_catalog.count(*) FROM product_states WHERE commercial_status = 'archived')::integer,
      'unavailable_in_store', (SELECT pg_catalog.count(*) FROM visible_products WHERE NOT available_in_store)::integer,
      'simple', (SELECT pg_catalog.count(*) FROM visible_products WHERE product_kind = 'simple')::integer,
      'pizza', (SELECT pg_catalog.count(*) FROM visible_products WHERE product_kind = 'pizza')::integer,
      'combo', (SELECT pg_catalog.count(*) FROM visible_products WHERE product_kind = 'combo')::integer,
      'flavors_total', (SELECT pg_catalog.count(*) FROM public.catalog_pizza_flavors WHERE tenant_id = p_tenant_id)::integer,
      'flavors_active', (SELECT pg_catalog.count(*) FROM public.catalog_pizza_flavors WHERE tenant_id = p_tenant_id AND active)::integer
    )
  );
$$;

REVOKE ALL ON FUNCTION public.catalog_categories_overview(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_categories_overview(uuid, uuid) TO service_role;

-- 5. Unified administrative catalog search across simple products, pizzas, and combos (paginated, zero N+1).
-- Never exposes technical zero prices of pizza/combo internal variants as commercial prices.
CREATE OR REPLACE FUNCTION public.catalog_unified_search(
  p_tenant_id uuid,
  p_store_id uuid,
  p_category_id uuid DEFAULT NULL,
  p_product_kind text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_availability text DEFAULT NULL,
  p_search text DEFAULT '',
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_search text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_search, '')));
  v_kind text := NULLIF(pg_catalog.btrim(COALESCE(p_product_kind, '')), '');
  v_status text := NULLIF(pg_catalog.btrim(COALESCE(p_status, '')), '');
  v_avail text := NULLIF(pg_catalog.btrim(COALESCE(p_availability, '')), '');
  v_combo_live jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF v_kind = 'all' THEN
    v_kind := NULL;
  END IF;

  IF v_kind IS NULL OR v_kind = 'combo' THEN
    v_combo_live := public.combo_storefront_summary(p_tenant_id, p_store_id);
  END IF;

  WITH
  live_combos AS MATERIALIZED (
    SELECT
      (item->>'productId')::uuid AS product_id,
      (item->>'minPriceCents')::integer AS min_price_cents,
      COALESCE((item->>'priceFrom')::boolean, false) AS price_from,
      COALESCE((item->>'savingsCents')::integer, 0) AS savings_cents
    FROM jsonb_array_elements(COALESCE(v_combo_live, '[]'::jsonb)) item
  ),
  candidates AS MATERIALIZED (
    SELECT
      p.id,
      p.tenant_id,
      p.product_kind,
      CASE
        WHEN p.product_kind = 'pizza' AND COALESCE(pd.status, 'draft') = 'draft'
          THEN COALESCE(NULLIF(pg_catalog.btrim(pd.draft->>'name'), ''), p.name)
        ELSE p.name
      END AS display_name,
      CASE
        WHEN p.product_kind = 'pizza' AND pd.published_version > 0
          AND NULLIF(pg_catalog.btrim(pd.draft->>'name'), '') IS DISTINCT FROM p.name
          THEN NULLIF(pg_catalog.btrim(pd.draft->>'name'), '')
        ELSE NULL
      END AS draft_name,
      CASE
        WHEN p.product_kind = 'pizza' AND COALESCE(pd.status, 'draft') = 'draft'
          AND pd.draft ? 'description'
          THEN pd.draft->>'description'
        ELSE p.description
      END AS display_description,
      CASE
        WHEN p.product_kind = 'pizza' AND COALESCE(pd.status, 'draft') = 'draft'
          AND public.mvp17_is_uuid(pd.draft->>'categoryId')
          THEN (pd.draft->>'categoryId')::uuid
        ELSE p.category_id
      END AS effective_category_id,
      p.position,
      p.sales_mode,
      p.image_path,
      p.updated_at,
      p.status AS product_row_status,
      pd.status AS pizza_status,
      pd.revision AS pizza_revision,
      pd.published_version AS pizza_published_version,
      pd.published_revision AS pizza_published_revision,
      pd.draft AS pizza_draft,
      pd.published_snapshot AS pizza_published_snapshot,
      ps.available AS pizza_store_available,
      ps.pricing_policy AS pizza_pricing_policy,
      ps.revision AS pizza_store_revision,
      ps.config AS pizza_store_config,
      cd.status AS combo_status,
      cd.pricing_mode AS combo_pricing_mode,
      cd.discount_value AS combo_discount_value,
      cd.draft_revision AS combo_draft_revision,
      cd.published_version AS combo_published_version,
      cd.published_revision AS combo_published_revision,
      cd.combo_variant_id,
      CASE
        WHEN p.product_kind = 'pizza' THEN
          CASE COALESCE(pd.status, 'draft')
            WHEN 'published' THEN 'active'
            WHEN 'paused' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
        WHEN p.product_kind = 'combo' THEN
          CASE COALESCE(cd.status, 'draft')
            WHEN 'published' THEN 'active'
            WHEN 'paused' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
        ELSE
          CASE p.status
            WHEN 'active' THEN 'active'
            WHEN 'inactive' THEN 'paused'
            WHEN 'archived' THEN 'archived'
            ELSE 'draft'
          END
      END AS commercial_status,
      CASE
        WHEN p.product_kind = 'pizza' THEN COALESCE(ps.available, false)
        WHEN p.product_kind = 'combo' THEN COALESCE(csv.available, false)
        ELSE COALESCE(sp.available_in_store, false)
      END AS available_in_store,
      sp.min_price_cents AS simple_min_price_cents,
      sp.max_price_cents AS simple_max_price_cents,
      COALESCE(sp.variants_count, 0)::integer AS simple_variants_count,
      COALESCE(csv.price_override_cents, cv.price_cents) AS combo_fixed_price_cents,
      csv.price_override_cents AS combo_store_override_cents,
      cv.price_cents AS combo_base_price_cents
    FROM public.catalog_products p
    LEFT JOIN public.catalog_pizza_definitions pd
      ON pd.tenant_id = p.tenant_id AND pd.product_id = p.id AND p.product_kind = 'pizza'
    LEFT JOIN public.catalog_pizza_stores ps
      ON ps.tenant_id = p.tenant_id AND ps.product_id = p.id AND ps.store_id = p_store_id AND p.product_kind = 'pizza'
    LEFT JOIN public.catalog_combo_definitions cd
      ON cd.tenant_id = p.tenant_id AND cd.product_id = p.id AND p.product_kind = 'combo'
    LEFT JOIN public.catalog_variants cv
      ON cv.tenant_id = p.tenant_id AND cv.id = cd.combo_variant_id AND p.product_kind = 'combo'
    LEFT JOIN public.catalog_store_variants csv
      ON csv.tenant_id = p.tenant_id AND csv.store_id = p_store_id AND csv.variant_id = cd.combo_variant_id AND p.product_kind = 'combo'
    LEFT JOIN LATERAL (
      SELECT
        pg_catalog.min(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS min_price_cents,
        pg_catalog.max(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS max_price_cents,
        pg_catalog.bool_or(v.active AND COALESCE(sv.available, false)) AS available_in_store,
        pg_catalog.count(*) FILTER (WHERE v.active) AS variants_count
      FROM public.catalog_variants v
      LEFT JOIN public.catalog_store_variants sv
        ON sv.tenant_id = v.tenant_id AND sv.product_id = v.product_id AND sv.variant_id = v.id AND sv.store_id = p_store_id
      WHERE p.product_kind = 'simple' AND v.tenant_id = p.tenant_id AND v.product_id = p.id
    ) sp ON true
    WHERE p.tenant_id = p_tenant_id
      AND (v_kind IS NULL OR p.product_kind = v_kind)
  ),
  with_cat AS MATERIALIZED (
    SELECT
      cand.*,
      cat.name AS category_name,
      cat.active AS category_active,
      cat.position AS category_position,
      cat.default_product_kind AS category_default_kind,
      lp.min_price_cents AS live_pizza_min_cents,
      lp.price_from AS live_pizza_price_from,
      COALESCE(lp.sellable_now, false) AS pizza_sellable_now,
      lc.min_price_cents AS live_combo_min_cents,
      lc.price_from AS live_combo_price_from,
      lc.savings_cents AS live_combo_savings_cents,
      (lc.product_id IS NOT NULL) AS combo_sellable_now
    FROM candidates cand
    JOIN public.catalog_categories cat
      ON cat.tenant_id = cand.tenant_id AND cat.id = cand.effective_category_id
    LEFT JOIN LATERAL (
      SELECT
        (item->>'minPriceCents')::integer AS min_price_cents,
        COALESCE((item->>'priceFrom')::boolean, false) AS price_from,
        true AS sellable_now
      FROM pg_catalog.jsonb_array_elements(
        CASE
          WHEN cand.product_kind = 'pizza'
           AND cand.commercial_status = 'active'
           AND cat.active
           AND cand.available_in_store
          THEN public.pizza_public_menu(p_tenant_id, p_store_id, cand.id)
          ELSE '[]'::jsonb
        END
      ) item
      LIMIT 1
    ) lp ON true
    LEFT JOIN live_combos lc ON lc.product_id = cand.id
    WHERE (p_category_id IS NULL OR cand.effective_category_id = p_category_id)
      AND (
        CASE
          WHEN v_status IS NULL THEN cand.commercial_status <> 'archived'
          ELSE cand.commercial_status = v_status
        END
      )
      AND (
        v_search = ''
        OR pg_catalog.strpos(pg_catalog.lower(cand.display_name), v_search) > 0
        OR pg_catalog.strpos(pg_catalog.lower(COALESCE(cand.draft_name, '')), v_search) > 0
        OR pg_catalog.strpos(pg_catalog.lower(COALESCE(cand.display_description, '')), v_search) > 0
        OR pg_catalog.strpos(pg_catalog.lower(cat.name), v_search) > 0
      )
      AND (
        v_avail IS NULL
        OR (v_avail = 'available' AND cand.available_in_store)
        OR (v_avail = 'unavailable' AND NOT cand.available_in_store)
        OR (
          v_avail = 'unsellable' AND NOT (
            CASE
              WHEN cand.product_kind = 'pizza' THEN COALESCE(lp.sellable_now, false)
              WHEN cand.product_kind = 'combo' THEN (lc.product_id IS NOT NULL)
              ELSE (cand.commercial_status = 'active' AND cat.active AND cand.available_in_store)
            END
          )
        )
      )
  ),
  page AS MATERIALIZED (
    SELECT *
    FROM with_cat
    ORDER BY category_position ASC, category_name ASC, effective_category_id ASC, position ASC, display_name ASC, id ASC
    LIMIT v_limit OFFSET v_offset
  ),
  enriched AS (
    SELECT
      pg.id,
      pg.product_kind,
      pg.display_name AS name,
      pg.draft_name,
      pg.display_description AS description,
      pg.effective_category_id AS category_id,
      pg.category_name,
      pg.category_active,
      pg.category_position,
      pg.category_default_kind,
      pg.position,
      pg.sales_mode,
      pg.image_path,
      pg.updated_at,
      pg.commercial_status,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.pizza_status, 'draft')
        WHEN pg.product_kind = 'combo' THEN COALESCE(pg.combo_status, 'draft')
        ELSE pg.product_row_status
      END AS raw_status,
      pg.available_in_store,
      CASE
        WHEN pg.product_kind = 'pizza' THEN pg.pizza_sellable_now
        WHEN pg.product_kind = 'combo' THEN pg.combo_sellable_now
        ELSE (
          pg.commercial_status = 'active'
          AND pg.category_active
          AND pg.available_in_store
          AND NOT COALESCE(smod.has_broken_required_group, false)
        )
      END AS sellable_now,
      CASE
        WHEN pg.product_kind = 'pizza' THEN
          CASE
            WHEN pg.pizza_sellable_now THEN NULL
            WHEN COALESCE(pg.pizza_status, 'draft') = 'draft' THEN 'Rascunho pendente de publicação'
            WHEN pg.pizza_status = 'paused' THEN 'Pizza pausada no catálogo'
            WHEN pg.pizza_status = 'archived' THEN 'Pizza arquivada'
            WHEN NOT pg.category_active THEN 'Categoria pausada'
            WHEN COALESCE(pmeta.sizes_count, 0) = 0 OR COALESCE(pmeta.flavors_count, 0) = 0 THEN 'Configuração de tamanhos ou sabores incompleta'
            WHEN COALESCE(pmeta.active_flavors_count, 0) = 0 THEN 'Todos os sabores vinculados estão pausados globalmente'
            WHEN NOT pg.available_in_store THEN 'Indisponível nesta unidade'
            WHEN COALESCE(pmeta.has_broken_required_group, false) THEN 'Grupo de complementos obrigatório indisponível'
            ELSE 'Tamanhos ou sabores pausados nesta unidade'
          END
        WHEN pg.product_kind = 'combo' THEN
          CASE
            WHEN pg.combo_sellable_now THEN NULL
            WHEN COALESCE(pg.combo_status, 'draft') = 'draft' THEN 'Rascunho pendente de publicação'
            WHEN pg.combo_status = 'paused' THEN 'Combo pausado no catálogo'
            WHEN pg.combo_status = 'archived' THEN 'Combo arquivado'
            WHEN NOT pg.category_active THEN 'Categoria pausada'
            WHEN NOT pg.available_in_store THEN 'Indisponível nesta unidade'
            ELSE 'Componentes obrigatórios ou agendamento indisponíveis'
          END
        ELSE
          CASE
            WHEN pg.commercial_status = 'draft' THEN 'Rascunho pendente de publicação'
            WHEN pg.commercial_status = 'paused' THEN 'Produto pausado no catálogo'
            WHEN pg.commercial_status = 'archived' THEN 'Produto arquivado'
            WHEN NOT pg.category_active THEN 'Categoria pausada'
            WHEN pg.simple_variants_count = 0 THEN 'Sem opção ou preço ativo'
            WHEN NOT pg.available_in_store THEN 'Indisponível nesta unidade'
            WHEN COALESCE(smod.has_broken_required_group, false) THEN 'Grupo de complementos obrigatório indisponível'
            ELSE NULL
          END
      END AS unavailable_reason,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.live_pizza_min_cents, pmeta.configured_min_cents)
        WHEN pg.product_kind = 'combo' THEN
          COALESCE(
            pg.live_combo_min_cents,
            CASE
              WHEN pg.combo_pricing_mode IN ('fixed', 'fixed_plus_surcharges') AND COALESCE(pg.combo_fixed_price_cents, 0) > 0
                THEN pg.combo_fixed_price_cents
              ELSE NULL
            END
          )
        ELSE pg.simple_min_price_cents
      END AS min_price_cents,
      CASE
        WHEN pg.product_kind = 'pizza' THEN
          CASE
            WHEN pg.live_pizza_min_cents IS NOT NULL THEN NULL
            ELSE pmeta.configured_max_cents
          END
        WHEN pg.product_kind = 'combo' THEN NULL
        ELSE pg.simple_max_price_cents
      END AS max_price_cents,
      CASE
        WHEN pg.product_kind = 'pizza' THEN
          COALESCE(pg.live_pizza_price_from, COALESCE(pmeta.configured_max_cents > pmeta.configured_min_cents, false))
        WHEN pg.product_kind = 'combo' THEN
          COALESCE(pg.live_combo_price_from, pg.combo_pricing_mode NOT IN ('fixed'))
        ELSE COALESCE(pg.simple_max_price_cents > pg.simple_min_price_cents, false)
      END AS price_from,
      CASE
        WHEN pg.product_kind = 'combo' THEN COALESCE(pg.live_combo_savings_cents, 0)
        ELSE 0
      END AS savings_cents,
      CASE
        WHEN pg.product_kind = 'simple' THEN pg.simple_variants_count
        ELSE 0
      END AS variants_count,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pmeta.modifier_groups_count, 0)::integer
        WHEN pg.product_kind = 'simple' THEN COALESCE(smod.groups_count, 0)::integer
        ELSE 0
      END AS modifier_groups_count,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pmeta.sizes_count, 0)::integer
        ELSE 0
      END AS sizes_count,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pmeta.flavors_count, 0)::integer
        ELSE 0
      END AS flavors_count,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pmeta.active_flavors_count, 0)::integer
        ELSE 0
      END AS active_flavors_count,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.pizza_revision, 0)
        WHEN pg.product_kind = 'combo' THEN COALESCE(pg.combo_draft_revision, 0)
        ELSE 0
      END AS revision,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.pizza_published_version, 0)
        WHEN pg.product_kind = 'combo' THEN COALESCE(pg.combo_published_version, 0)
        ELSE 0
      END AS published_version,
      CASE
        WHEN pg.product_kind = 'pizza' THEN
          (COALESCE(pg.pizza_published_version, 0) > 0 AND pg.pizza_revision IS DISTINCT FROM pg.pizza_published_revision)
        WHEN pg.product_kind = 'combo' THEN
          (CASE WHEN COALESCE(pg.combo_published_version, 0) > 0 THEN pg.combo_draft_revision IS DISTINCT FROM pg.combo_published_revision ELSE true END)
        ELSE false
      END AS has_unpublished_changes,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.pizza_pricing_policy, 'highest')
        WHEN pg.product_kind = 'combo' THEN pg.combo_pricing_mode
        ELSE NULL
      END AS pricing_policy,
      CASE
        WHEN pg.product_kind = 'pizza' THEN COALESCE(pg.pizza_store_revision, 0)
        ELSE 0
      END AS store_revision,
      CASE
        WHEN pg.product_kind = 'combo' THEN pg.combo_base_price_cents
        ELSE NULL
      END AS combo_base_price_cents,
      CASE
        WHEN pg.product_kind = 'combo' THEN pg.combo_store_override_cents
        ELSE NULL
      END AS combo_store_override_cents,
      CASE
        WHEN pg.product_kind = 'combo' THEN COALESCE(cmeta.groups_count, 0)::integer
        ELSE 0
      END AS combo_groups_count,
      CASE
        WHEN pg.product_kind = 'combo' THEN cmeta.summary_text
        ELSE NULL
      END AS combo_summary
    FROM page pg
    LEFT JOIN LATERAL (
      SELECT
        pg_catalog.count(*)::integer AS groups_count,
        COALESCE(pg_catalog.bool_or(
          g.min_quantity > 0 AND (
            NOT g.active
            OR (
              SELECT COALESCE(pg_catalog.sum(LEAST(g.max_per_option, COALESCE(o.max_quantity, g.max_per_option))), 0)
              FROM public.catalog_modifier_options o
              WHERE o.tenant_id = pg.tenant_id AND o.group_id = g.id AND o.active
            ) < g.min_quantity
          )
        ), false) AS has_broken_required_group
      FROM public.catalog_product_groups cpg
      JOIN public.catalog_modifier_groups g
        ON g.tenant_id = cpg.tenant_id AND g.id = cpg.group_id
      WHERE pg.product_kind = 'simple' AND cpg.tenant_id = pg.tenant_id AND cpg.product_id = pg.id
    ) smod ON true
    LEFT JOIN LATERAL (
      WITH active_state AS (
        SELECT CASE WHEN COALESCE(pg.pizza_published_version, 0) > 0 THEN 'published' ELSE 'draft' END AS st
      ),
      psizes AS (
        SELECT s.id, s.modifier_product_id
        FROM public.catalog_pizza_sizes s, active_state a
        WHERE pg.product_kind = 'pizza'
          AND s.tenant_id = pg.tenant_id
          AND s.product_id = pg.id
          AND s.state = a.st
      ),
      pflavors AS (
        SELECT
          sf.flavor_id,
          COALESCE(
            (
              SELECT (pr->>'priceCents')::integer
              FROM pg_catalog.jsonb_array_elements(COALESCE(pg.pizza_store_config->'prices', '[]'::jsonb)) pr
              WHERE pr->>'sizeId' = sf.size_id::text
                AND pr->>'flavorId' = sf.flavor_id::text
              LIMIT 1
            ),
            sf.price_cents
          ) AS price_cents,
          pf.active
        FROM public.catalog_pizza_size_flavors sf
        JOIN public.catalog_pizza_flavors pf
          ON pf.tenant_id = sf.tenant_id AND pf.id = sf.flavor_id
        CROSS JOIN active_state a
        WHERE pg.product_kind = 'pizza'
          AND sf.tenant_id = pg.tenant_id
          AND sf.product_id = pg.id
          AND sf.state = a.st
      ),
      pgroups AS (
        SELECT DISTINCT sg.group_id
        FROM public.catalog_pizza_size_groups sg, active_state a
        WHERE pg.product_kind = 'pizza'
          AND sg.tenant_id = pg.tenant_id
          AND sg.product_id = pg.id
          AND sg.state = a.st
        UNION
        SELECT DISTINCT cpg.group_id
        FROM psizes ps
        JOIN public.catalog_product_groups cpg
          ON cpg.tenant_id = pg.tenant_id AND cpg.product_id = ps.modifier_product_id
        WHERE ps.modifier_product_id IS NOT NULL
      )
      SELECT
        (SELECT pg_catalog.count(*) FROM psizes)::integer AS sizes_count,
        (SELECT pg_catalog.count(DISTINCT flavor_id) FROM pflavors)::integer AS flavors_count,
        (SELECT pg_catalog.count(DISTINCT flavor_id) FROM pflavors WHERE active)::integer AS active_flavors_count,
        (SELECT pg_catalog.min(price_cents) FROM pflavors) AS configured_min_cents,
        (SELECT pg_catalog.max(price_cents) FROM pflavors) AS configured_max_cents,
        (SELECT pg_catalog.count(*) FROM pgroups)::integer AS modifier_groups_count,
        COALESCE((
          SELECT pg_catalog.bool_or(
            g.min_quantity > 0 AND (
              NOT g.active
              OR (
                SELECT COALESCE(pg_catalog.sum(LEAST(g.max_per_option, COALESCE(o.max_quantity, g.max_per_option))), 0)
                FROM public.catalog_modifier_options o
                WHERE o.tenant_id = pg.tenant_id AND o.group_id = g.id AND o.active
              ) < g.min_quantity
            )
          )
          FROM pgroups pgx
          JOIN public.catalog_modifier_groups g
            ON g.tenant_id = pg.tenant_id AND g.id = pgx.group_id
        ), false) AS has_broken_required_group
    ) pmeta ON (pg.product_kind = 'pizza')
    LEFT JOIN LATERAL (
      SELECT
        pg_catalog.count(*)::integer AS groups_count,
        pg_catalog.string_agg(cg.name, ' + ' ORDER BY cg.position, cg.id) AS summary_text
      FROM public.catalog_combo_groups cg
      WHERE pg.product_kind = 'combo'
        AND cg.tenant_id = pg.tenant_id
        AND cg.combo_product_id = pg.id
    ) cmeta ON (pg.product_kind = 'combo')
  )
  SELECT jsonb_build_object(
    'items', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(enriched)
        ORDER BY category_position ASC, category_name ASC, category_id ASC, position ASC, name ASC, id ASC
      )
      FROM enriched
    ), '[]'::jsonb),
    'total', (SELECT pg_catalog.count(*) FROM with_cat)::integer,
    'limit', v_limit,
    'offset', v_offset
  )
  INTO v_result;

  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.catalog_unified_search(uuid, uuid, uuid, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_unified_search(uuid, uuid, uuid, text, text, text, text, integer, integer) TO service_role;

COMMIT;
