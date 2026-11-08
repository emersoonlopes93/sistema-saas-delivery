-- PROPOSTA DE MIGRATION (NÃO APLICADA - AGUARDANDO AUTORIZAÇÃO)
-- Arquivo: supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql
-- Objetivo: Garantir publicação verdadeiramente atômica e transacional do agregado de produto no PostgreSQL,
-- com bloqueio pessimista (FOR UPDATE), validação de prontidão em SQL, garantia de isolamento multi-tenant
-- e rollback automático em qualquer falha de integridade ou conflito de concorrência.

CREATE OR REPLACE FUNCTION public.publish_catalog_product(
  p_tenant_id uuid,
  p_store_id uuid,
  p_product_id uuid,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product RECORD;
  v_category RECORD;
  v_active_variants_count integer;
  v_invalid_group_name text;
  v_updated_product RECORD;
BEGIN
  -- 1. Verificação de autorização e isolamento de tenant
  IF NOT public.is_tenant_member(p_tenant_id) THEN
    RAISE EXCEPTION 'Acesso negado para o tenant informado' USING ERRCODE = '42501';
  END IF;

  -- 2. Bloqueio pessimista para serialização de concorrência
  SELECT * INTO v_product
  FROM public.catalog_products
  WHERE tenant_id = p_tenant_id AND id = p_product_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Produto não encontrado' USING ERRCODE = 'P0002';
  END IF;

  IF v_product.status = 'archived' THEN
    RAISE EXCEPTION 'Produtos arquivados não podem ser publicados' USING ERRCODE = '22000';
  END IF;

  -- 3. Verificação de controle de concorrência otimista (se fornecido pelo cliente)
  IF p_expected_updated_at IS NOT NULL AND v_product.updated_at != p_expected_updated_at THEN
    RAISE EXCEPTION 'Conflito de concorrência: o produto foi modificado por outro processo' USING ERRCODE = '40001';
  END IF;

  -- 4. Validação da categoria (deve existir e estar ativa)
  SELECT * INTO v_category
  FROM public.catalog_categories
  WHERE tenant_id = p_tenant_id AND id = v_product.category_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Categoria vinculada não encontrada' USING ERRCODE = '23503';
  END IF;

  IF NOT v_category.active THEN
    RAISE EXCEPTION 'A categoria vinculada "%" está inativa', v_category.name USING ERRCODE = '22000';
  END IF;

  -- 5. Validação de variações / tamanhos
  SELECT count(*) INTO v_active_variants_count
  FROM public.catalog_variants
  WHERE tenant_id = p_tenant_id
    AND product_id = p_product_id
    AND active = true
    AND price_cents >= 0;

  IF v_active_variants_count = 0 THEN
    RAISE EXCEPTION 'O produto precisa possuir ao menos uma variação ou tamanho ativo com preço válido' USING ERRCODE = '22000';
  END IF;

  -- 6. Validação de grupos de complementos obrigatórios
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND (
      g.active = false
      OR (
        g.min_quantity > 0
        AND NOT EXISTS (
          SELECT 1 FROM public.catalog_modifier_options o
          WHERE o.tenant_id = p_tenant_id
            AND o.group_id = g.id
            AND o.active = true
        )
      )
    )
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" associado está inativo ou não possui opções ativas', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 7. Inicialização de disponibilidade por loja para variações ativas (se ainda não existirem)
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

  -- 8. Transição atômica de status do produto para 'active'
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

REVOKE ALL ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz) TO authenticated, service_role;

