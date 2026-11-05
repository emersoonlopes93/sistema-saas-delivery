-- Preserve the existing invoker-only interface; enrich only the requested page.
CREATE OR REPLACE FUNCTION public.catalog_search_products(
  p_tenant_id uuid, p_store_id uuid, p_status text, p_category_id uuid,
  p_search text, p_availability text, p_limit integer, p_offset integer
) RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH filtered AS MATERIALIZED (
    SELECT p.* FROM public.catalog_products p
    WHERE p.tenant_id = p_tenant_id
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
  ), enriched AS (
    SELECT page.*, category.name AS category_name,
      prices.min_price_cents, prices.max_price_cents, COALESCE(prices.available, false) AS available_in_store
    FROM page
    JOIN public.catalog_categories category ON category.tenant_id = page.tenant_id AND category.id = page.category_id
    LEFT JOIN LATERAL (
      SELECT min(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS min_price_cents,
        max(COALESCE(sv.price_override_cents, v.price_cents)) FILTER (WHERE v.active) AS max_price_cents,
        bool_or(v.active AND COALESCE(sv.available, false)) AS available
      FROM public.catalog_variants v
      LEFT JOIN public.catalog_store_variants sv ON sv.tenant_id = v.tenant_id AND sv.product_id = v.product_id AND sv.variant_id = v.id AND sv.store_id = p_store_id
      WHERE v.tenant_id = page.tenant_id AND v.product_id = page.id
    ) prices ON true
  )
  SELECT pg_catalog.jsonb_build_object('items', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(enriched) ORDER BY position, id) FROM enriched), '[]'::jsonb), 'total', (SELECT pg_catalog.count(*) FROM filtered), 'limit', p_limit, 'offset', p_offset);
$$;
