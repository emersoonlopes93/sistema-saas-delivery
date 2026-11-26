# MODELO DE DADOS — PLATAFORMA SAAS DE GESTÃO PARA DELIVERY

`catalog_image_cleanup` é uma fila administrativa de caminhos privados, status, tentativas e agendamento. Um trigger registra a imagem anterior ao mudar `catalog_products.image_path`; o aplicativo também registra cada caminho antes do upload. A exclusão física é feita pela API do Storage, após verificar referências, e nunca via SQL.

A função `catalog_search_products` é executada apenas pela service role após os guards da API; filtra e pagina no banco usando tenant e loja validados. Disponibilidade significa que existe ao menos uma variação ativa com configuração disponível na loja.

## Catálogo 02A (implementação parcial)

`catalog_categories` e `catalog_products` pertencem ao tenant; produtos referenciam categoria por chave composta. `catalog_variants` pertence ao produto; `catalog_modifier_groups` e `catalog_modifier_options` modelam limites e adicionais, com associação reutilizável em `catalog_product_groups`. `catalog_store_variants` combina tenant, loja, produto e variação e registra disponibilidade e preço substituto. Chaves compostas impedem relações entre tenants. Dinheiro usa centavos inteiros em BRL; não há exclusão física na API. Imagens residem em bucket privado, com caminho por tenant/produto e nome aleatório.

---

## 1. VISÃO GERAL E CONVENÇÕES

O banco de dados relacional é o **PostgreSQL** (hospedado no Supabase), projetado com rigor para:
- Chaves primárias em **UUIDv4** (`gen_random_uuid()`).
- Chaves estrangeiras com `ON DELETE CASCADE` ou `ON DELETE RESTRICT` explícitos.
- Colunas padrão de auditoria em todas as tabelas: `created_at TIMESTAMPTZ DEFAULT now()` e `updated_at TIMESTAMPTZ DEFAULT now()`.
- Chave de isolamento de tenant obrigatória (`tenant_id UUID REFERENCES tenants(id)`).
- Chave de isolamento de loja quando aplicável (`store_id UUID REFERENCES stores(id)`).
- Índices B-Tree compostos para consultas filtradas por `(tenant_id, ...)` e `(store_id, ...)`.
- Políticas de **Row Level Security (RLS)** habilitadas em todas as tabelas públicas.

---

## 2. DIAGRAMA ENTIDADE-RELACIONAMENTO (FASE 00)

```mermaid
erDiagram
    PROFILES ||--o{ TENANT_MEMBERSHIPS : "possui"
    PROFILES ||--o{ STORE_MEMBERSHIPS : "possui"
    TENANTS ||--o{ STORES : "possui"
    TENANTS ||--o{ TENANT_MEMBERSHIPS : "possui"
    STORES ||--o{ STORE_MEMBERSHIPS : "possui"
    ROLES ||--o{ ROLE_PERMISSIONS : "contém"
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : "pertence"
    TENANT_MEMBERSHIPS }o--|| ROLES : "atribuído"
    PLANS ||--o{ PLAN_ENTITLEMENTS : "define"
    MODULES ||--o{ PLAN_ENTITLEMENTS : "incluído"
    TENANTS ||--o{ SUBSCRIPTIONS : "contrata"
    PLANS ||--o{ SUBSCRIPTIONS : "baseia"
    TENANTS ||--o{ AUDIT_LOGS : "registra"

    PROFILES {
        uuid id PK "auth.users.id"
        text full_name
        text email
        text phone
        text avatar_url
        timestamptz created_at
        timestamptz updated_at
    }

    TENANTS {
        uuid id PK
        text name
        text slug UK
        text document
        text status "active, suspended, canceled"
        timestamptz created_at
        timestamptz updated_at
    }

    STORES {
        uuid id PK
        uuid tenant_id FK
        text name
        text slug
        text phone
        text document
        jsonb address
        jsonb settings
        text status "active, inactive"
        timestamptz created_at
        timestamptz updated_at
    }

    TENANT_MEMBERSHIPS {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        uuid role_id FK
        text status "active, invited, revoked"
        timestamptz created_at
    }

    STORE_MEMBERSHIPS {
        uuid id PK
        uuid store_id FK
        uuid user_id FK
        uuid role_id FK
        text status "active, revoked"
        timestamptz created_at
    }

    ROLES {
        uuid id PK
        text name
        text description
        boolean is_system
        timestamptz created_at
    }

    PERMISSIONS {
        uuid id PK
        text code UK "ex: orders:read, catalog:write"
        text name
        text module_key
    }

    ROLE_PERMISSIONS {
        uuid role_id PK,FK
        uuid permission_id PK,FK
    }

    MODULES {
        uuid id PK
        text key UK "ex: pos, kds, catalog"
        text name
        text description
        boolean is_active
    }

    PLANS {
        uuid id PK
        text name
        text code UK "ex: starter, pro, enterprise"
        numeric price
        text billing_cycle "monthly, yearly"
        boolean is_active
    }

    PLAN_ENTITLEMENTS {
        uuid plan_id PK,FK
        uuid module_id PK,FK
    }

    SUBSCRIPTIONS {
        uuid id PK
        uuid tenant_id FK
        uuid plan_id FK
        text status "trialing, active, past_due, canceled"
        timestamptz current_period_start
        timestamptz current_period_end
    }

    AUDIT_LOGS {
        uuid id PK
        uuid tenant_id FK
        uuid user_id FK
        text action
        text entity_type
        uuid entity_id
        jsonb old_values
        jsonb new_values
        text ip_address
        timestamptz created_at
    }
```

