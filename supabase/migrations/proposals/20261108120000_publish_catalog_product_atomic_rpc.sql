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
-- A aplicação no banco de dados de produção/desenvolvimento está ESTRITAMENTE CONDICIONADA à aprovação prévia.
--
-- 2. ANÁLISE DE SEGURANÇA E SECURITY DEFINER:
-- - Posicionamento de Schema (public vs schema privado):
--   No ecossistema Supabase, funções acessíveis via RPC HTTP através do PostgREST precisam residir
--   em schemas expostos (por padrão, 'public'). O controle de acesso é realizado via permissões SQL (GRANT/REVOKE).
-- - Para blindagem rigorosa contra chamadas não autorizadas:
--   Execução REVOGADA de `PUBLIC`, `anon` e `authenticated`.
--   Execução CONCEDIDA EXCLUSIVAMENTE à role `service_role`.
--   Desta forma, usuários anônimos e clientes autenticados comuns recebem 401/403/404 se tentarem
--   invocar a RPC diretamente pela Data API do Supabase. Apenas a API backend NestJS pode executá-la.
-- - Para blindagem contra ataques de injeção de search_path (`CVE-search_path`), a função define
--   explicitamente `SET search_path = ''`. Todos os tipos, tabelas e funções são estritamente qualificados
--   com o schema (ex.: `public.catalog_products`).
--
-- 3. SIGNIFICADO DO PARÂMETRO p_actor_id:
-- - NÃO UTILIZADO NESTA FASE: o corpo da função não lê `p_actor_id` e o backend NÃO o envia
--   (permanece NULL pelo DEFAULT). Reservado para auditoria futura; quando adotado, deverá ser
--   preenchido exclusivamente a partir do usuário autenticado no backend.
-- - Jamais é prova de identidade ou autorização: a execução ocorre sob `service_role` e toda
--   autorização RBAC/tenant/loja é garantida pelo NestJS antes da chamada.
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
-- 5. ORDEM DE LOCKS E ANÁLISE DE CONCORRÊNCIA / DEADLOCKS:
-- Para serialização determinística, a função segue uma ordem hierárquica estrita de aquisição de locks:
--   1º Lock exclusivo no produto: `catalog_products FOR UPDATE`
--   2º Lock compartilhado na categoria: `catalog_categories FOR SHARE`
--   3º Locks compartilhados nas variações: `catalog_variants FOR SHARE ORDER BY id ASC`
--   4º Locks compartilhados nas associações de grupos: `catalog_product_groups FOR SHARE ORDER BY group_id ASC`
--   5º Locks compartilhados nos grupos de complementos vinculados: `catalog_modifier_groups FOR SHARE ORDER BY id ASC`
--   6º Locks compartilhados nas opções de complementos ativas: `catalog_modifier_options FOR SHARE ORDER BY id ASC`
--   7º Inserção não-bloqueante de disponibilidade: `catalog_store_variants ON CONFLICT DO NOTHING`
--   8º Atualização atômica final: `UPDATE catalog_products SET status = 'active', updated_at = now()`
--
-- NOTA ARQUITETURAL SOBRE DEADLOCKS:
-- A ordenação acima previne deadlocks entre múltiplas execuções concorrentes desta própria RPC.
-- No entanto, como outros fluxos de escrita do catálogo (ex.: PUT /catalog/variants/:id) não adquirem
-- bloqueios nessa ordem global coordenada, concorrência simultânea entre uma publicação e a edição
-- direta de variantes pode resultar em deadlock transitório (`40P01`) ou falha de serialização (`40001`).
-- Para mitigar isso, o backend NestJS repete a chamada somente para `40P01`/`40001` (até 3 tentativas,
-- backoff linear de 50 ms e 100 ms, sem jitter) e traduz falhas persistentes para HTTP 409 ConflictException.
-- O backend também exige que o retorno contenha id/tenant_id do produto e status = 'active'; qualquer
-- resposta vazia ou incompatível é tratada como publicação NÃO confirmada (sem fallback).
--
-- 6. REGRAS COMERCIAIS E COERÊNCIA COM STOREFRONT / CHECKOUT:
-- A função valida rigorosamente o agregado antes de marcar como ativo:
--   - Loja vinculada deve pertencer ao tenant e possuir status = 'active'.
--   - Categoria vinculada deve pertencer ao tenant e possuir active = true.
--   - Ao menos uma variação ou tamanho ativo com preço válido (price_cents >= 0).
--   - Nenhuma variação ativa com preço negativo ou nulo.
--   - Grupos de complementos associados devem estar ativos (active = true).
--   - Limites de quantidade consistentes (min_quantity <= max_quantity, free_quantity <= max_quantity, max_per_option <= max_quantity).
--   - Se min_quantity > 0, o grupo deve possuir opções ativas suficientes cuja capacidade máxima
--     de seleção somada seja >= min_quantity (evitando bloqueio insuperável no checkout).
--   - Opções ativas devem possuir preços válidos (price_cents >= 0).
--   - Seeding de disponibilidade na loja ativa garantido via catalog_store_variants.
--
-- 7. GARANTIA DE ROLLBACK TRANSACIONAL:
-- Qualquer violação das regras comerciais ou conflito de concorrência dispara `RAISE EXCEPTION`,
-- que aborta imediatamente o bloco PL/pgSQL e reverte de forma atômica toda modificação relacional.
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

  IF v_store.status != 'active' THEN
    RAISE EXCEPTION 'A loja informada não está ativa para publicação de produtos' USING ERRCODE = '22000';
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

  -- 6. Lock compartilhado determinístico nas Variações / Tamanhos (ORDER BY id ASC)
  PERFORM 1
  FROM (
    SELECT id
    FROM public.catalog_variants
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id
    ORDER BY id ASC
    FOR SHARE
  ) v;

  -- Validação de Variações ativas e preços válidos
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

  -- 7. Locks compartilhados determinísticos nas Associações de Grupos (ORDER BY group_id ASC)
  PERFORM 1
  FROM (
    SELECT group_id
    FROM public.catalog_product_groups
    WHERE product_id = p_product_id AND tenant_id = p_tenant_id
    ORDER BY group_id ASC
    FOR SHARE
  ) pg;

  -- Locks compartilhados nos grupos de complementos vinculados (ORDER BY id ASC)
  PERFORM 1
  FROM (
    SELECT g.id
    FROM public.catalog_modifier_groups g
    JOIN public.catalog_product_groups pg ON pg.group_id = g.id AND pg.tenant_id = p_tenant_id
    WHERE pg.product_id = p_product_id AND g.tenant_id = p_tenant_id
    ORDER BY g.id ASC
    FOR SHARE
  ) mg;

  -- Locks compartilhados nas opções dos complementos vinculados (ORDER BY id ASC)
  PERFORM 1
  FROM (
    SELECT o.id
    FROM public.catalog_modifier_options o
    JOIN public.catalog_product_groups pg ON pg.group_id = o.group_id AND pg.tenant_id = p_tenant_id
    WHERE pg.product_id = p_product_id AND o.tenant_id = p_tenant_id
    ORDER BY o.id ASC
    FOR SHARE
  ) mo;

  -- 8. Validação de Regras Comerciais dos Grupos de Complementos
  -- 8A. Grupos inativos
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND g.active = false
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" associado está inativo', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8B. Consistência de limites do grupo
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND (g.min_quantity > g.max_quantity OR g.free_quantity > g.max_quantity OR g.max_per_option > g.max_quantity)
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" possui limites de quantidade inconsistentes', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8C. Grupos obrigatórios (min_quantity > 0) com capacidade de seleção insuficiente
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND g.min_quantity > 0
    AND (
      SELECT COALESCE(SUM(LEAST(g.max_per_option, COALESCE(o.max_quantity, g.max_per_option))), 0)
      FROM public.catalog_modifier_options o
      WHERE o.tenant_id = p_tenant_id AND o.group_id = g.id AND o.active = true AND o.price_cents >= 0
    ) < g.min_quantity
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo obrigatório "%" não possui opções ativas suficientes para atender à quantidade mínima exigida no checkout', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 8D. Opções ativas com preços negativos ou inválidos
  SELECT g.name INTO v_invalid_group_name
  FROM public.catalog_product_groups pg
  JOIN public.catalog_modifier_groups g ON g.id = pg.group_id AND g.tenant_id = p_tenant_id
  JOIN public.catalog_modifier_options o ON o.group_id = g.id AND o.tenant_id = p_tenant_id
  WHERE pg.tenant_id = p_tenant_id
    AND pg.product_id = p_product_id
    AND o.active = true
    AND (o.price_cents IS NULL OR o.price_cents < 0)
  LIMIT 1;

  IF v_invalid_group_name IS NOT NULL THEN
    RAISE EXCEPTION 'O grupo de complementos "%" possui opções ativas com preço inválido', v_invalid_group_name USING ERRCODE = '22000';
  END IF;

  -- 9. Seeding transacional de disponibilidade na loja ativa para variações ativas (ON CONFLICT DO NOTHING)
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

  -- 10. Transição atômica de status do produto para 'active'
  UPDATE public.catalog_products
  SET status = 'active',
      updated_at = now()
  WHERE tenant_id = p_tenant_id
    AND id = p_product_id
  RETURNING * INTO v_updated_product;

  -- 11. Retorno estruturado do agregado publicado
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
