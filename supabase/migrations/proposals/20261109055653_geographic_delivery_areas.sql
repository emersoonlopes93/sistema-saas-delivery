-- PROPOSAL ONLY. Generated name with Supabase CLI migration new.
-- Not part of db push. Requires explicit owner approval + isolated PostGIS validation.
BEGIN;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA extensions;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='postgis' AND n.nspname='extensions') THEN
    RAISE EXCEPTION 'PostGIS must be reviewed in extensions schema';
  END IF;
END $$;

CREATE TABLE public.delivery_area_modes (
  tenant_id uuid NOT NULL,
  store_id uuid PRIMARY KEY,
  mode text NOT NULL DEFAULT 'LEGACY' CHECK (mode IN ('LEGACY','SHADOW')),
  FOREIGN KEY (tenant_id,store_id) REFERENCES public.stores(tenant_id,id) ON DELETE RESTRICT
);
-- No backfill; absence means LEGACY. No checkout reads this table in 03C.4.
CREATE TABLE public.delivery_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  description text CHECK (length(description)<=500),
  effect text NOT NULL CHECK (effect IN ('allow','exclude')),
  kind text NOT NULL CHECK (kind IN ('polygon','multipolygon','radius','distance_band')),
  geometry extensions.geometry(Geometry,4326),
  -- Geometry preserves invalid ranges for rejection rather than geography normalizing them.
  center extensions.geometry(Point,4326),
  radius_meters integer CHECK (radius_meters BETWEEN 1 AND 100000),
  min_distance_meters integer CHECK (min_distance_meters BETWEEN 0 AND 99999),
  max_distance_meters integer CHECK (max_distance_meters BETWEEN 1 AND 100000),
  priority integer NOT NULL CHECK (priority BETWEEN -10000 AND 10000),
  fee_cents integer NOT NULL CHECK (fee_cents BETWEEN 0 AND 100000000),
  active boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  updated_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,store_id) REFERENCES public.stores(tenant_id,id) ON DELETE RESTRICT,
  UNIQUE (tenant_id,store_id,id),
  CHECK (effect <> 'exclude' OR fee_cents=0),
  CHECK (
    (kind IN ('polygon','multipolygon') AND geometry IS NOT NULL AND center IS NULL AND radius_meters IS NULL AND min_distance_meters IS NULL AND max_distance_meters IS NULL)
    OR (kind='radius' AND geometry IS NULL AND center IS NOT NULL AND radius_meters IS NOT NULL AND min_distance_meters IS NULL AND max_distance_meters IS NULL)
    OR (kind='distance_band' AND geometry IS NULL AND center IS NOT NULL AND radius_meters IS NULL AND min_distance_meters IS NOT NULL AND max_distance_meters IS NOT NULL AND min_distance_meters<max_distance_meters)
  ),
  CHECK (geometry IS NULL OR (
    NOT extensions.ST_IsEmpty(geometry) AND extensions.ST_SRID(geometry)=4326
    AND extensions.ST_NDims(geometry)=2 AND extensions.ST_IsValid(geometry,0)
    AND extensions.ST_NPoints(geometry)<=500
    AND extensions.ST_NumGeometries(geometry)<=10
    AND extensions.ST_NRings(geometry)<=20
    AND extensions.ST_CoveredBy(geometry,extensions.ST_MakeEnvelope(-180,-90,180,90,4326))
    AND extensions.ST_Area(geometry::extensions.geography)>=1
    AND ((kind='polygon' AND extensions.ST_GeometryType(geometry)='ST_Polygon') OR (kind='multipolygon' AND extensions.ST_GeometryType(geometry)='ST_MultiPolygon'))
  )),
  CHECK (center IS NULL OR (NOT extensions.ST_IsEmpty(center::extensions.geometry) AND extensions.ST_Y(center::extensions.geometry) BETWEEN -90 AND 90 AND extensions.ST_X(center::extensions.geometry) BETWEEN -180 AND 180))
);
CREATE INDEX delivery_areas_scope_active ON public.delivery_areas(tenant_id,store_id,effect,priority DESC,fee_cents,created_at,id) WHERE active;
CREATE INDEX delivery_areas_geometry_gist ON public.delivery_areas USING gist(geometry) WHERE active AND geometry IS NOT NULL;
CREATE INDEX delivery_areas_center_gist ON public.delivery_areas USING gist((center::extensions.geography)) WHERE active AND center IS NOT NULL;
CREATE TABLE public.delivery_area_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  store_id uuid NOT NULL,
  area_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  previous_version bigint,
  new_version bigint NOT NULL,
  previous_rule jsonb,
  new_rule jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,store_id,area_id) REFERENCES public.delivery_areas(tenant_id,store_id,id) ON DELETE RESTRICT
);
CREATE INDEX delivery_area_audit_scope ON public.delivery_area_audit(tenant_id,store_id,area_id,created_at);
ALTER TABLE public.delivery_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_area_modes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_area_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.delivery_areas,public.delivery_area_modes,public.delivery_area_audit FROM PUBLIC,anon,authenticated;
REVOKE ALL ON public.delivery_areas,public.delivery_area_modes,public.delivery_area_audit FROM service_role;
GRANT SELECT,INSERT,UPDATE ON public.delivery_areas,public.delivery_area_modes TO service_role;
GRANT SELECT,INSERT ON public.delivery_area_audit TO service_role;

