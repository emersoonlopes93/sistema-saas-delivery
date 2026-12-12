-- MVP-21B: atomic replacement of conversion-rule store applicability.
-- The RPC preserves existing links until the complete validated set is ready.
CREATE OR REPLACE FUNCTION public.set_conversion_rule_stores(
  p_tenant_id uuid,
  p_rule_id uuid,
  p_store_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rule public.conversion_rules%ROWTYPE;
  v_sid uuid;
  v_invalid_count integer;
BEGIN
  SELECT r.*
    INTO v_rule
    FROM public.conversion_rules r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_rule_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'rule_not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_rule.status = 'archived' THEN
    RAISE EXCEPTION 'rule_archived' USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.count(*)::integer
    INTO v_invalid_count
    FROM pg_catalog.unnest(coalesce(p_store_ids, '{}'::uuid[])) AS sids(sid)
    LEFT JOIN public.stores s
      ON s.tenant_id = p_tenant_id
     AND s.id = sid
   WHERE s.id IS NULL;

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION 'invalid_store_for_conversion_rule' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM public.conversion_rule_stores
   WHERE tenant_id = p_tenant_id
     AND rule_id = p_rule_id;

  FOR v_sid IN
    SELECT DISTINCT sid
      FROM pg_catalog.unnest(coalesce(p_store_ids, '{}'::uuid[])) AS sids(sid)
  LOOP
    INSERT INTO public.conversion_rule_stores (tenant_id, rule_id, store_id)
    VALUES (p_tenant_id, p_rule_id, v_sid)
    ON CONFLICT DO NOTHING;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'ruleId', p_rule_id,
    'storeIds', coalesce(to_jsonb(p_store_ids), '[]'::jsonb)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_conversion_rule_stores(uuid, uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_conversion_rule_stores(uuid, uuid, uuid[]) TO service_role;
