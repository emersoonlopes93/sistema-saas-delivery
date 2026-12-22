'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const bootstrapSql = require('./lib/supabase-reference-bootstrap.cjs');
const {startDisposable, docker, psql, applyRepositoryMigrations} = require('./lib/disposable-db.cjs');

async function main() {
  const container = `mvp21b-minimum-${process.pid}`;
  const sessions = new Set();
  try {
    await startDisposable(container);
    const migrationDir = path.join(__dirname, '../supabase/migrations');
    const allMigrations = fs.readdirSync(migrationDir).filter((file) => file.endsWith('.sql')).sort();
    const mvp21bMigrations = [
      '20261211090100_mvp21b_storefront_minimum_order.sql',
      '20261211090200_mvp21b_atomic_conversion_rule_stores.sql',
    ];
    const baseline67 = allMigrations.filter((file) => !mvp21bMigrations.includes(file));
    assert.ok(allMigrations.length >= 69, `Expected >= 69 migrations, found ${allMigrations.length}`);
    assert.equal(baseline67.length, allMigrations.length - mvp21bMigrations.length);
    assert.equal(
      applyRepositoryMigrations(container, 'upgrade', { files: baseline67, bootstrapSql }),
      baseline67.length,
    );
    for (const file of mvp21bMigrations) {
      psql(container, 'upgrade', fs.readFileSync(path.join(migrationDir, file), 'utf8'));
    }
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM pg_trigger WHERE tgname='enforce_storefront_minimum_order' AND NOT tgisinternal; ").trim(), '1');
    const startSession = (label, sql) => {
      const child = spawn('docker', ['exec', '-e', `PGAPPNAME=${label}`, '-i', container, 'psql', '-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'upgrade'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      const done = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `psql exited ${code}`)));
      });
      done.catch(() => {});
      const session = { label, child, done, getOutput: () => stdout };
      sessions.add(session);
      child.stdin.end(sql);
      return session;
    };
    const waitForPid = async (label) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const pid = psql(container, 'upgrade', `SELECT pid FROM pg_stat_activity WHERE application_name='${label}' AND backend_type='client backend' LIMIT 1;`).trim();
        if (pid) return Number(pid);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`Session ${label} did not start`);
    };
    const waitForRowLock = async (pid) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const held = psql(container, 'upgrade', `SELECT count(*) FROM pg_locks WHERE pid=${pid} AND locktype='transactionid' AND granted;`).trim();
        if (held !== '0') return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`Session ${pid} did not acquire the rule transaction lock`);
    };
    const waitForBlocking = async (pid, blockerPids, session) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (session.child.exitCode !== null) {
          await session.done;
          throw new Error(`Session ${session.label} exited before blocking`);
        }
        const blockers = psql(container, 'upgrade', `SELECT coalesce(array_to_string(pg_blocking_pids(${pid}), ','), '');`).trim();
        if (blockers.split(',').some((blocker) => blockerPids.includes(Number(blocker)))) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const state = psql(container, 'upgrade', `SELECT coalesce(state,'')||':'||coalesce(wait_event_type,'')||':'||coalesce(wait_event,'')||':'||coalesce(array_to_string(pg_blocking_pids(pid), ','),'') FROM pg_stat_activity WHERE pid=${pid};`).trim();
      throw new Error(`Session ${pid} was not blocked by ${blockerPids.join(',')}; state=${state}`);
    };
    const settle = async (session) => {
      await session.done;
      sessions.delete(session);
    };
    const runLockedRace = async (contenders) => {
      psql(container, 'upgrade', "UPDATE public.mvp21b_concurrency_gate SET release=false WHERE id=1;");
      const holder = startSession('mvp21b-holder', `
        BEGIN;
        SELECT id FROM public.conversion_rules
         WHERE tenant_id='10000000-0000-4000-8000-000000000001'
           AND id='60000000-0000-4000-8000-000000000001'
         FOR UPDATE;
        DO $$ BEGIN
          WHILE NOT (SELECT release FROM public.mvp21b_concurrency_gate WHERE id=1) LOOP
            PERFORM pg_sleep(0.05);
          END LOOP;
        END $$;
        COMMIT;
      `);
      const holderPid = await waitForPid(holder.label);
      await waitForRowLock(holderPid);
      const active = [];
      const activePids = [];
      for (const contender of contenders) {
        const session = startSession(contender.label, contender.sql);
        const pid = await waitForPid(contender.label);
        await waitForBlocking(pid, [holderPid, ...activePids], session);
        active.push(session);
        activePids.push(pid);
      }
      psql(container, 'upgrade', "UPDATE public.mvp21b_concurrency_gate SET release=true WHERE id=1;");
      const holderOutcome = await Promise.allSettled([holder.done]);
      sessions.delete(holder);
      const outcomes = await Promise.allSettled(active.map((session) => session.done));
      active.forEach((session) => sessions.delete(session));
      assert.equal(holderOutcome[0].status, 'fulfilled');
      return outcomes;
    };
    psql(container, 'upgrade', `
      INSERT INTO tenants(id,name,slug) VALUES ('10000000-0000-4000-8000-000000000001','Teste','teste-minimo');
      INSERT INTO tenants(id,name,slug) VALUES ('10000000-0000-4000-8000-000000000002','Teste outro tenant','teste-minimo-outro');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Teste','teste','{"minOrderAmount":30}');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Teste 2','teste-2','{"minOrderAmount":30}');
      INSERT INTO stores(id,tenant_id,name,slug,settings) VALUES ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000002','Teste outro tenant','teste-outro','{"minOrderAmount":30}');
      UPDATE public.store_operating_status SET manual_override = 'open';
      INSERT INTO customers(id,tenant_id,name,phone) VALUES ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Cliente teste','11999999999');
      INSERT INTO catalog_categories(id,tenant_id,name,slug) VALUES ('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Categoria teste','categoria-teste');
      INSERT INTO catalog_products(id,tenant_id,category_id,name,status) VALUES ('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','Produto teste','active');
      INSERT INTO catalog_categories(id,tenant_id,name,slug) VALUES ('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Categoria outro tenant','categoria-outro');
      INSERT INTO catalog_products(id,tenant_id,category_id,name,status) VALUES ('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','Produto outro tenant','active');
      INSERT INTO conversion_rules(id,tenant_id,name,kind,placement,status,target_product_id) VALUES ('60000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Regra teste','cross_sell','cart','active','50000000-0000-4000-8000-000000000001');
      INSERT INTO conversion_rules(id,tenant_id,name,kind,placement,status,target_product_id) VALUES ('60000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Regra outro tenant','cross_sell','cart','active','50000000-0000-4000-8000-000000000002');
      INSERT INTO conversion_rule_stores(tenant_id,rule_id,store_id) VALUES ('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001');
      SELECT set_conversion_rule_stores(
        '10000000-0000-4000-8000-000000000001',
        '60000000-0000-4000-8000-000000000001',
        ARRAY['20000000-0000-4000-8000-000000000002']::uuid[]
      );
      DO $$ BEGIN
        BEGIN
          PERFORM set_conversion_rule_stores(
            '10000000-0000-4000-8000-000000000001',
            '60000000-0000-4000-8000-000000000001',
            ARRAY['20000000-0000-4000-8000-000000000002','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[]
          );
          RAISE EXCEPTION 'invalid_store_update_was_accepted';
        EXCEPTION WHEN others THEN
          IF SQLERRM <> 'invalid_store_for_conversion_rule' THEN RAISE; END IF;
        END;
      END $$;
      DO $$ BEGIN
        BEGIN
          PERFORM set_conversion_rule_stores(
            '10000000-0000-4000-8000-000000000001',
            '60000000-0000-4000-8000-000000000002',
            ARRAY['20000000-0000-4000-8000-000000000001']::uuid[]
          );
          RAISE EXCEPTION 'cross_tenant_rule_update_was_accepted';
        EXCEPTION WHEN others THEN
          IF SQLERRM <> 'rule_not_found' THEN RAISE; END IF;
        END;
      END $$;
      DO $$ BEGIN
        BEGIN
          PERFORM set_conversion_rule_stores(
            '10000000-0000-4000-8000-000000000001',
            '60000000-0000-4000-8000-000000000001',
            ARRAY['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']::uuid[]
          );
          RAISE EXCEPTION 'unknown_store_update_was_accepted';
        EXCEPTION WHEN others THEN
          IF SQLERRM <> 'invalid_store_for_conversion_rule' THEN RAISE; END IF;
        END;
      END $$;
      DO $$ BEGIN
        BEGIN
          PERFORM set_conversion_rule_store_applicability(
            '10000000-0000-4000-8000-000000000001',
            '60000000-0000-4000-8000-000000000001',
            '20000000-0000-4000-8000-000000000003',
            true
          );
          RAISE EXCEPTION 'cross_tenant_store_update_was_accepted';
        EXCEPTION WHEN others THEN
          IF SQLERRM <> 'invalid_store_for_conversion_rule' THEN RAISE; END IF;
        END;
      END $$;
      ALTER TABLE orders DISABLE TRIGGER USER;
      ALTER TABLE orders ENABLE TRIGGER enforce_storefront_minimum_order;
      DO $$ DECLARE rejected boolean := false; BEGIN
        BEGIN
          INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,promotion_snapshot,payment_method)
          VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',1,gen_random_uuid(),repeat('a',64),'storefront','pickup','Cliente teste','11999999999',3100,200,2900,'{"type":"coupon"}','cash');
        EXCEPTION WHEN raise_exception THEN rejected := SQLERRM = 'store_minimum_order_not_met'; END;
        IF NOT rejected THEN RAISE EXCEPTION 'minimum was not enforced'; END IF;
        INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,promotion_snapshot,payment_method)
        VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',2,gen_random_uuid(),repeat('b',64),'storefront','pickup','Cliente teste','11999999999',3000,1000,2000,'{"type":"cashback"}','cash');
        INSERT INTO orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,payment_method)
        VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',3,gen_random_uuid(),repeat('c',64),'pos','pickup','Cliente teste','11999999999',100,0,100,'cash');
      END $$;
    `);
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001' AND store_id='20000000-0000-4000-8000-000000000002'; ").trim(), '1');
    psql(container, 'upgrade', "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',ARRAY['20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002']::uuid[]);");
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim(), '1');
    psql(container, 'upgrade', "CREATE TABLE public.mvp21b_concurrency_gate(id integer PRIMARY KEY, release boolean NOT NULL); INSERT INTO public.mvp21b_concurrency_gate VALUES (1,false);");
    psql(container, 'upgrade', "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',NULL::uuid[]);");
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim(), '0');
    psql(container, 'upgrade', "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',ARRAY['20000000-0000-4000-8000-000000000002']::uuid[]);");
    const twoGlobals = await runLockedRace([
      { label: 'mvp21b-global-a', sql: "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',ARRAY['20000000-0000-4000-8000-000000000001']::uuid[]);" },
      { label: 'mvp21b-global-b', sql: "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',ARRAY['20000000-0000-4000-8000-000000000002']::uuid[]);" },
    ]);
    assert.ok(twoGlobals.every((outcome) => outcome.status === 'fulfilled'));
    const concurrentSet = psql(container, 'upgrade', "SELECT array_agg(store_id::text ORDER BY store_id) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim();
    assert.equal(concurrentSet, '{20000000-0000-4000-8000-000000000002}', 'the second global replacement must be the final exact set');

    const globalVsIndividual = await runLockedRace([
      { label: 'mvp21b-global-vs-individual', sql: "SELECT set_conversion_rule_stores('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',ARRAY['20000000-0000-4000-8000-000000000001']::uuid[]);" },
      { label: 'mvp21b-individual-remove', sql: "SELECT set_conversion_rule_store_applicability('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',false);" },
    ]);
    assert.ok(globalVsIndividual.every((outcome) => outcome.status === 'fulfilled'));
    assert.equal(psql(container, 'upgrade', "SELECT array_agg(store_id::text ORDER BY store_id) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim(), '{20000000-0000-4000-8000-000000000001}');

    const revision = psql(container, 'upgrade', "SELECT revision FROM public.conversion_rules WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';").trim();
    const editRace = await runLockedRace([
      { label: 'mvp21b-individual-add', sql: "SELECT set_conversion_rule_store_applicability('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',true);" },
      { label: 'mvp21b-save-edit', sql: `SELECT save_conversion_rule('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001',${revision},NULL,'{"name":"Regra teste concorrente","description":null,"kind":"cross_sell","placement":"cart","priority":100,"triggerProductId":null,"triggerVariantId":null,"triggerCategoryId":null,"triggerCartProductIds":[],"triggerMinCartCents":null,"triggerMaxCartCents":null,"targetProductId":"50000000-0000-4000-8000-000000000001","targetVariantId":null,"actionMode":"add","preserveModifiers":true,"headline":null,"schedule":{}}'::jsonb,NULL);` },
    ]);
    assert.ok(editRace.every((outcome) => outcome.status === 'fulfilled'));
    assert.equal(psql(container, 'upgrade', "SELECT name FROM public.conversion_rules WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';").trim(), 'Regra teste concorrente');
    assert.equal(psql(container, 'upgrade', "SELECT array_agg(store_id::text ORDER BY store_id) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim(), '{20000000-0000-4000-8000-000000000001,20000000-0000-4000-8000-000000000002}');

    psql(container, 'upgrade', "UPDATE public.conversion_rules SET status='active', revision=revision+1 WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';");
    const individualBeforeArchive = await runLockedRace([
      { label: 'mvp21b-individual-before-archive', sql: "SELECT set_conversion_rule_store_applicability('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',false);" },
      { label: 'mvp21b-archive-after-individual', sql: "UPDATE public.conversion_rules SET status='archived', revision=revision+1 WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';" },
    ]);
    assert.ok(individualBeforeArchive.every((outcome) => outcome.status === 'fulfilled'));
    assert.equal(psql(container, 'upgrade', "SELECT status FROM public.conversion_rules WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';").trim(), 'archived');
    assert.equal(psql(container, 'upgrade', "SELECT count(*) FROM public.conversion_rule_stores WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND rule_id='60000000-0000-4000-8000-000000000001';").trim(), '1');

    psql(container, 'upgrade', "UPDATE public.conversion_rules SET status='active', revision=revision+1 WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001'; INSERT INTO public.conversion_rule_stores(tenant_id,rule_id,store_id) VALUES ('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002') ON CONFLICT DO NOTHING;");
    psql(container, 'upgrade', "UPDATE public.mvp21b_concurrency_gate SET release=false WHERE id=1;");
    const archiveSession = startSession('mvp21b-archive-first', "BEGIN; UPDATE public.conversion_rules SET status='archived', revision=revision+1 WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001'; DO $$ BEGIN WHILE NOT (SELECT release FROM public.mvp21b_concurrency_gate WHERE id=1) LOOP PERFORM pg_sleep(0.05); END LOOP; END $$; COMMIT;");
    const archivePid = await waitForPid(archiveSession.label);
    await waitForRowLock(archivePid);
    const individualSession = startSession('mvp21b-individual-after-archive', "SELECT set_conversion_rule_store_applicability('10000000-0000-4000-8000-000000000001','60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002',false);");
    const individualPid = await waitForPid(individualSession.label);
    await waitForBlocking(individualPid, [archivePid], individualSession);
    psql(container, 'upgrade', "UPDATE public.mvp21b_concurrency_gate SET release=true WHERE id=1;");
    const reverseArchiveRace = await Promise.allSettled([archiveSession.done, individualSession.done]);
    sessions.delete(archiveSession);
    sessions.delete(individualSession);
    assert.equal(reverseArchiveRace[0].status, 'fulfilled');
    assert.equal(reverseArchiveRace[1].status, 'rejected');
    assert.match(reverseArchiveRace[1].reason.message, /rule_archived/);
    assert.equal(psql(container, 'upgrade', "SELECT status FROM public.conversion_rules WHERE tenant_id='10000000-0000-4000-8000-000000000001' AND id='60000000-0000-4000-8000-000000000001';").trim(), 'archived');
    const migrationCount = fs.readdirSync(path.join(__dirname, '../supabase/migrations')).filter((file) => file.endsWith('.sql')).length;
    assert.equal(applyRepositoryMigrations(container, 'clean', {bootstrapSql}), migrationCount);
    console.log(`PASS PostgreSQL 17.11: instalação limpa ${migrationCount} e ensaio real de upgrade 67->69 com pedido minimum order and atomic RPC`);
  } finally {
    const cleanupErrors = [];
    for (const session of sessions) {
      try {
        psql(container, 'upgrade', `SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE application_name='${session.label}';`);
        session.child.kill();
      } catch (error) {
        cleanupErrors.push(`${session.label}: ${error.message}`);
      }
    }
    try {
      if (docker(['ps', '-aq', '--filter', `name=^/${container}$`]).trim()) docker(['rm', '-f', '-v', container]);
    } catch (error) {
      cleanupErrors.push(error.message);
    }
    if (docker(['ps', '-aq', '--filter', `name=^/${container}$`]).trim()) cleanupErrors.push('residual container');
    if (cleanupErrors.length) console.error('CLEANUP_FAILURE:', cleanupErrors.join('; '));
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
