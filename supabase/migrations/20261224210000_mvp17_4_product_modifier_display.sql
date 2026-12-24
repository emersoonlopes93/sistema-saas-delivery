-- ============================================================================
-- Migration #88 — MVP-17.4.1: Título e orientação personalizados por produto
-- ============================================================================
-- Permite que o mesmo grupo compartilhado (ex.: "Complementos para açaí")
-- exiba um título/orientação diferente em cada produto (ex.: "Escolha até 3 grátis"
-- no copo 330 ml e "Escolha até 5 grátis" no copo 550 ml), preservando NULL
-- como herança do nome/descrição padrão da lista compartilhada.
-- ============================================================================

ALTER TABLE public.catalog_product_groups
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS display_description text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'catalog_product_groups_display_name_len'
  ) THEN
    ALTER TABLE public.catalog_product_groups
      ADD CONSTRAINT catalog_product_groups_display_name_len
      CHECK (display_name IS NULL OR (char_length(btrim(display_name)) BETWEEN 2 AND 120));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'catalog_product_groups_display_description_len'
  ) THEN
    ALTER TABLE public.catalog_product_groups
      ADD CONSTRAINT catalog_product_groups_display_description_len
      CHECK (display_description IS NULL OR char_length(display_description) <= 1000);
  END IF;
END $$;

-- Atualizar catalog_duplicate_product para preservar display_name e display_description
CREATE OR REPLACE FUNCTION public.catalog_duplicate_product(
  p_tenant_id uuid,
  p_source_product_id uuid,
  p_actor_id uuid,
  p_request_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing uuid;
  v_src record;
  v_new_id uuid;
  v_base text;
  v_candidate text;
  v_suffix int := 1;
  v_var record;
  v_new_var_id uuid;
BEGIN
  SELECT duplicated_product_id INTO v_existing
  FROM public.catalog_product_duplications
  WHERE tenant_id = p_tenant_id AND request_id = p_request_id;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  SELECT * INTO v_src
  FROM public.catalog_products
  WHERE tenant_id = p_tenant_id AND id = p_source_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produto de origem não encontrado';
  END IF;

  v_base := left(v_src.name, 108) || ' (cópia)';
  v_candidate := v_base;
  WHILE EXISTS (
    SELECT 1 FROM public.catalog_products
    WHERE tenant_id = p_tenant_id AND lower(name) = lower(v_candidate)
  ) LOOP
    v_suffix := v_suffix + 1;
    v_candidate := left(v_src.name, 102) || ' (cópia ' || v_suffix || ')';
  END LOOP;

  INSERT INTO public.catalog_products (
    tenant_id, category_id, name, description, status, position, product_kind, sales_mode
  ) VALUES (
    p_tenant_id, v_src.category_id, v_candidate, v_src.description, 'draft',
    v_src.position + 1, v_src.product_kind, v_src.sales_mode
  ) RETURNING id INTO v_new_id;

  FOR v_var IN
    SELECT * FROM public.catalog_product_variants
    WHERE tenant_id = p_tenant_id AND product_id = p_source_product_id
    ORDER BY position, created_at
  LOOP
    INSERT INTO public.catalog_product_variants (
      tenant_id, product_id, name, sku, price_cents, active, position
    ) VALUES (
      p_tenant_id, v_new_id, v_var.name, NULL, v_var.price_cents, v_var.active, v_var.position
    ) RETURNING id INTO v_new_var_id;

    INSERT INTO public.catalog_store_variants (
      tenant_id, store_id, variant_id, available, price_override_cents
    )
    SELECT tenant_id, store_id, v_new_var_id, available, price_override_cents
    FROM public.catalog_store_variants
    WHERE tenant_id = p_tenant_id AND variant_id = v_var.id;
  END LOOP;

  INSERT INTO public.catalog_product_groups (
    tenant_id, product_id, group_id, position,
    min_quantity, max_quantity, free_quantity, max_per_option, active,
    display_name, display_description
  )
  SELECT
    tenant_id, v_new_id, group_id, position,
    min_quantity, max_quantity, free_quantity, max_per_option, active,
    display_name, display_description
  FROM public.catalog_product_groups
  WHERE tenant_id = p_tenant_id AND product_id = p_source_product_id;

  INSERT INTO public.catalog_product_group_options (
    tenant_id, product_id, group_id, option_id, price_cents, max_quantity, active, position
  )
  SELECT tenant_id, v_new_id, group_id, option_id, price_cents, max_quantity, active, position
  FROM public.catalog_product_group_options
  WHERE tenant_id = p_tenant_id AND product_id = p_source_product_id;

  INSERT INTO public.catalog_product_labels (tenant_id, product_id, label_id)
  SELECT tenant_id, v_new_id, label_id
  FROM public.catalog_product_labels
  WHERE tenant_id = p_tenant_id AND product_id = p_source_product_id;

  INSERT INTO public.catalog_product_duplications (
    tenant_id, request_id, source_product_id, duplicated_product_id, created_by
  ) VALUES (
    p_tenant_id, p_request_id, p_source_product_id, v_new_id, p_actor_id
  );

  INSERT INTO public.audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, payload)
  VALUES (
    p_tenant_id, p_actor_id, 'catalog.product.duplicate', 'catalog_product', v_new_id,
    jsonb_build_object('source_product_id', p_source_product_id, 'request_id', p_request_id)
  );

  RETURN v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.catalog_duplicate_product(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_duplicate_product(uuid, uuid, uuid, uuid) TO service_role;
