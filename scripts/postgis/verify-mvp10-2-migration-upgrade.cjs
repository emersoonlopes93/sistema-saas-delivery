// Verificação real de upgrade sobre as 28 migrations pré-MVP-10.2 em container PostgreSQL/PostGIS descartável.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const suffix = `${process.pid}-${Date.now()}`;
const network = `saas-mvp102-upg-net-${suffix}`;
const dbContainer = `saas-mvp102-upg-db-${suffix}`;
const password = crypto.randomBytes(16).toString('hex');
const targetDb = 'saas_mvp102_upgrade';

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function sql(database, statement) {
  return run(
    'docker',
    ['exec', '-i', dbContainer, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
    { input: statement },
  ).trim();
}

async function waitReady() {
  for (let i = 0; i < 90; i += 1) {
    try {
      const comm = run('docker', ['exec', dbContainer, 'cat', '/proc/1/comm']).trim();
      const ready = run('docker', ['exec', dbContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
      if (comm === '.postgres-wrapp' && ready.includes('accepting connections')) return;
    } catch {
      // aguarda inicialização
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('PostgreSQL container did not become ready in time');
}

(async () => {
  try {
    run('docker', ['network', 'create', '--internal', network]);
    run('docker', [
      'run',
      '-d',
      '--name',
      dbContainer,
      '--network',
      network,
      '--memory',
      '1g',
      '--tmpfs',
      '/var/lib/postgresql/data:rw,size=512m',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      'supabase/postgres:17.11.0.011',
    ]);
    await waitReady();

    run('docker', [
      'exec',
      dbContainer,
      'psql',
      '-X',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'supabase_admin',
      '-d',
      'template1',
      '-c',
      `CREATE DATABASE ${targetDb} TEMPLATE template0`,
    ]);

    const authSchema = run('docker', [
      'exec',
      dbContainer,
      'pg_dump',
      '-s',
      '-U',
      'supabase_admin',
      '-n',
      'auth',
      'postgres',
    ]);
    sql(targetDb, authSchema);
    sql(
      targetDb,
      `
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY,
        name text,
        public boolean,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE SCHEMA IF NOT EXISTS extensions;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      `,
    );

    const migDir = path.join(root, 'supabase', 'migrations');
    const allMigs = fs
      .readdirSync(migDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const pre29Migs = allMigs.filter((f) => f < '20261115180000_');
    const mvp102Mig = '20261115180000_mvp10_2_external_order_reconciliation.sql';
    if (pre29Migs.length !== 28 || !allMigs.includes(mvp102Mig)) {
      throw new Error(`Expected 28 pre-MVP-10.2 migrations + ${mvp102Mig}, found pre=${pre29Migs.length}`);
    }

    for (const file of pre29Migs) {
      sql(targetDb, fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    // Seed realista pré-migration (equivalente ao estado de DEV após migration #28)
    sql(
      targetDb,
      `
      INSERT INTO auth.users (id, email)
      VALUES ('11111111-1111-4111-8111-111111111111', 'owner@kigula-test.invalid')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.tenants (id, name, slug, status)
      VALUES ('22222222-2222-4222-8222-222222222222', 'Kigula Test', 'kigula-test', 'active');

      INSERT INTO public.stores (id, tenant_id, name, slug, status)
      VALUES ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'Kigula Matriz', 'matriz', 'active');

      INSERT INTO public.customers (id, tenant_id, name, phone)
      VALUES ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', 'Cliente Teste', '11999990000');

      INSERT INTO public.delivery_zones (id, tenant_id, store_id, name, fee_cents, active, position)
      VALUES ('55555555-5555-4555-8555-555555555555', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', 'Centro', 600, true, 0);

      INSERT INTO public.delivery_areas (
        id, tenant_id, store_id, name, effect, kind, center, radius_meters, priority, fee_cents, active, created_by, updated_by
      ) VALUES (
        '55555555-5555-4555-8555-555555555556',
        '22222222-2222-4222-8222-222222222222',
        '33333333-3333-4333-8333-333333333333',
        'Raio Norte',
        'allow',
        'radius',
        extensions.ST_SetSRID(extensions.ST_MakePoint(-46.6333, -23.5505), 4326),
        3000,
        10,
        800,
        true,
        '11111111-1111-4111-8111-111111111111',
        '11111111-1111-4111-8111-111111111111'
      );

      INSERT INTO public.integration_connections (id, tenant_id, store_id, provider, status, environment, mode, enabled)
      VALUES ('66666666-6666-4666-8666-666666666666', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '99food', 'connected', 'production', 'live_api', true);

      -- Pedidos preexistentes antes da migration 29 (storefront pickup, storefront zona, storefront area geo, pos, 99food)
      INSERT INTO public.orders (
        id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
        customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
        payment_method, payment_status, operational_status
      ) VALUES
      (
        'aaaaaaaa-0001-4000-8000-000000000001',
        '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
        1, gen_random_uuid(), repeat('a', 64),
        'storefront', 'pickup', NULL, NULL, NULL, NULL,
        'Pickup Legado', '11999990001', 2500, 0, 0, 2500,
        'pix', 'pending', 'accepted'
      ),
      (
        'aaaaaaaa-0002-4000-8000-000000000002',
        '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
        2, gen_random_uuid(), repeat('b', 64),
        'storefront', 'delivery', '55555555-5555-4555-8555-555555555555', NULL, 'Centro', '{"street":"Rua A"}'::jsonb,
        'Zona Legado', '11999990002', 3000, 600, 0, 3600,
        'cash', 'pending', 'accepted'
      ),
      (
        'aaaaaaaa-0003-4000-8000-000000000003',
        '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444',
        3, gen_random_uuid(), repeat('c', 64),
        'storefront', 'delivery', NULL, '55555555-5555-4555-8555-555555555556', 'Raio Norte', '{"street":"Rua B"}'::jsonb,
        'Area Geo Legado', '11999990003', 3200, 800, 0, 4000,
        'card', 'pending', 'accepted'
      ),
      (
        'aaaaaaaa-0004-4000-8000-000000000004',
        '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', NULL,
        4, gen_random_uuid(), repeat('d', 64),
        'pos', 'pickup', NULL, NULL, NULL, NULL,
        'PDV Legado', 'Balcão', 1500, 0, 0, 1500,
        'cash', 'paid', 'delivered'
      );
      `,
    );

    const preConstraints = sql(
      targetDb,
      `SELECT conname FROM pg_constraint WHERE conrelid = 'public.orders'::regclass AND contype = 'c' ORDER BY conname;`,
    ).split('\n');

    // Aplica migration #29 exatamente como ocorrerá na promoção para DEV
    sql(targetDb, fs.readFileSync(path.join(migDir, mvp102Mig), 'utf8'));

    const postConstraints = sql(
      targetDb,
      `SELECT conname FROM pg_constraint WHERE conrelid = 'public.orders'::regclass AND contype = 'c' ORDER BY conname;`,
    ).split('\n');

    // Confirma que constraints não relacionadas (como orders_fulfillment_check) permaneceram intactas
    if (!postConstraints.includes('orders_fulfillment_check')) {
      throw new Error('orders_fulfillment_check was unexpectedly dropped!');
    }
    if (!postConstraints.includes('orders_fulfillment_delivery_check')) {
      throw new Error('orders_fulfillment_delivery_check missing after upgrade!');
    }
    if (!postConstraints.includes('orders_source_check')) {
      throw new Error('orders_source_check missing after upgrade!');
    }

    // Valida todas as constraints do checkout direto + marketplace e todos os fluxos de cancelamento/reembolso em PostgreSQL real
    const verificationResult = sql(
      targetDb,
      `
      DO $$
      DECLARE
        v_tenant uuid := '22222222-2222-4222-8222-222222222222';
        v_store uuid := '33333333-3333-4333-8333-333333333333';
        v_conn uuid := '66666666-6666-4666-8666-666666666666';
        v_actor uuid := '11111111-1111-4111-8111-111111111111';
        v_customer uuid := '44444444-4444-4444-8444-444444444444';
        v_zone uuid := '55555555-5555-4555-8555-555555555555';
        v_area uuid := '55555555-5555-4555-8555-555555555556';
        v_order_id uuid;
        v_res jsonb;
        v_order public.orders%ROWTYPE;
        v_payrec public.payment_records%ROWTYPE;
        v_ext public.integration_external_orders%ROWTYPE;
        v_refund_ev_count integer;
        v_cancel_ev_count integer;
        v_cash_session_id uuid;
        v_quote_id uuid := '66666666-6666-4666-8666-666666666677';
        v_cat_id uuid := '77777777-7777-4777-8777-777777777771';
        v_prod_id uuid := '77777777-7777-4777-8777-777777777772';
        v_var_id uuid := '77777777-7777-4777-8777-777777777773';
        v_ing_id uuid := '77777777-7777-4777-8777-777777777774';
        v_recipe_id uuid := '77777777-7777-4777-8777-777777777775';
        v_bal_qty bigint;
        v_rev_mov_count integer;
      BEGIN
        -- 1. Pickup direto válido (sem endereço/zona/área e taxa = 0)
        INSERT INTO public.orders (
          tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
          customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
        ) VALUES (
          v_tenant, v_store, v_customer, 10, gen_random_uuid(), repeat('1', 64),
          'storefront', 'pickup', NULL, NULL, NULL, NULL,
          'Pickup Novo', '11999990010', 2000, 0, 0, 2000, 'pix'
        );

        -- 2. Pickup storefront COM endereço deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 11, gen_random_uuid(), repeat('2', 64),
            'storefront', 'pickup', '{"street":"Proibida"}'::jsonb,
            'Pickup Invalido', '11999990011', 2000, 0, 0, 2000, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_storefront_pickup_with_address';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 3. Pickup POS COM taxa > 0 ou area_id deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_area_id,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, 12, gen_random_uuid(), repeat('3', 64),
            'pos', 'pickup', v_area,
            'POS Invalido', 'Balcão', 2000, 500, 0, 2500, 'cash'
          );
          RAISE EXCEPTION 'expected_check_violation_for_pos_pickup_with_area_and_fee';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 4. Delivery direto por delivery_area_id COM delivery_zone_id = NULL e delivery_zone_name = NULL deve FUNCIONAR
        INSERT INTO public.orders (
          tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
          customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
        ) VALUES (
          v_tenant, v_store, v_customer, 13, gen_random_uuid(), repeat('4', 64),
          'storefront', 'delivery', NULL, v_area, NULL, '{"street":"Av Geo, 100"}'::jsonb,
          'Delivery Geo', '11999990013', 3000, 800, 0, 3800, 'pix'
        );

        -- 4b. Delivery direto por delivery_zone_id SEM delivery_zone_name deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 130, gen_random_uuid(), repeat('a', 64),
            'storefront', 'delivery', v_zone, NULL, NULL, '{"street":"Av Zona Sem Nome"}'::jsonb,
            'Delivery Zona Sem Nome', '11999990130', 3000, 600, 0, 3600, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_zone_delivery_missing_name';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 4c. Delivery direto por delivery_area_id SEM delivery_address deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 131, gen_random_uuid(), repeat('b', 64),
            'storefront', 'delivery', NULL, v_area, NULL, NULL,
            'Delivery Area Sem Endereco', '11999990131', 3000, 800, 0, 3800, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_area_delivery_missing_address';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 4d. Delivery direto por delivery_area_id COM taxa negativa deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 132, gen_random_uuid(), repeat('c', 64),
            'storefront', 'delivery', NULL, v_area, NULL, '{"street":"Av Geo, 200"}'::jsonb,
            'Delivery Area Taxa Negativa', '11999990132', 3000, -1, 0, 2999, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_area_delivery_negative_fee';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 5. Delivery direto por delivery_zone_id deve FUNCIONAR
        INSERT INTO public.orders (
          tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
          customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
        ) VALUES (
          v_tenant, v_store, v_customer, 14, gen_random_uuid(), repeat('5', 64),
          'storefront', 'delivery', v_zone, NULL, 'Centro', '{"street":"Av Centro, 50"}'::jsonb,
          'Delivery Zona', '11999990014', 3000, 600, 0, 3600, 'pix'
        );

        -- 6. Delivery direto SEM delivery_address deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_zone_id, delivery_zone_name, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 15, gen_random_uuid(), repeat('6', 64),
            'storefront', 'delivery', v_zone, 'Centro', NULL,
            'Delivery Sem Endereco', '11999990015', 3000, 600, 0, 3600, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_direct_delivery_missing_address';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 7. Delivery direto SEM zone e SEM area deve FALHAR (23514)
        BEGIN
          INSERT INTO public.orders (
            tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, delivery_zone_id, delivery_area_id, delivery_zone_name, delivery_address,
            customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
          ) VALUES (
            v_tenant, v_store, v_customer, 16, gen_random_uuid(), repeat('7', 64),
            'storefront', 'delivery', NULL, NULL, 'Centro', '{"street":"Rua Sem Zona"}'::jsonb,
            'Delivery Sem Cobertura', '11999990016', 3000, 600, 0, 3600, 'pix'
          );
          RAISE EXCEPTION 'expected_check_violation_for_direct_delivery_missing_coverage';
        EXCEPTION WHEN check_violation THEN
          NULL;
        END;

        -- 8. Pedido marketplace 99food & futuro ifood (LGPD null address / unknown ownership + pickup) devem FUNCIONAR
        INSERT INTO public.orders (
          tenant_id, store_id, order_number, idempotency_key, request_hash,
          source, external_provider, external_order_id, fulfillment_type, delivery_ownership, delivery_address,
          customer_name, customer_phone, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method
        ) VALUES (
          v_tenant, v_store, 17, gen_random_uuid(), repeat('8', 64),
          'ifood', 'ifood', 'ifood-ext-1', 'delivery', 'unknown', NULL,
          'Cliente iFood', NULL, 4000, 500, 0, 4500, 'pix'
        );

        -- Garante contador coerente após inserts manuais de pedidos diretos
        INSERT INTO public.store_order_counters (tenant_id, store_id, next_number)
        VALUES (v_tenant, v_store, 100)
        ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = 100;

        -- 5b. Fluxo REAL da RPC public.create_public_order em modo SHADOW/geográfico (delivery_area_id com delivery_zone_name NULL)
        INSERT INTO public.store_order_settings (tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled)
        VALUES (v_tenant, v_store, true, true, true, true, true)
        ON CONFLICT (tenant_id, store_id) DO NOTHING;

        INSERT INTO public.delivery_area_modes (tenant_id, store_id, mode)
        VALUES (v_tenant, v_store, 'SHADOW')
        ON CONFLICT (store_id) DO UPDATE SET mode = 'SHADOW';

        INSERT INTO public.delivery_quotes (
          id, tenant_id, store_id, mode, address_hash, normalized_address,
          geocoded_longitude, geocoded_latitude, geocode_provider, geocode_precision,
          covered, decision, area_id, area_name, rule_kind, rule_version, priority, fee_cents
        ) VALUES (
          v_quote_id, v_tenant, v_store, 'SHADOW', repeat('9', 64),
          '{"street":"Av Geo RPC","number":"100","city":"São Paulo","state":"SP"}'::jsonb,
          -46.6333, -23.5505, 'geoapify', 'rooftop',
          true, 'allowed', v_area, 'Raio Norte', 'radius', 1, 10, 800
        );

        v_res := public.create_public_order(
          v_tenant,
          v_store,
          gen_random_uuid(),
          repeat('f', 64),
          jsonb_build_object(
            'fulfillmentType', 'delivery',
            'deliveryQuoteId', v_quote_id::text,
            'deliveryAddressHash', repeat('9', 64),
            'allowGeographicQuoteConfirmation', true,
            'expectedDeliveryFeeCents', 800,
            'deliveryAddress', jsonb_build_object('street', 'Av Geo RPC', 'number', '100', 'city', 'São Paulo', 'state', 'SP'),
            'customerName', 'Cliente Geo RPC',
            'customerPhone', '11999990099',
            'paymentMethod', 'pix',
            'items', jsonb_build_array(
              jsonb_build_object(
                'productName', 'Item Geo',
                'variantName', 'Padrão',
                'quantity', 1,
                'unitPriceCents', 2500,
                'extrasCents', 0,
                'totalCents', 2500
              )
            )
          )
        );
        SELECT * INTO v_order FROM public.orders WHERE id = (v_res->>'id')::uuid;
        IF v_order.source <> 'storefront'
           OR v_order.fulfillment_type <> 'delivery'
           OR v_order.delivery_area_id <> v_area
           OR v_order.delivery_zone_id IS NOT NULL
           OR v_order.delivery_zone_name IS NOT NULL
           OR v_order.delivery_fee_cents <> 800 THEN
          RAISE EXCEPTION 'case_5b_real_geographic_checkout_rpc_mismatch';
        END IF;

        -- Abre sessão de caixa real para validar fluxo físico de confirmação + estorno real
        INSERT INTO public.cash_sessions (tenant_id, store_id, opened_by_user_id, opening_balance_cents, status)
        VALUES (v_tenant, v_store, v_actor, 10000, 'open')
        RETURNING id INTO v_cash_session_id;

        -- ============================================================================
        -- CASO 1 & 4: Pago online no marketplace -> cancelado sem prova -> depois reembolso oficial
        -- ============================================================================
        v_res := public.import_external_marketplace_order(
          v_tenant, v_store, v_conn, '99food', 'ext-online-cancel-1', 'ev-create-online-1',
          jsonb_build_object(
            'subtotalCents', 5000, 'deliveryFeeCents', 0, 'discountCents', 0, 'totalCents', 5000,
            'paymentType', 'platform_online', 'paymentMethod', 'pix',
            'externalPaymentStatus', 'paid', 'collectionResponsibility', 'marketplace',
            'fulfillmentType', 'delivery', 'deliveryOwnership', 'marketplace',
            'autoAccept', true,
            'items', jsonb_build_array(jsonb_build_object('productName', 'Combo 1', 'quantity', 1, 'unitPriceCents', 5000))
          )
        );
        v_order_id := (v_res->>'orderId')::uuid;

        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelado pelo cliente no app', 'ev-cancel-online-1', false
        );

        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT * INTO v_payrec FROM public.payment_records WHERE order_id = v_order_id;
        SELECT * INTO v_ext FROM public.integration_external_orders WHERE order_id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';

        IF v_order.operational_status <> 'canceled'
           OR v_order.payment_status <> 'canceled'
           OR v_order.external_payment_status <> 'refund_pending'
           OR v_order.financial_reconciliation_status <> 'refund_pending'
           OR v_payrec.status <> 'canceled'
           OR v_ext.external_payment_status <> 'refund_pending'
           OR v_refund_ev_count <> 0 THEN
          RAISE EXCEPTION 'case_1_online_cancel_mismatch';
        END IF;

        -- Loja não pode estornar pedido pago online pelo caixa
        BEGIN
          PERFORM public.refund_order_payment(v_tenant, v_store, v_order_id, v_actor, 'Tentativa invalida', gen_random_uuid());
          RAISE EXCEPTION 'expected_marketplace_online_refund_block';
        EXCEPTION WHEN SQLSTATE 'PT409' THEN
          NULL;
        END;

        -- Chegada posterior de comprovação oficial de estorno online
        v_res := public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Reembolso confirmado 99Food', 'ev-refund-online-ok', true
        );
        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT * INTO v_payrec FROM public.payment_records WHERE order_id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';
        IF (v_res->>'noOp')::boolean <> false
           OR v_order.payment_status <> 'refunded'
           OR v_order.external_payment_status <> 'refunded'
           OR v_order.financial_reconciliation_status <> 'refunded'
           OR v_payrec.status <> 'refunded'
           OR v_refund_ev_count <> 0 THEN
          RAISE EXCEPTION 'case_4_online_official_refund_mismatch';
        END IF;

        -- ============================================================================
        -- CASO 2: Pago na loja (confirm_order_payment) -> cancelado externamente -> estorno real posterior
        -- ============================================================================
        v_res := public.import_external_marketplace_order(
          v_tenant, v_store, v_conn, '99food', 'ext-store-cash-1', 'ev-create-store-1',
          jsonb_build_object(
            'subtotalCents', 4200, 'deliveryFeeCents', 0, 'discountCents', 0, 'totalCents', 4200,
            'paymentType', 'store_cash', 'paymentMethod', 'cash',
            'externalPaymentStatus', 'pending', 'collectionResponsibility', 'merchant',
            'fulfillmentType', 'pickup', 'autoAccept', true,
            'items', jsonb_build_array(jsonb_build_object('productName', 'Lanche Cash', 'quantity', 1, 'unitPriceCents', 4200))
          )
        );
        v_order_id := (v_res->>'orderId')::uuid;

        PERFORM public.confirm_order_payment(v_tenant, v_store, v_order_id, v_actor, gen_random_uuid(), 'CASH-OK');
        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelado após entrega paga na loja', 'ev-cancel-store-paid-1', false
        );

        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT * INTO v_payrec FROM public.payment_records WHERE order_id = v_order_id;
        SELECT * INTO v_ext FROM public.integration_external_orders WHERE order_id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';

        IF v_order.operational_status <> 'canceled'
           OR v_order.payment_status <> 'paid'
           OR v_order.external_payment_status <> 'refund_pending'
           OR v_order.financial_reconciliation_status <> 'refund_pending'
           OR v_payrec.status <> 'paid'
           OR v_ext.external_payment_status <> 'refund_pending'
           OR v_refund_ev_count <> 0 THEN
          RAISE EXCEPTION 'case_2_store_paid_cancel_created_fake_refund';
        END IF;

        -- Operador realiza o estorno físico real no caixa (deve funcionar em pedido já canceled + paid)
        PERFORM public.refund_order_payment(
          v_tenant, v_store, v_order_id, v_actor, 'Devolução em dinheiro ao cliente', gen_random_uuid()
        );
        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT * INTO v_payrec FROM public.payment_records WHERE order_id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';
        IF v_order.payment_status <> 'refunded'
           OR v_order.external_payment_status <> 'refunded'
           OR v_order.financial_reconciliation_status <> 'refunded'
           OR v_payrec.status <> 'refunded'
           OR v_refund_ev_count <> 1 THEN
          RAISE EXCEPTION 'case_2b_real_cashier_refund_mismatch';
        END IF;

        -- ============================================================================
        -- CASO 3: Pagamento pendente + cancelado externamente (nunca gera refund)
        -- ============================================================================
        v_res := public.import_external_marketplace_order(
          v_tenant, v_store, v_conn, '99food', 'ext-pending-1', 'ev-create-pending-1',
          jsonb_build_object(
            'subtotalCents', 3000, 'deliveryFeeCents', 0, 'discountCents', 0, 'totalCents', 3000,
            'paymentType', 'store_pos_card', 'paymentMethod', 'card',
            'externalPaymentStatus', 'pending', 'collectionResponsibility', 'merchant',
            'fulfillmentType', 'delivery', 'deliveryOwnership', 'merchant', 'autoAccept', true,
            'items', jsonb_build_array(jsonb_build_object('productName', 'Item Pendente', 'quantity', 1, 'unitPriceCents', 3000))
          )
        );
        v_order_id := (v_res->>'orderId')::uuid;
        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelado antes de pagar', 'ev-cancel-pending-1', false
        );
        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';
        SELECT count(*) INTO v_cancel_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'cancel';
        IF v_order.operational_status <> 'canceled'
           OR v_order.payment_status <> 'canceled'
           OR v_order.external_payment_status <> 'canceled'
           OR v_order.financial_reconciliation_status <> 'canceled'
           OR v_refund_ev_count <> 0
           OR v_cancel_ev_count <> 1 THEN
          RAISE EXCEPTION 'case_3_pending_cancel_mismatch';
        END IF;

        -- ============================================================================
        -- CASO 5: Pagamento desconhecido + cancelado externamente (sem estorno fictício)
        -- ============================================================================
        v_res := public.import_external_marketplace_order(
          v_tenant, v_store, v_conn, '99food', 'ext-unknown-1', 'ev-create-unknown-1',
          jsonb_build_object(
            'subtotalCents', 2500, 'deliveryFeeCents', 0, 'discountCents', 0, 'totalCents', 2500,
            'paymentType', 'unknown', 'paymentMethod', 'pix',
            'externalPaymentStatus', 'unknown', 'collectionResponsibility', 'unknown',
            'fulfillmentType', 'delivery', 'deliveryOwnership', 'unknown', 'autoAccept', true,
            'items', jsonb_build_array(jsonb_build_object('productName', 'Item Unknown', 'quantity', 1, 'unitPriceCents', 2500))
          )
        );
        v_order_id := (v_res->>'orderId')::uuid;
        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelado sem dado financeiro', 'ev-cancel-unknown-1', false
        );
        SELECT * INTO v_order FROM public.orders WHERE id = v_order_id;
        SELECT count(*) INTO v_refund_ev_count FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';
        IF v_order.operational_status <> 'canceled'
           OR v_order.payment_status <> 'canceled'
           OR v_order.external_payment_status <> 'unknown'
           OR v_order.financial_reconciliation_status <> 'unknown'
           OR v_refund_ev_count <> 0 THEN
          RAISE EXCEPTION 'case_5_unknown_cancel_mismatch';
        END IF;

        -- ============================================================================
        -- CASO 6: Estorno de estoque real + idempotência de cancelamento duplicado
        -- ============================================================================
        INSERT INTO public.catalog_categories (id, tenant_id, name, slug)
        VALUES (v_cat_id, v_tenant, 'Lanches', 'lanches');
        INSERT INTO public.catalog_products (id, tenant_id, category_id, name, status)
        VALUES (v_prod_id, v_tenant, v_cat_id, 'Burger Especial', 'active');
        INSERT INTO public.catalog_variants (id, tenant_id, product_id, name, price_cents, active)
        VALUES (v_var_id, v_tenant, v_prod_id, 'Padrão', 3000, true);
        INSERT INTO public.inventory_ingredients (id, tenant_id, name, unit, unit_family, unit_cost_cents)
        VALUES (v_ing_id, v_tenant, 'Pão Brioche', 'unit', 'unit', 500);
        INSERT INTO public.inventory_store_balances (tenant_id, store_id, ingredient_id, current_qty_milli, min_qty_milli)
        VALUES (v_tenant, v_store, v_ing_id, 10000, 0);
        INSERT INTO public.inventory_recipes (id, tenant_id, target_type, variant_id)
        VALUES (v_recipe_id, v_tenant, 'variant', v_var_id);
        INSERT INTO public.inventory_recipe_items (tenant_id, recipe_id, ingredient_id, quantity_milli, unit)
        VALUES (v_tenant, v_recipe_id, v_ing_id, 1000, 'unit');

        v_res := public.import_external_marketplace_order(
          v_tenant, v_store, v_conn, '99food', 'ext-inv-1', 'ev-create-inv-1',
          jsonb_build_object(
            'subtotalCents', 3000, 'deliveryFeeCents', 0, 'discountCents', 0, 'totalCents', 3000,
            'paymentType', 'platform_online', 'paymentMethod', 'pix',
            'externalPaymentStatus', 'paid', 'collectionResponsibility', 'marketplace',
            'fulfillmentType', 'delivery', 'deliveryOwnership', 'platform', 'autoAccept', true,
            'items', jsonb_build_array(
              jsonb_build_object(
                'productId', v_prod_id::text, 'variantId', v_var_id::text,
                'productName', 'Burger Especial', 'variantName', 'Padrão',
                'quantity', 1, 'unitPriceCents', 3000
              )
            )
          )
        );
        v_order_id := (v_res->>'orderId')::uuid;
        SELECT current_qty_milli INTO v_bal_qty
        FROM public.inventory_store_balances
        WHERE store_id = v_store AND ingredient_id = v_ing_id;
        IF v_bal_qty <> 9000 THEN
          RAISE EXCEPTION 'case_6_inventory_consume_mismatch: %', v_bal_qty;
        END IF;

        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelado com estorno de estoque', 'ev-cancel-inv-1', false
        );
        SELECT current_qty_milli INTO v_bal_qty
        FROM public.inventory_store_balances
        WHERE store_id = v_store AND ingredient_id = v_ing_id;
        SELECT count(*) INTO v_rev_mov_count
        FROM public.inventory_movements
        WHERE store_id = v_store AND ingredient_id = v_ing_id AND order_id = v_order_id AND movement_type = 'order_reversal';
        IF v_bal_qty <> 10000 OR v_rev_mov_count <> 1 THEN
          RAISE EXCEPTION 'case_6_inventory_reversal_mismatch: bal=% mov=%', v_bal_qty, v_rev_mov_count;
        END IF;

        PERFORM public.reconcile_external_marketplace_order_status(
          v_tenant, v_store, v_order_id, 'canceled', 'Cancelamento duplicado', 'ev-cancel-inv-dup', false
        );
        SELECT current_qty_milli INTO v_bal_qty
        FROM public.inventory_store_balances
        WHERE store_id = v_store AND ingredient_id = v_ing_id;
        SELECT count(*) INTO v_rev_mov_count
        FROM public.inventory_movements
        WHERE store_id = v_store AND ingredient_id = v_ing_id AND order_id = v_order_id AND movement_type = 'order_reversal';
        SELECT count(*) INTO v_refund_ev_count
        FROM public.payment_events WHERE order_id = v_order_id AND action = 'refund';
        IF v_bal_qty <> 10000 OR v_rev_mov_count <> 1 OR v_refund_ev_count <> 0 THEN
          RAISE EXCEPTION 'case_6_duplicate_cancel_mismatch: bal=% mov=% refund=%', v_bal_qty, v_rev_mov_count, v_refund_ev_count;
        END IF;
      END $$;
      SELECT 'MVP10_2_UPGRADE_VERIFICATION_PASS';
      `,
    );

    if (!verificationResult.includes('MVP10_2_UPGRADE_VERIFICATION_PASS')) {
      throw new Error(`Unexpected SQL verification output: ${verificationResult}`);
    }

    console.log(
      JSON.stringify({
        ok: true,
        pre29MigrationsApplied: pre29Migs.length,
        preConstraintsCount: preConstraints.length,
        postConstraintsCount: postConstraints.length,
        result: 'MVP10_2_UPGRADE_VERIFICATION_PASS',
      }),
    );
  } finally {
    try {
      run('docker', ['rm', '-f', dbContainer]);
    } catch {
      // ignora se não criado
    }
    try {
      run('docker', ['network', 'rm', network]);
    } catch {
      // ignora se não criado
    }
  }
})();
