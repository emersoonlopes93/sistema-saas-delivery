-- Disposable isolated database only; no production or DEV connections.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database() IS DISTINCT FROM 'saas_delivery_geo_http' OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'Wrong isolated database'; END IF; END $$;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE SCHEMA extensions;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
CREATE TABLE public.tenants(id uuid PRIMARY KEY,name text NOT NULL,slug text NOT NULL,status text NOT NULL);
CREATE TABLE public.stores(id uuid PRIMARY KEY,tenant_id uuid NOT NULL REFERENCES public.tenants(id),name text NOT NULL,slug text NOT NULL,status text NOT NULL,public_slug text,UNIQUE(tenant_id,id));
CREATE TABLE public.roles(id uuid PRIMARY KEY,code text NOT NULL);
CREATE TABLE public.tenant_memberships(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),user_id uuid REFERENCES auth.users(id),role_id uuid REFERENCES public.roles(id),status text NOT NULL);
CREATE TABLE public.store_memberships(id uuid PRIMARY KEY,store_id uuid REFERENCES public.stores(id),user_id uuid REFERENCES auth.users(id),status text NOT NULL);
CREATE TABLE public.modules(id uuid PRIMARY KEY,key text NOT NULL);
CREATE TABLE public.plans(id uuid PRIMARY KEY,code text NOT NULL);
CREATE TABLE public.plan_entitlements(id uuid PRIMARY KEY,plan_id uuid REFERENCES public.plans(id),module_id uuid REFERENCES public.modules(id));
CREATE TABLE public.subscriptions(id uuid PRIMARY KEY,tenant_id uuid REFERENCES public.tenants(id),plan_id uuid REFERENCES public.plans(id),status text NOT NULL);
GRANT USAGE ON SCHEMA public,extensions TO service_role;
GRANT SELECT ON public.tenants,public.stores,public.roles,public.tenant_memberships,public.store_memberships,public.modules,public.plans,public.plan_entitlements,public.subscriptions TO service_role;
INSERT INTO auth.users VALUES ('10000000-0000-4000-8000-000000000001','owner@example.invalid'),('10000000-0000-4000-8000-000000000002','attendant@example.invalid');
INSERT INTO public.tenants VALUES ('20000000-0000-4000-8000-000000000001','Isolated A','a','active'),('20000000-0000-4000-8000-000000000002','Isolated B','b','active'),('20000000-0000-4000-8000-000000000003','Suspended','s','suspended');
INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Store A','a','active'),('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','Store B','b','active'),('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000002','Store C','c','active'),('30000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000001','Inactive','i','inactive');
INSERT INTO public.roles VALUES ('40000000-0000-4000-8000-000000000001','owner'),('40000000-0000-4000-8000-000000000002','attendant');
INSERT INTO public.tenant_memberships VALUES ('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','active'),('50000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','active'),('50000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','active');
INSERT INTO public.store_memberships VALUES ('60000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','active');
INSERT INTO public.modules VALUES ('70000000-0000-4000-8000-000000000001','catalog');
INSERT INTO public.plans VALUES ('80000000-0000-4000-8000-000000000001','isolated');
INSERT INTO public.plan_entitlements VALUES ('90000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000001','70000000-0000-4000-8000-000000000001');
INSERT INTO public.subscriptions VALUES ('a0000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','80000000-0000-4000-8000-000000000001','active');

-- Minimal commercial settings read by the geographic admin; synthetic stores only.
CREATE TABLE public.delivery_zones(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,store_id uuid NOT NULL,active boolean NOT NULL DEFAULT true,FOREIGN KEY(tenant_id,store_id) REFERENCES public.stores(tenant_id,id));
CREATE TABLE public.store_order_settings(tenant_id uuid NOT NULL,store_id uuid PRIMARY KEY,delivery_enabled boolean NOT NULL DEFAULT true,FOREIGN KEY(tenant_id,store_id) REFERENCES public.stores(tenant_id,id));
INSERT INTO public.store_order_settings(tenant_id,store_id) SELECT tenant_id,id FROM public.stores;
GRANT SELECT ON public.delivery_zones,public.store_order_settings TO service_role;
