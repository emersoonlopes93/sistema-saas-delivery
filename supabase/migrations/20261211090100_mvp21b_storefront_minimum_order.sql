-- Enforce the storefront minimum after authoritative pricing, inside the order
-- transaction. The lock serializes a concurrent change to the store settings.
CREATE OR REPLACE FUNCTION public.enforce_storefront_minimum_order()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_minimum numeric;
  v_commercial_discount integer := 0;
BEGIN
  IF NEW.source <> 'storefront' THEN RETURN NEW; END IF;

  SELECT COALESCE((s.settings->>'minOrderAmount')::numeric, 0)
    INTO STRICT v_minimum
    FROM public.stores s
   WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.store_id
   FOR SHARE;

  IF v_minimum < 0 OR v_minimum > 1000000 OR v_minimum * 100 <> trunc(v_minimum * 100) THEN
    RAISE EXCEPTION 'invalid_minimum_order_configuration' USING ERRCODE = 'P0001';
  END IF;

  -- Cashback and points consume account value and must not reduce the base.
  IF NEW.promotion_snapshot->>'type' = 'coupon' THEN
    v_commercial_discount := COALESCE(NEW.discount_cents, 0);
  END IF;
  IF GREATEST(0, NEW.subtotal_cents - v_commercial_discount) < v_minimum * 100 THEN
    RAISE EXCEPTION 'store_minimum_order_not_met' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_storefront_minimum_order() FROM PUBLIC;
DROP TRIGGER IF EXISTS enforce_storefront_minimum_order ON public.orders;
CREATE TRIGGER enforce_storefront_minimum_order
BEFORE INSERT ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.enforce_storefront_minimum_order();