---

## 3. MODELO DE OPERAÇÃO FUTURA (MVP E EXPANSÕES)

Nas fases subsequentes, as seguintes entidades se acoplam ao modelo de dados:

- **Catálogo (`catalog`):**
  - `categories`: id, tenant_id, store_id, name, slug, position, is_active.
  - `products`: id, tenant_id, store_id, category_id, name, description, price, promo_price, image_url, is_active.
  - `product_variants`: id, product_id, name, price, sku.
  - `modifier_groups`: id, tenant_id, name, min_quantity, max_quantity, free_quantity.
  - `modifier_options`: id, group_id, name, price, is_available.
  - `product_modifiers`: product_id, group_id.

- **Vendas & Pedidos (`orders`):**
  - `orders`: id, tenant_id, store_id, customer_id, order_number, status, type (delivery, pickup, dine_in), subtotal, delivery_fee, discount, total, payment_method, notes, created_at.
  - `order_items`: id, order_id, product_id, quantity, unit_price, total_price, notes.
  - `order_item_modifiers`: id, order_item_id, modifier_option_id, quantity, unit_price.
  - `order_status_history`: id, order_id, previous_status, new_status, changed_by, notes, created_at.

- **Clientes & Entregas (`customers` & `deliveries`):**
  - `customers`: id, tenant_id, name, phone, email, document.
  - `delivery_zones`: id, store_id, name, fee, estimated_minutes, polygon_geojson.

---

## 4. Onboarding transacional

A migration `00004_secure_onboarding.sql` introduz a RPC `complete_onboarding(payload jsonb)`. Ela cria, numa única transação do PostgreSQL, `profiles`, `tenants`, `tenant_memberships` (papel owner), `stores`, `store_memberships`, `subscriptions` (starter) e `audit_logs`. O retorno contém o contexto inicial de tenant e loja. Reenvios para um slug já criado pelo mesmo usuário retornam o contexto persistido, evitando duplicação.

---

## 5. Central Financeira, Ledger e Rentabilidade Multicanal (MVP-10.6 — Migration #45)

- `finance_bank_accounts` (evolução aditiva): adiciona `canonical_type`, `account_subtype`, `provider_code`, `opening_balance_cents`, `opening_balance_audited_at`, `archived_at` e `last_reconciled_at` mantendo FKs existentes sem colunas concorrentes de saldo.
- `finance_ledger_transactions` e `finance_ledger_entries`: registro balanceado por partida dobrada (`CONSTRAINT TRIGGER DEFERRABLE INITIALLY DEFERRED`), centavos `bigint`, imutabilidade por trigger e estorno vinculado via `reversal_of_transaction_id`.
- `finance_receipt_routing_rules` e `finance_routing_issues`: regras multi-dimensão e pendências explícitas quando não há destino configurado.
- `order_payment_allocations`, `courier_settlement_batches`, `courier_cash_holdings` e `driver_delivery_payouts`: pagamentos divididos/antecipados e prestação de contas de entregas próprias.
- `order_financial_projections`, `order_financial_projection_revisions` e `finance_backfill_runs`: projeção econômica canônica por pedido com 15 fatos, estados (`known`, `estimated`, `partial`, `unavailable`, `not_applicable`) e histórico imutável de revisões.
