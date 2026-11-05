-- Tenant-owned catalog. Amounts are integer BRL cents; no physical deletion API.
-- All catalog access is mediated by the API after tenant/store/RBAC/entitlement checks.
CREATE TABLE public.catalog_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text, position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, slug)
);
CREATE TABLE public.catalog_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 160),
  description text, internal_code text, image_path text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','inactive','archived')),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES public.catalog_categories(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX catalog_products_tenant_category_idx ON public.catalog_products(tenant_id, category_id, position);
CREATE TABLE public.catalog_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL,
  product_id uuid NOT NULL, name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  sku text, price_cents integer NOT NULL CHECK (price_cents BETWEEN 0 AND 100000000),
  active boolean NOT NULL DEFAULT true, position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX catalog_variants_product_idx ON public.catalog_variants(tenant_id, product_id, position);
CREATE TABLE public.catalog_modifier_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 120), description text,
  min_quantity integer NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
  max_quantity integer NOT NULL CHECK (max_quantity > 0),
  free_quantity integer NOT NULL DEFAULT 0 CHECK (free_quantity >= 0),
  max_per_option integer NOT NULL DEFAULT 1 CHECK (max_per_option > 0),
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0), active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (min_quantity <= max_quantity AND free_quantity <= max_quantity AND max_per_option <= max_quantity),
  UNIQUE (tenant_id, id)
);
CREATE TABLE public.catalog_modifier_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, group_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120), description text,
  price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents BETWEEN 0 AND 100000000),
  max_quantity integer CHECK (max_quantity > 0), position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, group_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.catalog_modifier_groups(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX catalog_modifier_options_group_idx ON public.catalog_modifier_options(tenant_id, group_id, position);
CREATE TABLE public.catalog_product_groups (
  tenant_id uuid NOT NULL, product_id uuid NOT NULL, group_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0 CHECK (position >= 0),
  PRIMARY KEY (tenant_id, product_id, group_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES public.catalog_products(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.catalog_modifier_groups(tenant_id, id) ON DELETE RESTRICT
);
CREATE TABLE public.catalog_store_variants (
  tenant_id uuid NOT NULL, store_id uuid NOT NULL, product_id uuid NOT NULL, variant_id uuid NOT NULL,
  available boolean NOT NULL DEFAULT false,
  price_override_cents integer CHECK (price_override_cents BETWEEN 0 AND 100000000),
  PRIMARY KEY (tenant_id, store_id, variant_id),
  FOREIGN KEY (tenant_id, product_id, variant_id) REFERENCES public.catalog_variants(tenant_id, product_id, id) ON DELETE RESTRICT
);
-- Existing stores do not have a composite tenant/id key.
ALTER TABLE public.stores ADD CONSTRAINT stores_tenant_id_id_unique UNIQUE (tenant_id, id);
ALTER TABLE public.catalog_store_variants ADD CONSTRAINT catalog_store_variants_store_fk
  FOREIGN KEY (tenant_id, store_id) REFERENCES public.stores(tenant_id, id) ON DELETE RESTRICT;

ALTER TABLE public.catalog_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_modifier_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_modifier_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_product_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_store_variants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_categories, public.catalog_products, public.catalog_variants,
  public.catalog_modifier_groups, public.catalog_modifier_options, public.catalog_product_groups,
  public.catalog_store_variants FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.catalog_categories, public.catalog_products, public.catalog_variants,
  public.catalog_modifier_groups, public.catalog_modifier_options, public.catalog_product_groups,
  public.catalog_store_variants TO service_role;

CREATE TRIGGER catalog_categories_updated BEFORE UPDATE ON public.catalog_categories FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_products_updated BEFORE UPDATE ON public.catalog_products FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_variants_updated BEFORE UPDATE ON public.catalog_variants FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_groups_updated BEFORE UPDATE ON public.catalog_modifier_groups FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER catalog_options_updated BEFORE UPDATE ON public.catalog_modifier_options FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
