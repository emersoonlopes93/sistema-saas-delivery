-- Catalog organization. All mutations are tenant-wide and mediated by the API.
-- No destructive deletion, no automatic publication, no change to historical snapshots.
CREATE FUNCTION public.catalog_organization_rows(p_tenant_id uuid, p_section text, p_parent_id uuid)
-- POSITION is a SQL keyword in function argument declarations; quote the output name.
RETURNS TABLE(id uuid, name text, "position" integer, status text, kind text, updated_at timestamptz, item_count bigint, category_name text)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_section = 'categories' AND p_parent_id IS NULL THEN
    RETURN QUERY SELECT c.id, c.name, c."position", CASE WHEN c.active THEN 'active' ELSE 'archived' END,
      'category'::text,c.updated_at,(SELECT count(*) FROM public.catalog_products p WHERE p.tenant_id=c.tenant_id AND p.category_id=c.id AND p.status<>'archived'),NULL::text
      FROM public.catalog_categories c WHERE c.tenant_id=p_tenant_id ORDER BY c."position",c.name,c.id LIMIT 1001;
  ELSIF p_section = 'products' THEN
    RETURN QUERY SELECT p.id,p.name,p."position",
      CASE WHEN p.product_kind='pizza' THEN CASE pd.status WHEN 'published' THEN 'active' ELSE coalesce(pd.status,'draft') END
           WHEN p.product_kind='combo' THEN CASE cd.status WHEN 'published' THEN 'active' ELSE coalesce(cd.status,'draft') END
           WHEN p.status='inactive' THEN 'paused' ELSE p.status END,
      p.product_kind,p.updated_at,0::bigint,c.name
      FROM public.catalog_products p
      JOIN public.catalog_categories c ON c.tenant_id=p.tenant_id AND c.id=p.category_id
      LEFT JOIN public.catalog_pizza_definitions pd ON pd.tenant_id=p.tenant_id AND pd.product_id=p.id
      LEFT JOIN public.catalog_combo_definitions cd ON cd.tenant_id=p.tenant_id AND cd.product_id=p.id
      WHERE p.tenant_id=p_tenant_id AND (p_parent_id IS NULL OR p.category_id=p_parent_id) ORDER BY p."position",p.name,p.id LIMIT 1001;
  ELSIF p_section = 'groups' AND p_parent_id IS NULL THEN
    RETURN QUERY SELECT g.id,g.name,g."position",CASE WHEN g.active THEN 'active' ELSE 'paused' END,'group'::text,g.updated_at,
      (SELECT count(*) FROM public.catalog_modifier_options o WHERE o.tenant_id=g.tenant_id AND o.group_id=g.id),NULL::text
      FROM public.catalog_modifier_groups g WHERE g.tenant_id=p_tenant_id ORDER BY g."position",g.name,g.id LIMIT 1001;
  ELSIF p_section = 'options' AND p_parent_id IS NOT NULL THEN
    RETURN QUERY SELECT o.id,o.name,o."position",CASE WHEN o.active THEN 'active' ELSE 'paused' END,'option'::text,o.updated_at,0::bigint,NULL::text
      FROM public.catalog_modifier_options o WHERE o.tenant_id=p_tenant_id AND o.group_id=p_parent_id ORDER BY o."position",o.name,o.id LIMIT 1001;
  ELSE
    RAISE EXCEPTION 'organization_invalid_section' USING ERRCODE='22023';
  END IF;
END $$;

-- JSON envelope avoids PostgREST's row cap hiding a partial order.
CREATE FUNCTION public.catalog_organization_snapshot(p_tenant_id uuid,p_section text,p_parent_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(r) ORDER BY r."position",r.name,r.id),'[]'::jsonb))
  FROM public.catalog_organization_rows(p_tenant_id,p_section,p_parent_id) r;
$$;

