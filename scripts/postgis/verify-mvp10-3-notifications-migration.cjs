// Verificação real de upgrade da 30ª migration (MVP-10.3) sobre as 29 migrations anteriores em PostgreSQL/PostGIS descartável.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const suffix = `${process.pid}-${Date.now()}`;
const network = `saas-mvp103-upg-net-${suffix}`;
const dbContainer = `saas-mvp103-upg-db-${suffix}`;
const password = crypto.randomBytes(16).toString('hex');
const targetDb = 'saas_mvp103_upgrade';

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

    const mvp103Mig = '20261116000000_mvp10_3_operational_notifications_engine.sql';
    const pre30Migs = allMigs.filter((f) => f < '20261116000000_');
    if (pre30Migs.length !== 29 || !allMigs.includes(mvp103Mig)) {
      throw new Error(`Expected 29 pre-MVP-10.3 migrations + ${mvp103Mig}, found pre=${pre30Migs.length}`);
    }

    for (const file of pre30Migs) {
      sql(targetDb, fs.readFileSync(path.join(migDir, file), 'utf8'));
    }

    // Seed pré-migration #30
    sql(
      targetDb,
      `
      INSERT INTO auth.users (id, email)
      VALUES
        ('11111111-1111-4111-8111-111111111111', 'owner@kigula-test.invalid'),
        ('11111111-1111-4111-8111-111111111112', 'attendant@kigula-test.invalid')
      ON CONFLICT DO NOTHING;

      INSERT INTO public.tenants (id, name, slug, status)
      VALUES
        ('22222222-2222-4222-8222-222222222222', 'Kigula Test', 'kigula-test', 'active'),
        ('22222222-2222-4222-8222-222222222229', 'Outro Tenant', 'outro-tenant', 'active');

      INSERT INTO public.stores (id, tenant_id, name, slug, status)
      VALUES
        ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222', 'Kigula Matriz', 'matriz', 'active'),
        ('33333333-3333-4333-8333-333333333334', '22222222-2222-4222-8222-222222222222', 'Kigula Filial 2', 'filial-2', 'active'),
        ('33333333-3333-4333-8333-333333333339', '22222222-2222-4222-8222-222222222229', 'Loja Outro Tenant', 'outra-loja', 'active');

      INSERT INTO public.customers (id, tenant_id, name, phone)
      VALUES ('44444444-4444-4444-8444-444444444444', '22222222-2222-4222-8222-222222222222', 'Cliente Teste', '11999990000');

      INSERT INTO public.integration_connections (id, tenant_id, store_id, provider, status, environment, mode, enabled)
      VALUES ('66666666-6666-4666-8666-666666666666', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '99food', 'connected', 'production', 'live_api', true);
      `,
    );

    // Aplica a 30ª migration exatamente como em ambiente limpo/DEV
    sql(targetDb, fs.readFileSync(path.join(migDir, mvp103Mig), 'utf8'));

    // Verifica estrutura, RLS, REVOKE, FKs multi-loja/multi-tenant, trigger transacional e atomicidade
    const verificationResult = sql(
      targetDb,
      `
      CREATE FUNCTION pg_temp.force_operational_notif_fail()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $fn$
      BEGIN
        IF current_setting('app.force_notif_failure', true) = 'on' THEN
          RAISE EXCEPTION 'Forced operational_notifications persistence failure';
        END IF;
        RETURN NEW;
      END;
      $fn$;

      CREATE TRIGGER trigger_test_force_notif_failure
        BEFORE INSERT OR UPDATE ON public.operational_notifications
        FOR EACH ROW
        EXECUTE FUNCTION pg_temp.force_operational_notif_fail();

      DO $$
      DECLARE
        v_tenant uuid := '22222222-2222-4222-8222-222222222222';
        v_tenant_2 uuid := '22222222-2222-4222-8222-222222222229';
        v_store uuid := '33333333-3333-4333-8333-333333333333';
        v_store_2 uuid := '33333333-3333-4333-8333-333333333334';
        v_store_other_tenant uuid := '33333333-3333-4333-8333-333333333339';
        v_customer uuid := '44444444-4444-4444-8444-444444444444';
        v_actor uuid := '11111111-1111-4111-8111-111111111111';
        v_actor_2 uuid := '11111111-1111-4111-8111-111111111112';
        v_conn uuid := '66666666-6666-4666-8666-666666666666';
        v_order_id uuid := '77777777-7777-4777-8777-777777777701';
        v_order_cancel_id uuid := '77777777-7777-4777-8777-777777777702';
        v_order_atomic_fail uuid := '77777777-7777-4777-8777-777777777703';
        v_order_update_fail uuid := '77777777-7777-4777-8777-777777777704';
        v_notif_row public.operational_notifications%ROWTYPE;
        v_cnt integer;
        v_status text;
        v_rls_count integer;
        v_anon_privs integer;
        v_fk_rejected boolean;
        v_rollback_caught boolean;
      BEGIN
        SELECT count(*) INTO v_rls_count
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relname IN ('operational_notifications', 'operational_notification_reads', 'user_operational_alert_preferences')
          AND c.relrowsecurity = true;
        IF v_rls_count <> 3 THEN
          RAISE EXCEPTION 'expected_rls_on_3_tables, got %', v_rls_count;
        END IF;

        SELECT count(*) INTO v_anon_privs
        FROM information_schema.table_privileges
        WHERE table_schema = 'public'
          AND table_name IN ('operational_notifications', 'operational_notification_reads', 'user_operational_alert_preferences')
          AND grantee IN ('anon', 'authenticated', 'PUBLIC');
        IF v_anon_privs <> 0 THEN
          RAISE EXCEPTION 'unexpected_non_service_role_privileges: %', v_anon_privs;
        END IF;

        -- 1. INSERT de pedido pending dispara trigger gerando order.created ativo
        INSERT INTO public.orders (
          id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, fulfillment_type, customer_name, customer_phone,
          subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
          payment_method, payment_status, operational_status
        ) VALUES (
          v_order_id, v_tenant, v_store, v_customer, 701, gen_random_uuid(), repeat('a', 64),
          'storefront', 'pickup', 'Cliente Notif', '11999990701',
          2500, 0, 0, 2500,
          'pix', 'pending', 'pending'
        );

        SELECT * INTO v_notif_row
        FROM public.operational_notifications
        WHERE tenant_id = v_tenant AND store_id = v_store AND order_id = v_order_id AND event_type = 'order.created';
        IF NOT FOUND OR v_notif_row.operational_state <> 'active' OR v_notif_row.requires_acknowledgment <> true THEN
          RAISE EXCEPTION 'trigger_insert_order_created_mismatch';
        END IF;

        -- 2. UPDATE pending -> accepted auto-resolve order.created
        UPDATE public.orders SET operational_status = 'accepted' WHERE id = v_order_id;
        SELECT * INTO v_notif_row
        FROM public.operational_notifications
        WHERE id = v_notif_row.id;
        IF v_notif_row.operational_state <> 'resolved' OR v_notif_row.resolved_at IS NULL THEN
          RAISE EXCEPTION 'trigger_accept_resolve_mismatch: %', v_notif_row.operational_state;
        END IF;

        -- 3. UPDATE accepted -> ready cria order.ready ativo
        UPDATE public.orders SET operational_status = 'preparing' WHERE id = v_order_id;
        UPDATE public.orders SET operational_status = 'ready' WHERE id = v_order_id;
        SELECT count(*) INTO v_cnt
        FROM public.operational_notifications
        WHERE order_id = v_order_id AND event_type = 'order.ready' AND operational_state = 'active';
        IF v_cnt <> 1 THEN
          RAISE EXCEPTION 'trigger_ready_mismatch: %', v_cnt;
        END IF;

        -- 4. UPDATE ready -> delivered auto-resolve order.ready
        UPDATE public.orders SET operational_status = 'delivered' WHERE id = v_order_id;
        SELECT count(*) INTO v_cnt
        FROM public.operational_notifications
        WHERE order_id = v_order_id AND event_type = 'order.ready' AND operational_state = 'resolved';
        IF v_cnt <> 1 THEN
          RAISE EXCEPTION 'trigger_delivered_resolve_mismatch: %', v_cnt;
        END IF;

        -- 5. Cancelamento resolve pendentes e cria order.canceled
        INSERT INTO public.orders (
          id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, external_provider, fulfillment_type, delivery_ownership, customer_name, customer_phone,
          subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
          payment_method, payment_status, operational_status
        ) VALUES (
          v_order_cancel_id, v_tenant, v_store, v_customer, 702, gen_random_uuid(), repeat('b', 64),
          '99food', '99food', 'pickup', NULL, 'Cliente 99Food', '11999990702',
          3500, 0, 0, 3500,
          'pix', 'paid', 'pending'
        );
        UPDATE public.orders SET operational_status = 'canceled' WHERE id = v_order_cancel_id;
        SELECT count(*) INTO v_cnt
        FROM public.operational_notifications
        WHERE order_id = v_order_cancel_id AND event_type = 'order.canceled' AND operational_state = 'active';
        IF v_cnt <> 1 THEN
          RAISE EXCEPTION 'trigger_cancel_created_mismatch: %', v_cnt;
        END IF;
        SELECT count(*) INTO v_cnt
        FROM public.operational_notifications
        WHERE order_id = v_order_cancel_id AND event_type = 'order.created' AND operational_state = 'resolved';
        IF v_cnt <> 1 THEN
          RAISE EXCEPTION 'trigger_cancel_resolved_pending_mismatch: %', v_cnt;
        END IF;

        -- 6. Leitura por usuário + preferências + coluna health de integration_connections + notificação sem order_id (NULL)
        INSERT INTO public.operational_notification_reads (tenant_id, store_id, notification_id, user_id)
        VALUES (v_tenant, v_store, v_notif_row.id, v_actor);

        INSERT INTO public.user_operational_alert_preferences (tenant_id, store_id, user_id, preferences)
        VALUES (v_tenant, v_store, v_actor, '{"soundProfile":"bell_double"}'::jsonb);

        INSERT INTO public.operational_notifications (
          tenant_id, store_id, event_type, origin, priority, order_id, connection_id, provider,
          title, message, target_path, idempotency_key, dedupe_scope_key, operational_state
        ) VALUES (
          v_tenant, v_store, 'integration.degraded', '99food', 'high', NULL, v_conn, '99food',
          'Integração 99Food instável', 'Teste NULL order_id', '/integrations',
          'integration.degraded:test', 'conn:' || v_conn::text || ':degraded', 'active'
        );

        UPDATE public.integration_connections
        SET consecutive_failures = 3, degraded_since = now(), last_recovered_at = NULL
        WHERE id = v_conn;

        -- 7. Integridade multi-loja (mesmo tenant) e multi-tenant: FKs compostas devem rejeitar divergência de store_id/tenant_id
        v_fk_rejected := false;
        BEGIN
          INSERT INTO public.operational_notifications (
            tenant_id, store_id, event_type, origin, priority, order_id,
            title, message, target_path, idempotency_key
          ) VALUES (
            v_tenant, v_store_2, 'order.ready', 'storefront', 'medium', v_order_id,
            'Cross-store same tenant', 'Deve falhar', '/orders', 'cross-store-notif-1'
          );
        EXCEPTION WHEN foreign_key_violation THEN
          v_fk_rejected := true;
        END;
        IF NOT v_fk_rejected THEN
          RAISE EXCEPTION 'expected_fk_rejection_for_same_tenant_cross_store_order';
        END IF;

        v_fk_rejected := false;
        BEGIN
          INSERT INTO public.operational_notifications (
            tenant_id, store_id, event_type, origin, priority, order_id,
            title, message, target_path, idempotency_key
          ) VALUES (
            v_tenant_2, v_store_other_tenant, 'order.ready', 'storefront', 'medium', v_order_id,
            'Cross-tenant notif', 'Deve falhar', '/orders', 'cross-tenant-notif-1'
          );
        EXCEPTION WHEN foreign_key_violation THEN
          v_fk_rejected := true;
        END;
        IF NOT v_fk_rejected THEN
          RAISE EXCEPTION 'expected_fk_rejection_for_cross_tenant_order';
        END IF;

        v_fk_rejected := false;
        BEGIN
          INSERT INTO public.operational_notification_reads (tenant_id, store_id, notification_id, user_id)
          VALUES (v_tenant, v_store_2, v_notif_row.id, v_actor_2);
        EXCEPTION WHEN foreign_key_violation THEN
          v_fk_rejected := true;
        END;
        IF NOT v_fk_rejected THEN
          RAISE EXCEPTION 'expected_fk_rejection_for_same_tenant_cross_store_read';
        END IF;

        v_fk_rejected := false;
        BEGIN
          INSERT INTO public.operational_notification_reads (tenant_id, store_id, notification_id, user_id)
          VALUES (v_tenant_2, v_store_other_tenant, v_notif_row.id, v_actor_2);
        EXCEPTION WHEN foreign_key_violation THEN
          v_fk_rejected := true;
        END;
        IF NOT v_fk_rejected THEN
          RAISE EXCEPTION 'expected_fk_rejection_for_cross_tenant_read';
        END IF;

        -- 8. Trigger transacional (atomicidade): falha forçada em operational_notifications reverte INSERT e UPDATE de pedidos
        INSERT INTO public.orders (
          id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
          source, fulfillment_type, customer_name, customer_phone,
          subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
          payment_method, payment_status, operational_status
        ) VALUES (
          v_order_update_fail, v_tenant, v_store, v_customer, 704, gen_random_uuid(), repeat('d', 64),
          'storefront', 'pickup', 'Cliente Update Rollback', '11999990704',
          2800, 0, 0, 2800,
          'pix', 'pending', 'accepted'
        );

        PERFORM set_config('app.force_notif_failure', 'on', true);

        v_rollback_caught := false;
        BEGIN
          INSERT INTO public.orders (
            id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
            source, fulfillment_type, customer_name, customer_phone,
            subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
            payment_method, payment_status, operational_status
          ) VALUES (
            v_order_atomic_fail, v_tenant, v_store, v_customer, 703, gen_random_uuid(), repeat('c', 64),
            'storefront', 'pickup', 'Cliente Atomic Fail', '11999990703',
            2600, 0, 0, 2600,
            'pix', 'pending', 'pending'
          );
        EXCEPTION WHEN OTHERS THEN
          v_rollback_caught := true;
        END;
        IF NOT v_rollback_caught THEN
          RAISE EXCEPTION 'expected_insert_order_rollback_on_notification_failure';
        END IF;
        SELECT count(*) INTO v_cnt FROM public.orders WHERE id = v_order_atomic_fail;
        IF v_cnt <> 0 THEN
          RAISE EXCEPTION 'expected_atomic_rollback_of_inserted_order, got count=%', v_cnt;
        END IF;

        v_rollback_caught := false;
        BEGIN
          UPDATE public.orders
          SET operational_status = 'ready'
          WHERE id = v_order_update_fail;
        EXCEPTION WHEN OTHERS THEN
          v_rollback_caught := true;
        END;
        IF NOT v_rollback_caught THEN
          RAISE EXCEPTION 'expected_update_order_rollback_on_notification_failure';
        END IF;
        SELECT operational_status INTO v_status FROM public.orders WHERE id = v_order_update_fail;
        IF v_status <> 'accepted' THEN
          RAISE EXCEPTION 'expected_atomic_rollback_of_updated_order_status_to_accepted, got %', v_status;
        END IF;

        PERFORM set_config('app.force_notif_failure', 'off', true);
      END $$;
      DROP TRIGGER IF EXISTS trigger_test_force_notif_failure ON public.operational_notifications;
      SELECT 'MVP10_3_MIGRATION_VERIFICATION_PASS';
      `,
    );

    if (!verificationResult.includes('MVP10_3_MIGRATION_VERIFICATION_PASS')) {
      throw new Error(`Unexpected SQL verification output: ${verificationResult}`);
    }

    console.log(
      JSON.stringify({
        ok: true,
        pre30MigrationsApplied: pre30Migs.length,
        appliedMigration: mvp103Mig,
        result: 'MVP10_3_MIGRATION_VERIFICATION_PASS',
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
