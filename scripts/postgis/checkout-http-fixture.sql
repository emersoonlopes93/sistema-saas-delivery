\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database()<>'saas_03c4_commercial' OR inet_server_addr() IS NOT NULL THEN RAISE EXCEPTION 'Wrong isolated database'; END IF; END $$;
INSERT INTO auth.users(id,email) VALUES('10000000-0000-4000-8000-000000000001','owner@example.invalid');
INSERT INTO public.profiles(id,full_name,email) VALUES('10000000-0000-4000-8000-000000000001','Operador isolado','owner@example.invalid');
INSERT INTO public.tenants(id,name,slug) VALUES('20000000-0000-4000-8000-000000000001','Empresa isolada','empresa-isolada'),('20000000-0000-4000-8000-000000000002','Empresa sem módulo','sem-modulo');
INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Loja A','loja-a'),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','Loja B','loja-b'),
 ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000002','Loja C','loja-c');
INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id) VALUES('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','a0000000-0000-0000-0000-000000000002');
INSERT INTO public.subscriptions(tenant_id,plan_id,status) VALUES('20000000-0000-4000-8000-000000000001','c0000000-0000-0000-0000-000000000001','active');
INSERT INTO public.catalog_categories(id,tenant_id,name,slug) VALUES('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Produtos isolados','produtos');
INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('50000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','Produto isolado','active');
INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents) VALUES('60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','Padrão',1500);
INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',true);
INSERT INTO public.delivery_zones(id,tenant_id,store_id,name,fee_cents) VALUES
 ('70000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','Zona nominal',725),
 ('70000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002','Zona de outra loja',999);
-- Reproduce the Supabase platform's baseline Data API grants in this fresh template0 database.
-- Application migration grants and RLS remain in effect; no grant is made on geographic or order tables here.
GRANT USAGE ON SCHEMA public TO service_role,authenticated;
GRANT SELECT ON public.profiles,public.tenants,public.stores,public.roles,public.tenant_memberships,public.store_memberships,public.subscriptions,public.plans,public.plan_entitlements,public.modules TO service_role,authenticated;
