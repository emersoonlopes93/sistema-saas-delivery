-- Trigger function does not need schema resolution; pin it to prevent search_path injection.
ALTER FUNCTION public.handle_updated_at() SET search_path = '';
