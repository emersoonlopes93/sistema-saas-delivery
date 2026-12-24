-- MVP-16G: Menu import idempotency and audit history table.
-- Access is mediated exclusively by the authenticated API (service_role).

CREATE TABLE public.catalog_menu_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  source_type text NOT NULL DEFAULT 'csv' CHECK (
    source_type IN ('csv', 'ifood_file', 'nine9food_file', 'photo_ocr', 'pdf_ocr', 'website')
  ),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  file_hash text NOT NULL CHECK (char_length(file_hash) BETWEEN 16 AND 128),
  status text NOT NULL DEFAULT 'processing' CHECK (
    status IN ('processing', 'completed', 'partial', 'failed')
  ),
  duplicate_policy text NOT NULL DEFAULT 'skip' CHECK (
    duplicate_policy IN ('skip', 'create_copy')
  ),
  publish_mode text NOT NULL DEFAULT 'draft' CHECK (
    publish_mode IN ('draft', 'publish_available')
  ),
  total_rows integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
  created_categories_count integer NOT NULL DEFAULT 0 CHECK (created_categories_count >= 0),
  created_products_count integer NOT NULL DEFAULT 0 CHECK (created_products_count >= 0),
  published_products_count integer NOT NULL DEFAULT 0 CHECK (published_products_count >= 0),
  skipped_rows_count integer NOT NULL DEFAULT 0 CHECK (skipped_rows_count >= 0),
  failed_rows_count integer NOT NULL DEFAULT 0 CHECK (failed_rows_count >= 0),
  result_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(result_payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT catalog_menu_imports_tenant_idempotency_unique UNIQUE (tenant_id, idempotency_key)
);

CREATE INDEX idx_catalog_menu_imports_tenant_store_created
  ON public.catalog_menu_imports (tenant_id, store_id, created_at DESC);

ALTER TABLE public.catalog_menu_imports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.catalog_menu_imports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.catalog_menu_imports TO service_role;
