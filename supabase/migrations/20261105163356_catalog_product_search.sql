CREATE INDEX catalog_store_variants_available_product_idx
  ON public.catalog_store_variants (tenant_id, store_id, product_id, variant_id) WHERE available;

-- Invoker-only helper for the guarded API. No access for Data API roles.
CREATE FUNCTION public.catalog_search_products(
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
  )
  SELECT pg_catalog.jsonb_build_object('items', COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(page) ORDER BY position, id) FROM page), '[]'::jsonb), 'total', (SELECT pg_catalog.count(*) FROM filtered), 'limit', p_limit, 'offset', p_offset);
$$;
REVOKE ALL ON FUNCTION public.catalog_search_products(uuid, uuid, text, uuid, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_search_products(uuid, uuid, text, uuid, text, text, integer, integer) TO service_role;
