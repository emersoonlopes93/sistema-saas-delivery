-- Existing stores are backfilled and all stores created after checkout is enabled
-- receive an explicit safe default configuration.
INSERT INTO public.store_order_settings (tenant_id, store_id)
SELECT tenant_id, id FROM public.stores
ON CONFLICT (tenant_id, store_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.provision_store_order_settings()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.store_order_settings (tenant_id, store_id)
  VALUES (NEW.tenant_id, NEW.id)
  ON CONFLICT (tenant_id, store_id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.provision_store_order_settings() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER provision_store_order_settings_after_insert
AFTER INSERT ON public.stores
FOR EACH ROW EXECUTE FUNCTION public.provision_store_order_settings();
