-- MVP-16G.2: Allow 'xlsx' as an explicit menu import source_type in catalog_menu_imports.
-- Preserves existing RLS, ACLs (service_role only), and idempotency unique constraints.

ALTER TABLE public.catalog_menu_imports
  DROP CONSTRAINT IF EXISTS catalog_menu_imports_source_type_check;

ALTER TABLE public.catalog_menu_imports
  ADD CONSTRAINT catalog_menu_imports_source_type_check CHECK (
    source_type IN ('csv', 'xlsx', 'ifood_file', 'nine9food_file', 'photo_ocr', 'pdf_ocr', 'website')
  );
