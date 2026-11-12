-- Disposable P1 harness only. These are the minimum Data API grants required
-- by OnboardingService.getUserTenants(); RLS policies remain the row filter.
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA extensions TO service_role;
GRANT SELECT ON TABLE public.tenant_memberships, public.tenants, public.stores, public.roles TO authenticated;