CREATE FUNCTION private.version_delivery_area() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.version:=1; NEW.created_at:=clock_timestamp(); NEW.updated_at:=NEW.created_at;
    NEW.updated_by:=NEW.created_by;
  ELSE
    IF (NEW.id,NEW.tenant_id,NEW.store_id,NEW.created_at,NEW.created_by) IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.store_id,OLD.created_at,OLD.created_by) THEN
      RAISE EXCEPTION 'immutable_delivery_scope' USING ERRCODE='22023';
    END IF;
    NEW.version:=OLD.version+1; NEW.updated_at:=clock_timestamp();
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION private.audit_delivery_area() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  INSERT INTO public.delivery_area_audit(tenant_id,store_id,area_id,actor_id,previous_version,new_version,previous_rule,new_rule)
    VALUES(NEW.tenant_id,NEW.store_id,NEW.id,NEW.updated_by,CASE WHEN TG_OP='UPDATE' THEN OLD.version END,NEW.version,CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) END,to_jsonb(NEW));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.version_delivery_area(),private.audit_delivery_area() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION private.version_delivery_area(),private.audit_delivery_area() FROM service_role;
-- Trigger functions are bound by OID by the migration owner. Do not grant private USAGE
-- or direct EXECUTE to service_role. Verify runtime invocation on PostgreSQL17 in isolation.
CREATE TRIGGER version_delivery_area BEFORE INSERT OR UPDATE ON public.delivery_areas FOR EACH ROW EXECUTE FUNCTION private.version_delivery_area();
CREATE TRIGGER audit_delivery_area AFTER INSERT OR UPDATE ON public.delivery_areas FOR EACH ROW EXECUTE FUNCTION private.audit_delivery_area();

-- Backend must UPDATE WHERE tenant_id/store_id/id/version=expectedVersion, inspect row count,
-- and return HTTP 409 on zero rows; actor comes from authenticated request, never body.
-- No SECURITY DEFINER is necessary: service_role has precisely the required grants.
CREATE FUNCTION public.test_delivery_coverage(p_tenant_id uuid,p_store_id uuid,p_longitude double precision,p_latitude double precision)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_point extensions.geometry; v_row public.delivery_areas; v_mode text;
BEGIN
  IF p_longitude IS NULL OR p_latitude IS NULL OR NOT(p_longitude BETWEEN -180 AND 180 AND p_latitude BETWEEN -90 AND 90) THEN
    RAISE EXCEPTION 'invalid_point' USING ERRCODE='22023';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.stores s JOIN public.tenants t ON t.id=s.tenant_id WHERE s.tenant_id=p_tenant_id AND s.id=p_store_id AND s.status='active' AND t.status='active') THEN
    RAISE EXCEPTION 'invalid_store_scope' USING ERRCODE='42501';
  END IF;
  SELECT mode INTO v_mode FROM public.delivery_area_modes WHERE tenant_id=p_tenant_id AND store_id=p_store_id;
  IF coalesce(v_mode,'LEGACY') <> 'SHADOW' THEN RETURN jsonb_build_object('covered',false,'decision','disabled'); END IF;
  v_point:=extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude,p_latitude),4326);
  SELECT a.* INTO v_row FROM public.delivery_areas a
  WHERE a.tenant_id=p_tenant_id AND a.store_id=p_store_id AND a.active AND (
    (a.geometry IS NOT NULL AND extensions.ST_Covers(a.geometry,v_point)) OR
    -- Constant bound makes the geography GiST prefilter indexable; per-row radius alone cannot.
    (a.kind='radius' AND extensions.ST_DWithin(a.center::extensions.geography,v_point::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,v_point::extensions.geography,a.radius_meters)) OR
    (a.kind='distance_band' AND extensions.ST_DWithin(a.center::extensions.geography,v_point::extensions.geography,100000) AND extensions.ST_DWithin(a.center::extensions.geography,v_point::extensions.geography,a.max_distance_meters) AND extensions.ST_Distance(a.center::extensions.geography,v_point::extensions.geography)>=a.min_distance_meters)
  ) ORDER BY (a.effect='exclude') DESC,a.priority DESC,a.fee_cents ASC,a.created_at ASC,a.id ASC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('covered',false,'decision','outside'); END IF;
  IF v_row.effect='exclude' THEN RETURN jsonb_build_object('covered',false,'decision','excluded','exclusionId',v_row.id,'ruleVersion',v_row.version); END IF;
  RETURN jsonb_build_object('covered',true,'decision','allowed','areaId',v_row.id,'areaName',v_row.name,'ruleKind',v_row.kind,'ruleVersion',v_row.version,'feeCents',v_row.fee_cents,'priority',v_row.priority);
END $$;
REVOKE ALL ON FUNCTION public.test_delivery_coverage(uuid,uuid,double precision,double precision) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.test_delivery_coverage(uuid,uuid,double precision,double precision) TO service_role;
COMMIT;
