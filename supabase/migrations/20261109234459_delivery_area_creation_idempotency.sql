-- PROPOSAL ONLY: isolated validation and explicit DEV authorization required.
BEGIN;
CREATE TABLE public.delivery_area_creation_requests (
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  request_key uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  area_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,store_id,request_key),
  FOREIGN KEY (tenant_id,store_id,area_id) REFERENCES public.delivery_areas(tenant_id,store_id,id)
    ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE public.delivery_area_creation_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.delivery_area_creation_requests FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.delivery_area_creation_requests TO service_role;

CREATE FUNCTION public.create_delivery_area_once(p_tenant_id uuid,p_store_id uuid,p_actor_id uuid,p_request_key uuid,p_payload_hash text,p_area jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v_id uuid:=gen_random_uuid(); v_hash text; v_inserted uuid;
BEGIN
  IF p_tenant_id IS NULL OR p_store_id IS NULL OR p_actor_id IS NULL OR p_request_key IS NULL
     OR p_payload_hash IS NULL OR p_payload_hash !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_area) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_creation_request' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.delivery_area_creation_requests(tenant_id,store_id,request_key,payload_hash,area_id)
    VALUES(p_tenant_id,p_store_id,p_request_key,p_payload_hash,v_id)
    ON CONFLICT (tenant_id,store_id,request_key) DO NOTHING RETURNING area_id INTO v_inserted;
  IF v_inserted IS NULL THEN
    SELECT area_id,payload_hash INTO v_id,v_hash FROM public.delivery_area_creation_requests
      WHERE tenant_id=p_tenant_id AND store_id=p_store_id AND request_key=p_request_key;
    IF v_hash IS DISTINCT FROM p_payload_hash THEN RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='PT409'; END IF;
    RETURN jsonb_build_object('id',v_id,'replayed',true);
  END IF;
  INSERT INTO public.delivery_areas(id,tenant_id,store_id,name,description,effect,kind,geometry,center,radius_meters,min_distance_meters,max_distance_meters,priority,fee_cents,active,created_by,updated_by)
    VALUES(v_id,p_tenant_id,p_store_id,p_area->>'name',p_area->>'description',p_area->>'effect',p_area->>'kind',
      (p_area->>'geometry')::extensions.geometry,(p_area->>'center')::extensions.geometry,
      (p_area->>'radius_meters')::integer,(p_area->>'min_distance_meters')::integer,(p_area->>'max_distance_meters')::integer,
      (p_area->>'priority')::integer,(p_area->>'fee_cents')::integer,(p_area->>'active')::boolean,p_actor_id,p_actor_id);
  RETURN jsonb_build_object('id',v_id,'replayed',false);
END $$;
REVOKE ALL ON FUNCTION public.create_delivery_area_once(uuid,uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_delivery_area_once(uuid,uuid,uuid,uuid,text,jsonb) TO service_role;
COMMIT;
