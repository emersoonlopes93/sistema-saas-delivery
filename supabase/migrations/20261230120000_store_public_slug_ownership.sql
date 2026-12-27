-- Permanently reserve every canonical and historical short link.
-- Deleting a store (including a tenant cascade) must never release a printed QR code.
BEGIN;

LOCK TABLE public.stores, public.store_public_slug_history IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS public.store_public_slug_reservations (
  slug text PRIMARY KEY CHECK (
    char_length(slug) BETWEEN 3 AND 40 AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  ),
  owner_store_id uuid REFERENCES public.stores(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS store_public_slug_reservations_owner_idx
  ON public.store_public_slug_reservations(owner_store_id);
ALTER TABLE public.store_public_slug_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.store_public_slug_reservations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.store_public_slug_reservations TO service_role;
-- History is written exclusively by the security-definer claim/registration functions.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.store_public_slug_history FROM service_role;

INSERT INTO public.store_public_slug_reservations(slug, owner_store_id)
SELECT public_slug, id FROM public.stores WHERE public_slug IS NOT NULL
UNION
SELECT slug, store_id FROM public.store_public_slug_history
ON CONFLICT (slug) DO NOTHING;

-- Fail closed on inconsistent ownership instead of silently transferring a link.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT public_slug AS slug, id AS store_id FROM public.stores WHERE public_slug IS NOT NULL
      UNION ALL
      SELECT slug, store_id FROM public.store_public_slug_history
    ) s LEFT JOIN public.store_public_slug_reservations r ON r.slug = s.slug
    WHERE r.owner_store_id IS DISTINCT FROM s.store_id
  ) THEN
    RAISE EXCEPTION 'public_slug_reservation_backfill_conflict';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.allocate_store_public_slug(p_base text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base text;
  v_candidate text;
  v_suffix text;
  v_attempt integer;
BEGIN
  v_base := btrim(regexp_replace(lower(coalesce(p_base, '')), '[^a-z0-9]+', '-', 'g'), '-');
  v_base := rtrim(left(v_base, 40), '-');
  IF char_length(v_base) < 3 OR public.is_reserved_public_slug(v_base) THEN
    v_base := 'loja' || CASE WHEN v_base = '' THEN '' ELSE '-' || v_base END;
  END IF;
  v_base := rtrim(left(v_base, 40), '-');

  FOR v_attempt IN 1..40 LOOP
    v_suffix := CASE WHEN v_attempt = 1 THEN ''
      WHEN v_attempt <= 20 THEN '-' || v_attempt::text
      ELSE '-' || replace(gen_random_uuid()::text, '-', '') END;
    v_candidate := rtrim(left(v_base, 40 - char_length(v_suffix)), '-') || v_suffix;
    IF public.is_reserved_public_slug(v_candidate) THEN CONTINUE; END IF;

    -- Share the exact lock namespace used by claim_store_public_slug.
    -- Try rather than wait: a concurrent reservation can use the next candidate.
    IF NOT pg_try_advisory_xact_lock(hashtextextended('store-public-slug:' || v_candidate, 0)) THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE public_slug = v_candidate)
      AND NOT EXISTS (SELECT 1 FROM public.store_public_slug_history WHERE slug = v_candidate)
      AND NOT EXISTS (SELECT 1 FROM public.store_public_slug_reservations WHERE slug = v_candidate) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;

  -- Roll back the creation instead of allowing a new store without a short link.
  RAISE EXCEPTION 'public_slug_allocation_failed' USING ERRCODE = 'PT409';
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_store_public_slug(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_store_public_slug()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hist_store uuid;
  v_owner_store uuid;
  v_tenant_slug text;
  v_base text;
BEGIN
  -- Merchant users must use the authorized claim API to change a short link.
  IF TG_OP = 'UPDATE' AND NEW.public_slug IS DISTINCT FROM OLD.public_slug
    AND (current_setting('role', true) IN ('anon', 'authenticated')
      OR session_user IN ('anon', 'authenticated')) THEN
    RAISE EXCEPTION 'public_slug_change_requires_claim' USING ERRCODE = '42501';
  END IF;

  IF NEW.public_slug IS NULL THEN
    IF TG_OP = 'INSERT' THEN
      SELECT slug INTO v_tenant_slug FROM public.tenants WHERE id = NEW.tenant_id;
      v_base := coalesce(v_tenant_slug, NEW.slug);
      IF EXISTS (SELECT 1 FROM public.stores WHERE tenant_id = NEW.tenant_id)
        AND NEW.slug <> v_base THEN
        v_base := v_base || '-' || NEW.slug;
      END IF;
      NEW.public_slug := public.allocate_store_public_slug(v_base);
    ELSIF OLD.public_slug IS NOT NULL THEN
      RAISE EXCEPTION 'public_slug_required' USING ERRCODE = '22023';
    ELSE
      -- Legacy rows remain valid; never rewrite them implicitly.
      RETURN NEW;
    END IF;
  END IF;

  IF NEW.public_slug <> lower(btrim(NEW.public_slug)) THEN
    RAISE EXCEPTION 'public_slug_invalid_format' USING ERRCODE = '22023';
  END IF;

  IF public.is_reserved_public_slug(NEW.public_slug) THEN
    RAISE EXCEPTION 'public_slug_reserved' USING ERRCODE = '22023';
  END IF;

  -- Serialize direct writes with claims and automatic allocation.
  PERFORM pg_advisory_xact_lock(hashtextextended('store-public-slug:' || NEW.public_slug, 0));

  SELECT r.owner_store_id INTO v_owner_store
    FROM public.store_public_slug_reservations r WHERE r.slug = NEW.public_slug;
  IF FOUND AND v_owner_store IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'public_slug_reserved_by_other_store' USING ERRCODE = '23505';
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

REVOKE ALL ON FUNCTION public.guard_store_public_slug() FROM PUBLIC, anon, authenticated;

-- Only register successful writes; a skipped INSERT must not consume a slug.
CREATE OR REPLACE FUNCTION public.register_store_public_slug()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.public_slug IS NULL THEN RETURN NEW; END IF;

  INSERT INTO public.store_public_slug_reservations(slug, owner_store_id)
  VALUES (NEW.public_slug, NEW.id) ON CONFLICT (slug) DO NOTHING;
  IF NOT EXISTS (
    SELECT 1 FROM public.store_public_slug_reservations
    WHERE slug = NEW.public_slug AND owner_store_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'public_slug_reserved_by_other_store' USING ERRCODE = '23505';
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.public_slug IS DISTINCT FROM NEW.public_slug THEN
    -- The claim RPC has already recorded the actor, if applicable.
    IF OLD.public_slug IS NOT NULL THEN
      INSERT INTO public.store_public_slug_history(slug, tenant_id, store_id)
      VALUES (OLD.public_slug, OLD.tenant_id, OLD.id) ON CONFLICT (slug) DO NOTHING;
    END IF;
    DELETE FROM public.store_public_slug_history h
    WHERE h.slug = NEW.public_slug AND h.store_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION public.register_store_public_slug() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_register_store_public_slug ON public.stores;
CREATE TRIGGER trg_register_store_public_slug
  AFTER INSERT OR UPDATE OF public_slug ON public.stores
  FOR EACH ROW EXECUTE FUNCTION public.register_store_public_slug();

-- Only resolve URLs whose permanent reservation still belongs to this store.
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
    JOIN public.store_public_slug_reservations r ON r.slug = v_slug AND r.owner_store_id = s.id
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
    JOIN public.store_public_slug_reservations r ON r.slug = v_slug AND r.owner_store_id = s.id
    WHERE h.slug = v_slug
    LIMIT 1;
END $$;

COMMIT;