CREATE FUNCTION public.catalog_organization_reorder(
  p_tenant_id uuid,p_section text,p_parent_id uuid,p_expected uuid[],p_order uuid[]
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_current uuid[]; v_table text; v_parent text; v_count integer;
BEGIN
  IF p_tenant_id IS NULL OR cardinality(p_order) NOT BETWEEN 1 AND 1000 OR p_order IS NULL OR p_expected IS NULL
    OR cardinality(p_expected) <> cardinality(p_order) OR array_position(p_order,NULL) IS NOT NULL
    OR array_position(p_expected,NULL) IS NOT NULL
    OR (SELECT count(DISTINCT x) FROM unnest(p_order) x) <> cardinality(p_order)
    OR NOT (p_expected @> p_order AND p_order @> p_expected) THEN
      RAISE EXCEPTION 'organization_invalid_order' USING ERRCODE='22023';
  END IF;
  CASE p_section
    WHEN 'categories' THEN v_table:='catalog_categories'; v_parent:=NULL;
    WHEN 'products' THEN v_table:='catalog_products'; v_parent:='category_id';
    WHEN 'groups' THEN v_table:='catalog_modifier_groups'; v_parent:=NULL;
    WHEN 'options' THEN v_table:='catalog_modifier_options'; v_parent:='group_id';
    ELSE RAISE EXCEPTION 'organization_invalid_section' USING ERRCODE='22023';
  END CASE;
  IF (v_parent IS NULL) <> (p_parent_id IS NULL) THEN RAISE EXCEPTION 'organization_invalid_section' USING ERRCODE='22023'; END IF;
  -- Serialize competing reorder operations in this tenant/section. Row locks also fence old editors.
  PERFORM pg_advisory_xact_lock(hashtextextended('catalog-organization:'||p_tenant_id::text||':'||p_section||':'||coalesce(p_parent_id::text,''),0));
  EXECUTE format('SELECT id FROM public.%I WHERE tenant_id=$1%s ORDER BY id FOR UPDATE',
    v_table,CASE WHEN v_parent IS NULL THEN '' ELSE format(' AND %I=$2',v_parent) END)
    USING p_tenant_id,p_parent_id;
  SELECT array_agg(r.id ORDER BY r."position",r.name,r.id) INTO v_current
    FROM public.catalog_organization_rows(p_tenant_id,p_section,p_parent_id) r;
  IF v_current IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'organization_conflict' USING ERRCODE='40001'; END IF;
  EXECUTE format('UPDATE public.%I t SET "position"=(u.n-1)::integer FROM unnest($2::uuid[]) WITH ORDINALITY u(id,n) WHERE t.tenant_id=$1 AND t.id=u.id%s AND t."position" IS DISTINCT FROM (u.n-1)::integer',
    v_table,CASE WHEN v_parent IS NULL THEN '' ELSE format(' AND t.%I=$3',v_parent) END)
    USING p_tenant_id,p_order,p_parent_id;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN v_count;
END $$;

-- Restoring never republishes. Existing published versions remain paused, unpublished
-- versions return to draft. Historical snapshots, variants and links are not rewritten.
CREATE FUNCTION public.catalog_organization_restore(p_tenant_id uuid,p_product_id uuid,p_expected timestamptz,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_kind text; v_status text; v_updated timestamptz; v_new text; v_revision integer;
BEGIN
  SELECT product_kind INTO v_kind FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'organization_conflict' USING ERRCODE='40001'; END IF;
  -- Specialized definitions are locked before the product, matching their existing lifecycle RPCs.
  IF v_kind='pizza' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pizza:'||p_tenant_id::text,0));
    SELECT status,CASE WHEN published_version>0 THEN 'paused' ELSE 'draft' END INTO v_status,v_new
      FROM public.catalog_pizza_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE;
    IF NOT FOUND OR v_status<>'archived' THEN RAISE EXCEPTION 'organization_conflict' USING ERRCODE='40001'; END IF;
  ELSIF v_kind='combo' THEN
    SELECT status,CASE WHEN published_version>0 THEN 'paused' ELSE 'draft' END INTO v_status,v_new
      FROM public.catalog_combo_definitions WHERE tenant_id=p_tenant_id AND product_id=p_product_id FOR UPDATE;
    IF NOT FOUND OR v_status<>'archived' THEN RAISE EXCEPTION 'organization_conflict' USING ERRCODE='40001'; END IF;
  END IF;
  SELECT status,updated_at INTO v_status,v_updated FROM public.catalog_products WHERE tenant_id=p_tenant_id AND id=p_product_id FOR UPDATE;
  IF NOT FOUND OR v_status<>'archived' OR v_updated IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'organization_conflict' USING ERRCODE='40001'; END IF;
  IF v_kind='pizza' THEN
    UPDATE public.catalog_pizza_definitions SET status=v_new,revision=revision+1,updated_at=now()
      WHERE tenant_id=p_tenant_id AND product_id=p_product_id RETURNING revision INTO v_revision;
    INSERT INTO public.catalog_pizza_audit(tenant_id,product_id,actor_id,action,revision) VALUES(p_tenant_id,p_product_id,p_actor_id,'status.restored',v_revision);
  ELSIF v_kind='combo' THEN
    UPDATE public.catalog_combo_definitions SET status=v_new WHERE tenant_id=p_tenant_id AND product_id=p_product_id;
  END IF;
  UPDATE public.catalog_products SET status=CASE WHEN v_kind='simple' THEN 'draft' ELSE 'inactive' END
    WHERE tenant_id=p_tenant_id AND id=p_product_id;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,entity_type,entity_id,new_values)
    VALUES(p_tenant_id,p_actor_id,'catalog.product.restore','catalog_product',p_product_id,jsonb_build_object('status',coalesce(v_new,'draft')));
END $$;

REVOKE ALL ON FUNCTION public.catalog_organization_rows(uuid,text,uuid),public.catalog_organization_snapshot(uuid,text,uuid),public.catalog_organization_reorder(uuid,text,uuid,uuid[],uuid[]),public.catalog_organization_restore(uuid,uuid,timestamptz,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.catalog_organization_rows(uuid,text,uuid),public.catalog_organization_snapshot(uuid,text,uuid),public.catalog_organization_reorder(uuid,text,uuid,uuid[],uuid[]),public.catalog_organization_restore(uuid,uuid,timestamptz,uuid) TO service_role;
