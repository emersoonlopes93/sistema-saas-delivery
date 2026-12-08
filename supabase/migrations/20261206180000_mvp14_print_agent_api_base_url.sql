BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS print_agent_api_base_url text;

UPDATE public.platform_settings
SET print_agent_api_base_url = 'https://api2.kigula.dpdns.org'
WHERE print_agent_api_base_url IS NULL;

ALTER TABLE public.platform_settings
  ALTER COLUMN print_agent_api_base_url SET DEFAULT 'https://api2.kigula.dpdns.org',
  ALTER COLUMN print_agent_api_base_url SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.platform_settings'::regclass
      AND conname = 'platform_settings_print_agent_api_base_url_check'
  ) THEN
    ALTER TABLE public.platform_settings
      ADD CONSTRAINT platform_settings_print_agent_api_base_url_check
      CHECK (print_agent_api_base_url ~ '^https://[^[:space:]?#@]+$');
  END IF;
END;
$$;

COMMENT ON COLUMN public.platform_settings.print_agent_api_base_url IS
  'HTTPS API destination returned by the stable public Print Agent bootstrap endpoint.';

COMMIT;
