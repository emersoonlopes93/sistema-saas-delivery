-- Administrative outbox. Objects are deleted only via Storage API, never SQL.
CREATE TABLE public.catalog_image_cleanup (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  object_path text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX catalog_image_cleanup_due_idx ON public.catalog_image_cleanup(tenant_id, state, next_attempt_at);
ALTER TABLE public.catalog_image_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_image_cleanup FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.catalog_image_cleanup TO service_role;

CREATE FUNCTION public.enqueue_replaced_catalog_image() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.image_path IS NOT NULL AND OLD.image_path IS DISTINCT FROM NEW.image_path THEN
    INSERT INTO public.catalog_image_cleanup(tenant_id, object_path, state, attempts, next_attempt_at, updated_at)
    VALUES (OLD.tenant_id, OLD.image_path, 'pending', 0, now(), now())
    ON CONFLICT (object_path) DO UPDATE SET state = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL, updated_at = now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_replaced_catalog_image() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER catalog_image_cleanup_enqueue AFTER UPDATE OF image_path ON public.catalog_products
FOR EACH ROW EXECUTE FUNCTION public.enqueue_replaced_catalog_image();
