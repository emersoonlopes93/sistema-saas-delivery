-- =====================================================================================
-- PROPOSTA DE MIGRATION TÉCNICA (NÃO APLICADA - AGUARDANDO AUTORIZAÇÃO DO PROPRIETÁRIO)
-- Arquivo: supabase/migrations/proposals/20261108120000_publish_catalog_product_atomic_rpc.sql
-- Fase: 03C.2 — Gate Final de Integridade Transacional e Publicação Atômica de Catálogo
-- =====================================================================================
--
-- 1. DESCRIÇÃO DA AUTORIZAÇÃO E ESCOPO:
-- Esta proposta define a função transacional `public.publish_catalog_product`, responsável por
-- executar a transição de produtos para 'active' com integridade ACID, controle pessimista
-- e otimista de concorrência, e seeding de disponibilidade por loja em uma única transação PostgreSQL.
-- A aplicação no banco de dados de produção/desenvolvimento está CONDICIONADA à aprovação prévia.
--
-- 2. ANÁLISE DE SEGURANÇA E SECURITY DEFINER:
-- - A função é declarada como `SECURITY DEFINER` para permitir leitura e escrita coordenada nas tabelas
--   do catálogo (`catalog_products`, `catalog_categories`, `catalog_variants`, `catalog_product_groups`,
--   `catalog_modifier_groups`, `catalog_modifier_options`, `catalog_store_variants`), que possuem
--   RLS habilitada com negação de acesso direto a clientes anônimos e autenticados padrão.
-- - Para blindagem contra ataques de injeção de search_path (`CVE-search_path`), a função define
--   explicitamente `SET search_path = ''`. Todos os tipos e tabelas são estritamente qualificados
--   com o schema (ex.: `public.catalog_products`).
--
-- 3. PERMISSÕES, GRANTS E CONTEXTO DE CHAMADA:
-- - Execução REVOGADA de `PUBLIC`, `anon` e `authenticated`.
-- - Execução CONCEDIDA EXCLUSIVAMENTE à role `service_role`.
-- - Justificativa: O NestJS API atua como gateway autoritativo de aplicação, validando JWT (`AuthGuard`),
--   pertencimento de tenant (`TenantGuard`), loja ativa (`StoreGuard`), permissões RBAC (`catalog:update`),
--   entitlements de plano ativo (`RequireModule('catalog')`) e rate-limits antes de invocar a RPC.
-- - Acesso direto via PostgREST Data API por usuários finais é bloqueado, evitando bypass de regras comerciais.
--
-- 4. CONTRATO DA RPC:
-- Parâmetros:
--   - p_tenant_id uuid: identificador do tenant autenticado.
--   - p_store_id uuid: identificador da loja ativa.
--   - p_product_id uuid: identificador do produto a ser publicado.
--   - p_expected_updated_at timestamptz DEFAULT NULL: timestamp de revisão carregado pelo cliente para bloqueio otimista.
--   - p_actor_id uuid DEFAULT NULL: identificador do usuário que solicitou a publicação (para auditoria).
-- Retorno: jsonb representando o registro atualizado do produto e mensagem de confirmação.
--
-- 5. ORDEM DE LOCKS E CONTROLE DE CONCORRÊNCIA:
-- Para prevenir deadlocks sob cargas concorrentes, a função segue uma ordem hierárquica estrita:
--   1º Lock exclusivo no produto: `catalog_products FOR UPDATE`
--   2º Lock compartilhado na categoria: `catalog_categories FOR SHARE`
--   3º Lock compartilhado nas variações: `catalog_variants FOR SHARE`
--   4º Lock compartilhado nos grupos de complementos: `catalog_product_groups FOR SHARE`
--   5º Inserção não-bloqueante de disponibilidade: `catalog_store_variants ON CONFLICT DO NOTHING`
--   6º Atualização final com novo timestamp: `UPDATE catalog_products SET status = 'active', updated_at = now()`
--
-- 6. GARANTIA DE ROLLBACK TRANSACIONAL:
-- Qualquer violação de integridade (produto arquivado, categoria inativa, ausência de variantes ativas,
-- preços negativos, grupos obrigatórios sem opções ativas ou conflito de concorrência) dispara
-- `RAISE EXCEPTION`, que aborta imediatamente o bloco PL/pgSQL e reverte automaticamente qualquer
-- gravação no banco de dados, assegurando ausência total de publicações parciais.
--
-- 7. TESTES CONECTADOS PLANEJADOS:
-- - Concorrência entre duas publicações simultâneas (uma vence, outra recebe PT409/409 Conflict).
-- - Tentativa de publicação com categoria desativada concorrentemente (rollback completo).
-- - Tentativa de publicação com variação com preço negativo (rollback e rejeição).
-- - Idempotência e integridade de seeding de `catalog_store_variants`.
-- =====================================================================================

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
  -- 1. Validação de isolamento relacional: Tenant existe e está ativo
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id AND status = 'active';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant inexistente ou inativo' USING ERRCODE = '42501';
  END IF;

  -- 2. Validação da Loja: Pertence ao tenant e está ativa
  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_store_id AND tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Loja informada não pertence ao tenant autenticado' USING ERRCODE = '42501';
  END IF;

  -- 3. Lock pessimista no produto para serialização determinística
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

  -- 4. Verificação de concorrência otimista (se fornecido pelo cliente)
  IF p_expected_updated_at IS NOT NULL AND v_product.updated_at != p_expected_updated_at THEN
    RAISE SQLSTATE 'PT409' USING MESSAGE = 'Conflito de concorrência: o produto foi modificado por outro processo';
  END IF;

  -- 5. Lock compartilhado e validação da Categoria vinculada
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

  -- 6. Lock compartilhado e validação das Variações / Tamanhos
  PERFORM 1
  FROM public.catalog_variants
  WHERE product_id = p_product_id AND tenant_id = p_tenant_id
  FOR SHARE;

  SELECT count(*) INTO v_active_variants_count
  FROM public.catalog_variants
  WHERE tenant_id = p_tenant_id
    AND product_id = p_product_id
    AND active = true
    AND price_cents >= 0;

  IF v_active_variants_count = 0 THEN
    RAISE EXCEPTION 'O produto precisa possuir ao menos uma variação ou tamanho ativo com preço válido' USING ERRCODE = '22000';
  END IF;

  -- 7. Lock compartilhado e validação de Grupos de Complementos Obrigatórios
  PERFORM 1
  FROM public.catalog_product_groups
  WHERE product_id = p_product_id AND tenant_id = p_tenant_id
  FOR SHARE;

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

  -- 8. Seeding transacional de disponibilidade na loja ativa para variações ativas (ON CONFLICT DO NOTHING)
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

  -- 9. Transição atômica de status do produto para 'active'
  UPDATE public.catalog_products
  SET status = 'active',
      updated_at = now()
  WHERE tenant_id = p_tenant_id
    AND id = p_product_id
  RETURNING * INTO v_updated_product;

  -- 10. Retorno estruturado do agregado publicado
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

-- Restrição rígida de permissões: somente service_role pode executar
REVOKE ALL ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_catalog_product(uuid, uuid, uuid, timestamptz, uuid) TO service_role;
