\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test'
    OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true'
    OR current_setting('server_version_num')::integer/10000 IS DISTINCT FROM 17
    OR to_regclass('public.delivery_areas') IS NOT NULL
  THEN RAISE EXCEPTION 'Isolated fresh PostgreSQL17 required'; END IF;
END $$;
SELECT version();
-- Stop if a supposedly fresh test DB inherited PostGIS in an unexpected schema.
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_extension WHERE extname='postgis') THEN RAISE EXCEPTION 'Expected no preinstalled PostGIS in the isolated test DB'; END IF; END $$;
