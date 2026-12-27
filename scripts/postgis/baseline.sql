-- docker-postgis initializes its own extensions in postgres. Create the test DB
-- from template0 so the proposed migration must install PostGIS into extensions itself.
\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() IS DISTINCT FROM 'postgres' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true'
     OR current_setting('server_version_num')::integer/10000 IS DISTINCT FROM 17
  THEN RAISE EXCEPTION 'Container identity marker missing BEFORE baseline DDL'; END IF;
END $$;
CREATE DATABASE saas_delivery_geo_test TEMPLATE template0;
ALTER DATABASE saas_delivery_geo_test SET saas.isolated_geo_test='true';
\connect saas_delivery_geo_test
DO $$ BEGIN
  IF current_database() IS DISTINCT FROM 'saas_delivery_geo_test' OR current_setting('saas.isolated_geo_test',true) IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'Invalid isolated database'; END IF;
END $$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE SCHEMA extensions;
REVOKE ALL ON SCHEMA private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA public,extensions TO service_role;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
CREATE TABLE public.tenants(id uuid PRIMARY KEY,name text NOT NULL,slug text UNIQUE NOT NULL,status text NOT NULL DEFAULT 'active');
CREATE TABLE public.stores(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),name text NOT NULL,slug text NOT NULL,status text NOT NULL DEFAULT 'active',public_slug text,UNIQUE(tenant_id,id));
GRANT SELECT ON public.tenants,public.stores TO service_role;
-- Sentinel legacy objects, unrelated to spatial persistence. No commercial fixtures.
CREATE TABLE public.delivery_zones(id uuid PRIMARY KEY,fee_cents integer NOT NULL);
CREATE TABLE public.orders(id uuid PRIMARY KEY,total_cents integer NOT NULL);
INSERT INTO public.delivery_zones VALUES('00000000-0000-0000-0000-000000000011',500);
INSERT INTO public.orders VALUES('00000000-0000-0000-0000-000000000012',1500);
