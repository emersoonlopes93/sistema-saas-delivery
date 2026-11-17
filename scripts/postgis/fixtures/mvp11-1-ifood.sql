-- Synthetic data ONLY for an explicitly authorized disposable PostgreSQL run.
INSERT INTO auth.users(id,email) VALUES
 ('33333333-3333-4333-8333-333333333333','ifood-owner-a@test.invalid'),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','ifood-cashier@test.invalid'),
 ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','ifood-owner-b@test.invalid');
INSERT INTO public.profiles(id,email,full_name) SELECT id,email,'Synthetic iFood test' FROM auth.users
 WHERE id IN ('33333333-3333-4333-8333-333333333333','cccccccc-cccc-4ccc-8ccc-cccccccccccc','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') ON CONFLICT(id) DO NOTHING;
INSERT INTO public.tenants(id,name,slug) VALUES
 ('11111111-1111-4111-8111-111111111111','Synthetic A','ifood-test-a'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Synthetic B','ifood-test-b');
INSERT INTO public.stores(id,tenant_id,name,slug) VALUES
 ('22222222-2222-4222-8222-222222222222','11111111-1111-4111-8111-111111111111','Synthetic A','ifood-a'),
 ('99999999-9999-4999-8999-999999999999','11111111-1111-4111-8111-111111111111','Synthetic A2','ifood-a2'),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Synthetic B','ifood-b');
INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id) SELECT t,u,r.id FROM
 (VALUES ('11111111-1111-4111-8111-111111111111'::uuid,'33333333-3333-4333-8333-333333333333'::uuid,'owner'),
 ('11111111-1111-4111-8111-111111111111'::uuid,'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,'cashier'),
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,'owner')) x(t,u,code)
 JOIN public.roles r ON r.code=x.code;
INSERT INTO public.subscriptions(tenant_id,plan_id) SELECT t.id,p.id FROM public.tenants t
 CROSS JOIN LATERAL (SELECT id FROM public.plans WHERE code='enterprise') p
 WHERE t.id IN ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
-- Ensure synthetic plan has the SAME two module requirements as the API guard.
INSERT INTO public.plan_entitlements(plan_id,module_id)
 SELECT p.id,m.id FROM public.plans p CROSS JOIN public.modules m WHERE p.code='enterprise' AND m.key IN ('integrations','orders') ON CONFLICT DO NOTHING;
