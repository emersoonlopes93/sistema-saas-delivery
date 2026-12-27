-- Short & personalized digital menu links (additive, backwards-compatible)
-- Keeps internal tenant/store UUIDs and legacy slugs untouched.
-- Preserves historical slugs forever so old links and QR codes never break
-- and cannot be hijacked by other stores/tenants.

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS public_slug text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'stores_public_slug_format_check'
      AND conrelid = 'public.stores'::regclass
  ) THEN
    ALTER TABLE public.stores
      ADD CONSTRAINT stores_public_slug_format_check
      CHECK (
        public_slug IS NULL
        OR (
          char_length(public_slug) BETWEEN 3 AND 40
          AND public_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS stores_public_slug_uidx
  ON public.stores (public_slug)
  WHERE public_slug IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.store_public_slug_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_public_slug_history_slug_format_check CHECK (
    char_length(slug) BETWEEN 3 AND 40
    AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  CONSTRAINT store_public_slug_history_slug_key UNIQUE (slug)
);

CREATE INDEX IF NOT EXISTS store_public_slug_history_store_idx
  ON public.store_public_slug_history (store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS store_public_slug_history_tenant_idx
  ON public.store_public_slug_history (tenant_id);

ALTER TABLE public.store_public_slug_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.store_public_slug_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.store_public_slug_history TO service_role;

-- Canonical reserved slugs enforced in DB (mirrors packages/contracts/src/store-public-link.ts).
CREATE OR REPLACE FUNCTION public.is_reserved_public_slug(p_slug text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT lower(btrim(coalesce(p_slug, ''))) = ANY (ARRAY[
    'menu', 'order', 'orders', 'api', 'app', 'admin', 'platform',
    'auth', 'login', 'logout', 'signup', 'signin', 'register', 'cadastro',
    'entrar', 'onboarding', 'dashboard', 'settings', 'config', 'configuracoes',
    'catalog', 'catalogo', 'cardapio', 'store', 'stores', 'loja', 'lojas',
    'tenant', 'tenants', 'checkout', 'cart', 'carrinho', 'payment', 'payments',
    'pagamento', 'pagamentos', 'pix', 'webhook', 'webhooks', 'health', 'status',
    'metrics', 'docs', 'help', 'ajuda', 'support', 'suporte', 'privacy',
    'privacidade', 'terms', 'termos', 'about', 'sobre', 'contact', 'contato',
    'blog', 'pricing', 'planos', 'plans', 'static', 'assets', 'public', 'icons',
    'images', 'img', 'css', 'js', 'fonts', 'favicon', 'robots', 'sitemap',
    'manifest', 'sw', 'service-worker', 'pwa', 'pwa-icon', 'consumer',
    'customer', 'cliente', 'clientes', 'portal', 'account', 'conta', 'profile',
    'perfil', 'pedido', 'pedidos', 'mesa', 'mesas', 'qr', 'qrcode', 'delivery',
    'entregador', 'driver', 'drivers', 'pdv', 'pos', 'kds', 'finance',
    'financeiro', 'marketing', 'crm', 'loyalty', 'fidelidade', 'coupon',
    'coupons', 'cupom', 'cupons', 'inventory', 'estoque', 'staff', 'team',
    'equipe', 'employees', 'funcionarios', 'pedehub', 'www', 'mail', 'email',
    'ftp', 'cdn', 'dev', 'staging', 'prod', 'production', 'test', 'demo',
    'sandbox', 'null', 'undefined', 'true', 'false'
  ]::text[]);
$$;

-- Trigger guard: prevents direct updates to stores.public_slug from using a reserved word
-- or stealing another store's historical slug.
CREATE OR REPLACE FUNCTION public.guard_store_public_slug()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hist_store uuid;
BEGIN
  IF NEW.public_slug IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.public_slug <> lower(btrim(NEW.public_slug)) THEN
    RAISE EXCEPTION 'public_slug_invalid_format' USING ERRCODE = '22023';
  END IF;

  IF public.is_reserved_public_slug(NEW.public_slug) THEN
    RAISE EXCEPTION 'public_slug_reserved' USING ERRCODE = '22023';
  END IF;

  SELECT h.store_id
    INTO v_hist_store
    FROM public.store_public_slug_history h
   WHERE h.slug = NEW.public_slug;

  IF v_hist_store IS NOT NULL AND v_hist_store <> NEW.id THEN
    RAISE EXCEPTION 'public_slug_reserved_by_other_store' USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_guard_store_public_slug ON public.stores;
CREATE TRIGGER trg_guard_store_public_slug
  BEFORE INSERT OR UPDATE OF public_slug ON public.stores
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_store_public_slug();

-- Atomic claim / update RPC: serializes concurrent claims per slug via advisory transaction lock,
-- preserves the previous active slug in history forever, and allows a store to reclaim its own
-- historical slug while blocking other stores/tenants.
CREATE OR REPLACE FUNCTION public.claim_store_public_slug(
  p_tenant_id uuid,
  p_store_id uuid,
  p_new_slug text,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE(
  store_id uuid,
  tenant_id uuid,
  public_slug text,
  previous_slug text,
  updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_slug text;
  v_current_slug text;
  v_current_updated_at timestamptz;
  v_other_store uuid;
  v_hist_store uuid;
  v_updated_at timestamptz;
BEGIN
  v_slug := lower(btrim(coalesce(p_new_slug, '')));

  IF p_tenant_id IS NULL OR p_store_id IS NULL THEN
    RAISE EXCEPTION 'public_slug_invalid_scope' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_slug) < 3 OR char_length(v_slug) > 40 OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'public_slug_invalid_format' USING ERRCODE = '22023';
  END IF;

  IF public.is_reserved_public_slug(v_slug) THEN
    RAISE EXCEPTION 'public_slug_reserved' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent claims on the target slug and on this store row.
  PERFORM pg_advisory_xact_lock(hashtextextended('store-public-slug:' || v_slug, 0));

  SELECT s.public_slug, s.updated_at
    INTO v_current_slug, v_current_updated_at
    FROM public.stores s
   WHERE s.id = p_store_id
     AND s.tenant_id = p_tenant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'store_not_found' USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent no-op if the store already owns this exact active slug.
  IF v_current_slug = v_slug THEN
    RETURN QUERY
      SELECT p_store_id, p_tenant_id, v_current_slug, v_current_slug, v_current_updated_at;
    RETURN;
  END IF;

  -- Check active slug collision.
  SELECT s.id
    INTO v_other_store
    FROM public.stores s
   WHERE s.public_slug = v_slug
     AND s.id <> p_store_id;

  IF v_other_store IS NOT NULL THEN
    RAISE EXCEPTION 'public_slug_taken' USING ERRCODE = '23505';
  END IF;

  -- Check historical slug collision.
  SELECT h.store_id
    INTO v_hist_store
    FROM public.store_public_slug_history h
   WHERE h.slug = v_slug;

  IF v_hist_store IS NOT NULL AND v_hist_store <> p_store_id THEN
    RAISE EXCEPTION 'public_slug_reserved_by_other_store' USING ERRCODE = '23505';
  END IF;

  -- Also lock the previous slug if present to avoid races when swapping back and forth.
  IF v_current_slug IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('store-public-slug:' || v_current_slug, 0));
    INSERT INTO public.store_public_slug_history (slug, tenant_id, store_id, created_by)
    VALUES (v_current_slug, p_tenant_id, p_store_id, p_actor_user_id)
    ON CONFLICT (slug) DO NOTHING;
  END IF;

  -- If reclaiming one of this store's own historical slugs, remove it from history
  -- so it becomes the active canonical slug again (no self-loop).
  IF v_hist_store = p_store_id THEN
    DELETE FROM public.store_public_slug_history h
     WHERE h.slug = v_slug
       AND h.store_id = p_store_id;
  END IF;

  UPDATE public.stores s
     SET public_slug = v_slug
   WHERE s.id = p_store_id
     AND s.tenant_id = p_tenant_id
   RETURNING s.updated_at INTO v_updated_at;

  RETURN QUERY
    SELECT p_store_id, p_tenant_id, v_slug, v_current_slug, v_updated_at;
END $$;

-- Public resolution RPC: returns ONLY non-sensitive identifiers and statuses.
-- Statuses are returned so the API enforces active tenant + active store + entitlement
-- even when accessed via a historical alias.
CREATE OR REPLACE FUNCTION public.resolve_store_public_slug(p_slug text)
RETURNS TABLE(
  tenant_id uuid,
  tenant_slug text,
  tenant_status text,
  store_id uuid,
  store_slug text,
  store_status text,
  canonical_public_slug text,
  is_historical_alias boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_slug text;
BEGIN
  v_slug := lower(btrim(coalesce(p_slug, '')));
  IF char_length(v_slug) < 3 OR char_length(v_slug) > 40 OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT
      t.id,
      t.slug,
      t.status::text,
      s.id,
      s.slug,
      s.status::text,
      s.public_slug,
      false
    FROM public.stores s
    JOIN public.tenants t ON t.id = s.tenant_id
    WHERE s.public_slug = v_slug
    LIMIT 1;

  IF FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
    SELECT
      t.id,
      t.slug,
      t.status::text,
      s.id,
      s.slug,
      s.status::text,
      s.public_slug,
      true
    FROM public.store_public_slug_history h
    JOIN public.stores s ON s.id = h.store_id AND s.tenant_id = h.tenant_id
    JOIN public.tenants t ON t.id = h.tenant_id
    WHERE h.slug = v_slug
    LIMIT 1;
END $$;

REVOKE ALL ON FUNCTION public.is_reserved_public_slug(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_store_public_slug() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_store_public_slug(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_store_public_slug(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.is_reserved_public_slug(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_store_public_slug(uuid, uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_store_public_slug(text) TO service_role;
