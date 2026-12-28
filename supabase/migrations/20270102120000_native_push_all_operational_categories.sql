-- Migration aditiva pós-MVP-27A.1 (20261231120000):
-- Alinha a CHECK constraint de categorias de native_push_devices com todos os 18 eventos
-- canônicos de operational_notifications (evita falha 23514 no registro do PedeHub Gestor Android).
-- Preserva integralmente RLS, ACLs e segregação de audiência entre merchant_mobile e driver_mobile.

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.native_push_devices'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%categories%'
  LOOP
    EXECUTE format('ALTER TABLE public.native_push_devices DROP CONSTRAINT %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.native_push_devices
    ADD CONSTRAINT native_push_devices_categories_check
    CHECK (
      cardinality(categories) BETWEEN 1 AND 18
      AND categories <@ ARRAY[
        'order.created',
        'order.canceled',
        'order.ready',
        'order.acceptance_delayed',
        'order.preparation_delayed',
        'courier.arrived_at_store',
        'courier.waiting_pickup_delayed',
        'integration.degraded',
        'integration.recovered',
        'inventory.low_stock',
        'inventory.out_of_stock',
        'inventory.negative_stock',
        'inventory.production_needed',
        'printing.job_failed',
        'pricing.margin_below_target',
        'pricing.negative_contribution',
        'delivery.assigned',
        'delivery.unassigned'
      ]::text[]
    );
END;
$$;
