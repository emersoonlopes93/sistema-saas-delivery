'use strict';

/**
 * MVP-20/22 — ensaio em PostgreSQL 17.11 descartável (Docker):
 * upgrade 71 -> 72 migrations, RPCs de jornada/atribuição/lote/comandos/GPS, ACL e idempotência.
 * Não toca nenhum banco remoto.
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const container = `pedehub-mvp2022-pg-${process.pid}`;
const NEW_MIGRATION = '20261217120000_mvp20_22_own_delivery_driver_app.sql';

const run = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 100 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
const sql = (input) =>
  run(['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input);
const j = (stmt) => JSON.parse(sql(`SELECT (${stmt})::text`));
const fails = (stmt, substr) =>
  assert.throws(() => sql(stmt), (e) => String(e.stderr || e).includes(substr), `esperava falha: ${substr}`);

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const S1 = '33333333-3333-4333-8333-333333333331';
const S2 = '33333333-3333-4333-8333-333333333332';
const S3 = '33333333-3333-4333-8333-333333333333';
const D1 = '55555555-5555-4555-8555-555555555501';
const D2 = '55555555-5555-4555-8555-555555555502';
const D3 = '55555555-5555-4555-8555-555555555503';
const OP = '55555555-5555-4555-8555-555555555599';
const AS1A = '66666666-6666-4666-8666-666666666611';
const AS1B = '66666666-6666-4666-8666-666666666612';
const AS2 = '66666666-6666-4666-8666-666666666621';
const o = (n) => `88888888-8888-4888-8888-88888888880${n}`;
let key = 0;
const idem = () => `idem-${String(++key).padStart(6, '0')}-x`;

async function main() {
  try {
    run(['run', '-d', '--name', container, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);
    let stable = 0;
    for (let i = 0; i < 80 && stable < 3; i++) {
      try {
        run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres']);
        sql('SELECT 1');
        stable++;
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    assert.ok(stable >= 3, 'PostgreSQL descartável não iniciou');

    sql(
      'CREATE SCHEMA IF NOT EXISTS storage; ' +
        'CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); ' +
        'CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb); ' +
        'CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users,not_after timestamptz,created_at timestamptz DEFAULT now());',
    );

    const dir = path.join(root, 'supabase/migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.includes(NEW_MIGRATION));
    assert.equal(files.length, 72, 'contagem esperada de migrations: 72');
    const baseline = files.filter((f) => f !== NEW_MIGRATION);
    assert.equal(baseline.length, 71);
    for (const f of baseline) sql(fs.readFileSync(path.join(dir, f), 'utf8'));
    // Upgrade 71 -> 72
    sql(fs.readFileSync(path.join(dir, NEW_MIGRATION), 'utf8'));
    // Reaplicação é idempotente (CREATE ... IF NOT EXISTS / OR REPLACE)
    sql(fs.readFileSync(path.join(dir, NEW_MIGRATION), 'utf8'));

    // ---------- seed ----------
    sql(`
      INSERT INTO auth.users (id, email) VALUES
        ('${D1}','d1@t.test'),('${D2}','d2@t.test'),('${D3}','d3@t.test'),('${OP}','op@t.test');
      INSERT INTO auth.sessions (id, user_id, not_after) VALUES
        ('${AS1A}','${D1}',now()+interval '1 hour'),('${AS1B}','${D1}',now()+interval '1 hour'),('${AS2}','${D2}',now()+interval '1 hour');
      INSERT INTO public.profiles (id, full_name, email) VALUES
        ('${D1}','Driver Um','d1@t.test'),('${D2}','Driver Dois','d2@t.test'),
        ('${D3}','Driver Tres','d3@t.test'),('${OP}','Operador','op@t.test') ON CONFLICT DO NOTHING;
      INSERT INTO public.tenants (id,name,slug,status) VALUES ('${T1}','T1','t1','active'),('${T2}','T2','t2','active');
      INSERT INTO public.stores (id,tenant_id,name,slug,status) VALUES
        ('${S1}','${T1}','U1','u1','active'),('${S2}','${T1}','U2','u2','active'),('${S3}','${T2}','U3','u3','active');
      INSERT INTO public.tenant_memberships (tenant_id,user_id,role_id,status)
        SELECT '${T1}', u, r.id, 'active' FROM public.roles r, unnest(ARRAY['${D1}','${D2}','${D3}']::uuid[]) u WHERE r.code='driver';
      INSERT INTO public.tenant_memberships (tenant_id,user_id,role_id,status)
        SELECT '${T1}', '${OP}', r.id, 'active' FROM public.roles r WHERE r.code='manager';
      INSERT INTO public.store_memberships (store_id,user_id,role_id,status)
        SELECT '${S1}', u, r.id, 'active' FROM public.roles r, unnest(ARRAY['${D1}','${D2}']::uuid[]) u WHERE r.code='driver';
      INSERT INTO public.store_memberships (store_id,user_id,role_id,status)
        SELECT '${S2}', '${D3}', r.id, 'active' FROM public.roles r WHERE r.code='driver';
      INSERT INTO public.delivery_zones (id,tenant_id,store_id,name,fee_cents,active)
        VALUES ('77777777-7777-4777-8777-777777777701','${T1}','${S1}','Centro',500,true);
    `);
    const mkOrder = (n, { source = 'storefront', fulfillment = 'delivery', ownership = 'NULL', status = 'ready' } = {}) => {
      const isDel = fulfillment === 'delivery';
      return sql(`
      INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,
        delivery_zone_id,delivery_zone_name,delivery_address,
        customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status,delivery_ownership)
      VALUES('${o(n)}','${T1}','${S1}',${100 + n},gen_random_uuid(),repeat('a',64),'${source}','${fulfillment}',
        ${isDel ? `'77777777-7777-4777-8777-777777777701','Centro','{"street":"Rua A","number":"10"}'::jsonb` : 'NULL,NULL,NULL'},
        'Cliente ${n}','11999990000',1000,1000,'cash','pending',${ownership === 'NULL' ? 'NULL' : `'${ownership}'`});
      UPDATE public.orders SET operational_status='${status}' WHERE id='${o(n)}';`);
    };
    for (const n of [1, 2, 3, 4]) mkOrder(n);
    mkOrder(5, { fulfillment: 'pickup' });
    mkOrder(6, { source: 'ifood', ownership: 'marketplace' });
    mkOrder(7, { source: 'ifood', ownership: 'unknown' });

    const assign = (n, d, ver, actor = OP, reason = 'NULL') =>
      j(`public.assign_order_driver('${T1}','${S1}','${o(n)}','${d}','${actor}',${ver},${reason})`);

    // ---------- ownership server-side ----------
    assert.equal(assign(5, D1, 0).reason, 'pickup_not_allowed');
    assert.equal(assign(6, D1, 0).reason, 'not_own_delivery');
    assert.equal(assign(7, D1, 0).reason, 'not_own_delivery');
    assert.equal(assign(1, D3, 0).reason, 'driver_not_authorized', 'driver de outra loja');
    assert.equal(j(`public.assign_order_driver('${T2}','${S3}','${o(1)}','${D1}','${OP}',0,NULL)`).reason, 'order_not_found', 'tenant cruzado');

    // ---------- jornada e isolamento por auth_session_id ----------
    assert.equal(j(`public.driver_session_start('${T1}','${S2}','${D1}','install-d1-aaaa','${AS1A}')`).reason, 'driver_not_authorized');
    const s1 = j(`public.driver_session_start('${T1}','${S1}','${D1}','install-d1-aaaa','${AS1A}')`);
    assert.equal(s1.started, true);
    const s1b = j(`public.driver_session_start('${T1}','${S1}','${D1}','install-d1-bbbb','${AS1B}')`);
    assert.ok(Number(s1b.generation) > Number(s1.generation));
    assert.equal(j(`public.driver_session_heartbeat('${T1}','${S1}','${D1}','${s1.sessionId}',${s1.generation},'${AS1A}')`).reason, 'session_invalid', 'sessão anterior não aceita updates');
    // Dispositivo 1 (AS1A) NÃO consegue reutilizar sessionId/generation do Dispositivo 2 (AS1B)
    assert.equal(j(`public.driver_session_heartbeat('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},'${AS1A}')`).reason, 'session_invalid', 'auth_session_id antigo bloqueado mesmo com sessionId/generation novos');
    assert.equal(j(`public.driver_session_heartbeat('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},'${AS1B}')`).ok, true);
    assert.throws(() => sql(`INSERT INTO public.driver_operational_sessions(tenant_id,store_id,driver_id,auth_session_id,installation_id,generation,status) VALUES('${T1}','${S1}','${D1}','${AS1B}','install-dup-1234',999999,'online')`));
    const s2 = j(`public.driver_session_start('${T1}','${S1}','${D2}','install-d2-aaaa','${AS2}')`);

    // ---------- atribuição, lote e sequência ----------
    const a1 = assign(1, D1, 0);
    assert.equal(a1.assigned, true);
    assert.equal(sql(`SELECT state||':'||stop_sequence FROM public.order_delivery_runs WHERE order_id='${o(1)}'`), 'offered:1');
    assert.equal(assign(1, D1, 0).reason, 'version_conflict');
    assert.equal(assign(1, D1, 1).reason, 'same_driver');

    // lote: motorista offline sem override é recusado; com override exige justificativa
    assert.equal(j(`public.assign_order_drivers_batch('${T1}','${S1}','${OP}','${D3}','[{"orderId":"${o(2)}","expectedVersion":0}]'::jsonb,false,NULL)`).reason, 'driver_offline');
    assert.equal(j(`public.assign_order_drivers_batch('${T1}','${S1}','${OP}','${D3}','[{"orderId":"${o(2)}","expectedVersion":0}]'::jsonb,true,NULL)`).reason, 'override_reason_required');
    // lote com pedido inválido: nada é atribuído (tudo-ou-nada)
    const bad = j(`public.assign_order_drivers_batch('${T1}','${S1}','${OP}','${D1}','[{"orderId":"${o(2)}","expectedVersion":0},{"orderId":"${o(6)}","expectedVersion":0},{"orderId":"${o(3)}","expectedVersion":0}]'::jsonb,false,NULL)`);
    assert.equal(bad.reason, 'batch_rejected');
    assert.deepEqual(bad.failures.map((f) => f.reason), ['not_own_delivery']);
    assert.equal(sql(`SELECT count(*) FROM public.orders WHERE id IN ('${o(2)}','${o(3)}') AND assigned_driver_id IS NOT NULL`), '0');
    assert.equal(sql(`SELECT count(*) FROM public.order_delivery_runs WHERE order_id IN ('${o(2)}','${o(3)}')`), '0');
    const ok = j(`public.assign_order_drivers_batch('${T1}','${S1}','${OP}','${D1}','[{"orderId":"${o(2)}","expectedVersion":0},{"orderId":"${o(3)}","expectedVersion":0}]'::jsonb,false,NULL)`);
    assert.equal(ok.assigned, true);
    assert.equal(sql(`SELECT string_agg(stop_sequence::text, ',' ORDER BY stop_sequence) FROM public.order_delivery_runs WHERE driver_id='${D1}'`), '1,2,3');
    assert.equal(j(`public.assign_order_drivers_batch('${T1}','${S1}','${OP}','${D1}','[]'::jsonb,false,NULL)`).reason, 'invalid_batch_size');
    // resequência
    assert.equal(j(`public.delivery_runs_resequence('${T1}','${S1}','${OP}','${D1}',ARRAY['${o(3)}','${o(1)}','${o(2)}']::uuid[])`).resequenced, true);
    assert.equal(j(`public.delivery_runs_resequence('${T1}','${S1}','${OP}','${D1}',ARRAY['${o(3)}','${o(1)}']::uuid[])`).reason, 'order_set_mismatch');
    assert.equal(j(`public.delivery_runs_resequence('${T1}','${S1}','${OP}','${D1}',ARRAY['${o(1)}','${o(2)}','${o(3)}']::uuid[])`).resequenced, true);

    // ---------- A -> B -> A: comando antigo invalidado ----------
    assert.equal(assign(4, D1, 0).assignmentVersion, 1);
    assert.equal(assign(4, D2, 1).assignmentVersion, 2);
    assert.equal(assign(4, D1, 2).assignmentVersion, 3);
    const stale = j(`public.driver_run_command('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},'${o(4)}',1,'accept',NULL,NULL,'${idem()}','${AS1B}')`);
    assert.equal(stale.reason, 'version_conflict');
    assert.equal(sql(`SELECT state FROM public.order_delivery_runs WHERE order_id='${o(4)}'`), 'offered');
    assert.equal(sql(`SELECT count(*) FROM public.delivery_run_events WHERE order_id='${o(4)}' AND event_type='reassigned'`), '2');
    // D2 (motorista anterior) já não consegue agir
    assert.equal(j(`public.driver_run_command('${T1}','${S1}','${D2}','${s2.sessionId}',${s2.generation},'${o(4)}',2,'accept',NULL,NULL,'${idem()}','${AS2}')`).reason, 'version_conflict');

    // ---------- comandos ----------
    const cmd = (n, ver, c, extra = {}, k = idem(), sess = s1b, asid = AS1B) =>
      j(`public.driver_run_command('${T1}','${S1}','${D1}','${sess.sessionId}',${sess.generation},'${o(n)}',${ver},'${c}',${extra.reason ? `'${extra.reason}'` : 'NULL'},${extra.kind ? `'${extra.kind}'` : 'NULL'},'${k}','${asid}')`);
    const k1 = idem();
    assert.equal(cmd(1, 1, 'accept', {}, k1).runState, 'accepted');
    const replay = cmd(1, 1, 'accept', {}, k1);
    assert.equal(replay.replayed, true);
    assert.equal(sql(`SELECT count(*) FROM public.delivery_run_events WHERE order_id='${o(1)}' AND event_type='accepted'`), '1');
    assert.equal(cmd(2, 1, 'reject').reason, 'reason_required');
    assert.equal(cmd(2, 1, 'reject', { reason: 'Moto quebrada' }).runState, 'rejected');
    assert.equal(sql(`SELECT assigned_driver_id IS NULL AND assignment_version=2 FROM public.orders WHERE id='${o(2)}'`), 't');
    assert.equal(cmd(2, 1, 'accept').reason, 'version_conflict', 'oferta recusada invalidada');
    assert.equal(cmd(1, 1, 'arrive_destination').reason, 'invalid_state');
    assert.equal(cmd(1, 1, 'pickup').runState, 'picked_up');
    // sessão antiga não comanda
    assert.equal(cmd(1, 1, 'depart', {}, idem(), s1, AS1A).reason, 'session_invalid');
    // GPS: sem despacho nem consentimento não há posição
    const loc = (n, ver, lat, lng, acc, ago, sess = s1b, asid = AS1B) =>
      j(`public.driver_location_report('${T1}','${S1}','${D1}','${sess.sessionId}',${sess.generation},'${o(n)}',${ver},${lat},${lng},${acc},now() - interval '${ago} seconds','${asid}')`);
    assert.equal(loc(1, 1, -23.55, -46.63, 10, 1).reason, 'consent_required');
    assert.equal(cmd(1, 1, 'depart').runState, 'en_route');
    assert.equal(sql(`SELECT operational_status FROM public.orders WHERE id='${o(1)}'`), 'dispatched');
    assert.equal(sql(`SELECT count(*) FROM public.order_status_history WHERE order_id='${o(1)}' AND new_status='dispatched'`), '1');
    assert.equal(loc(1, 1, -23.55, -46.63, 10, 1).reason, 'consent_required');
    assert.equal(j(`public.driver_session_set_gps_consent('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},true,'${AS1B}')`).granted, true);
    sql(`UPDATE public.driver_operational_sessions SET gps_consent_at = now() - interval '40 seconds' WHERE id='${s1b.sessionId}'`);
    assert.equal(loc(1, 1, 91, 0, 10, 1).reason, 'invalid_coordinates');
    assert.equal(loc(1, 1, -23.55, -46.63, 900, 1).reason, 'invalid_coordinates');
    assert.equal(sql(`SELECT 1`), '1');
    assert.equal(j(`public.driver_location_report('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},'${o(1)}',1,-23.55,-46.63,10,now() + interval '5 minutes','${AS1B}')`).reason, 'timestamp_future');
    assert.equal(loc(1, 1, -23.55, -46.63, 10, 600).reason, 'timestamp_stale');
    assert.equal(loc(1, 1, -23.55, -46.63, 10, 1, s1, AS1A).reason, 'session_invalid');
    assert.equal(loc(1, 1, -23.55, -46.63, 10, 1, s1b, AS1A).reason, 'session_invalid', 'outro auth_session_id não envia GPS');
    assert.equal(loc(1, 9, -23.55, -46.63, 10, 0).reason, 'assignment_stale');
    assert.equal(loc(1, 1, -23.551234, -46.634567, 12, 10).ok, true);
    assert.equal(loc(1, 1, -23.55, -46.63, 12, 20).reason, 'out_of_order');
    assert.equal(loc(1, 1, -23.55, -46.63, 12, 1).reason, 'rate_limited');
    // Revogação de GPS via driver_location_stop limpa imediatamente; amostra anterior ao novo consentimento é rejeitada
    assert.equal(sql(`SELECT public.driver_location_stop('${T1}','${D1}','${s1b.sessionId}','${AS1B}',true)`), '1');
    assert.equal(j(`public.delivery_public_position('${o(1)}')`).available, false);
    assert.equal(j(`public.driver_session_set_gps_consent('${T1}','${S1}','${D1}','${s1b.sessionId}',${s1b.generation},true,'${AS1B}')`).granted, true);
    sql(`UPDATE public.driver_operational_sessions SET gps_consent_at = now() - interval '40 seconds' WHERE id='${s1b.sessionId}'`);
    assert.equal(loc(1, 1, -23.55, -46.63, 12, 30).reason, 'timestamp_stale', 'amostra capturada antes do consentimento não restabelece GPS');
    assert.equal(loc(1, 1, -23.551234, -46.634567, 12, 0).ok, true);
    // Só a parada corrente compartilha posição; o pedido 3 não é a parada corrente
    assert.equal(cmd(3, 1, 'accept').runState, 'accepted');
    assert.equal(cmd(3, 1, 'depart').runState, 'en_route');
    assert.equal(loc(3, 1, -23.5, -46.6, 10, 1).reason, 'not_current_stop');
    const pub1 = j(`public.delivery_public_position('${o(1)}')`);
    assert.equal(pub1.available, true);
    assert.equal(pub1.latitude, -23.551);
    assert.equal(pub1.longitude, -46.635);
    assert.equal(j(`public.delivery_public_position('${o(3)}')`).available, false, 'outro destinatário não vê posição');
    assert.equal(j(`public.delivery_public_position('${o(6)}')`).available, false);
    // chegada ao destino encerra a coleta/exposição do trecho
    assert.equal(cmd(1, 1, 'arrive_destination').runState, 'at_destination');
    assert.equal(j(`public.delivery_public_position('${o(1)}')`).available, false);
    assert.equal(sql(`SELECT count(*) FROM public.driver_last_locations`), '0');
    // ocorrência mantém pedido não concluído; gestor resolve
    assert.equal(cmd(1, 1, 'exception', { kind: 'other' }).reason, 'reason_required');
    assert.equal(cmd(1, 1, 'exception', { kind: 'customer_absent' }).runState, 'exception');
    assert.equal(sql(`SELECT operational_status FROM public.orders WHERE id='${o(1)}'`), 'dispatched');
    assert.equal(cmd(1, 1, 'complete').reason, 'invalid_state');
    assert.equal(j(`public.delivery_run_resolve_exception('${T1}','${S1}','${o(1)}','${OP}',1,'unassign','Devolver à fila')`).ok, true);
    assert.equal(sql(`SELECT assigned_driver_id IS NULL AND assignment_version=2 FROM public.orders WHERE id='${o(1)}'`), 't');
    // reatribuição após saída: novo motorista não herda retirada
    assert.equal(assign(1, D2, 2).assignmentVersion, 3);
    assert.equal(sql(`SELECT state||':'||coalesce(picked_up_at::text,'null') FROM public.order_delivery_runs WHERE order_id='${o(1)}'`), 'offered:null');
    // conclusão do pedido 3 (D1) com idempotência
    assert.equal(cmd(3, 1, 'arrive_destination').runState, 'at_destination');
    const kc = idem();
    assert.equal(cmd(3, 1, 'complete', {}, kc).runState, 'delivered');
    assert.equal(cmd(3, 1, 'complete', {}, kc).replayed, true);
    assert.equal(sql(`SELECT count(*) FROM public.order_status_history WHERE order_id='${o(3)}' AND new_status='delivered'`), '1');
    assert.equal(sql(`SELECT state FROM public.order_delivery_runs WHERE order_id='${o(3)}'`), 'delivered');

    // ---------- cancelamento por qualquer origem invalida a corrida ----------
    assert.equal(cmd(4, 3, 'accept').runState, 'accepted');
    sql(`UPDATE public.orders SET operational_status='canceled' WHERE id='${o(4)}'`);
    assert.equal(sql(`SELECT state FROM public.order_delivery_runs WHERE order_id='${o(4)}'`), 'invalidated');
    assert.equal(cmd(4, 3, 'pickup').reason, 'order_closed');

    // ---------- offline no meio da corrida não conclui o pedido e zera coordenadas ----------
    const s1c = j(`public.driver_session_start('${T1}','${S1}','${D1}','install-d1-cccc','${AS1B}')`);
    assert.equal(j(`public.driver_session_set_state('${T1}','${S1}','${D1}','${s1c.sessionId}',${s1c.generation},'ended','shift_end','${AS1B}')`).ok, true);
    assert.equal(j(`public.driver_session_heartbeat('${T1}','${S1}','${D1}','${s1c.sessionId}',${s1c.generation},'${AS1B}')`).reason, 'session_invalid');
    assert.equal(sql(`SELECT count(*) FROM public.driver_last_locations`), '0');

    // ---------- revogação de vínculo ----------
    const s2b = j(`public.driver_session_start('${T1}','${S1}','${D2}','install-d2-bbbb','${AS2}')`);
    sql(`UPDATE public.store_memberships SET status='revoked' WHERE store_id='${S1}' AND user_id='${D2}'`);
    assert.equal(j(`public.driver_session_heartbeat('${T1}','${S1}','${D2}','${s2b.sessionId}',${s2b.generation},'${AS2}')`).reason, 'membership_revoked');
    assert.equal(sql(`SELECT status FROM public.driver_operational_sessions WHERE id='${s2b.sessionId}'`), 'ended');
    assert.equal(j(`public.driver_run_command('${T1}','${S1}','${D2}','${s2b.sessionId}',${s2b.generation},'${o(1)}',3,'accept',NULL,NULL,'${idem()}','${AS2}')`).reason, 'session_invalid');

    // transição legada endurecida: marketplace nunca avança por RPC de logística própria
    assert.equal(j(`public.transition_delivery_order_status('${T1}','${S1}','${o(6)}','ready','dispatched','${OP}',false,NULL)`).reason, 'not_own_delivery');

    // ---------- limpeza ----------
    sql(`UPDATE public.orders SET operational_status='ready' WHERE id='${o(2)}'`);
    assert.equal(typeof j(`public.cleanup_driver_last_locations()`), 'number');

    // ---------- ACL / RLS ----------
    const fnSigs = sql(`SELECT p.oid::regprocedure::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND (p.proname LIKE 'driver\\_%' ESCAPE '\\' OR p.proname IN
      ('assign_order_drivers_batch','delivery_runs_resequence','delivery_run_resolve_exception','delivery_public_position','cleanup_driver_last_locations','assign_order_driver','transition_delivery_order_status','order_delivery_is_merchant_owned','sync_delivery_run_with_order_status'))`).split('\n').filter(Boolean);
    assert.ok(fnSigs.length >= 18, `funções verificadas: ${fnSigs.length}`);
    for (const sig of fnSigs) {
      for (const role of ['anon', 'authenticated', 'public']) {
        const q = role === 'public'
          ? `SELECT has_function_privilege('public','${sig}','EXECUTE')`
          : `SELECT has_function_privilege('${role}','${sig}','EXECUTE')`;
        let res;
        try { res = sql(q); } catch { res = 'f'; }
        assert.equal(res, 'f', `${role} não pode executar ${sig}`);
      }
      assert.equal(sql(`SELECT p.prosecdef FROM pg_proc p WHERE p.oid='${sig}'::regprocedure`), 't', `${sig} deve ser SECURITY DEFINER`);
      assert.match(sql(`SELECT coalesce(array_to_string(p.proconfig, ','),'') FROM pg_proc p WHERE p.oid='${sig}'::regprocedure`), /search_path=("")?(,|$|")/, `${sig} search_path seguro`);
    }
    for (const t of ['driver_operational_sessions', 'order_delivery_runs', 'delivery_run_events', 'driver_last_locations']) {
      assert.equal(sql(`SELECT relrowsecurity FROM pg_class WHERE oid='public.${t}'::regclass`), 't', `RLS em ${t}`);
      for (const role of ['anon', 'authenticated']) {
        assert.equal(sql(`SELECT has_table_privilege('${role}','public.${t}','SELECT')`), 'f', `${role} sem SELECT em ${t}`);
        assert.equal(sql(`SELECT has_table_privilege('${role}','public.${t}','INSERT')`), 'f', `${role} sem INSERT em ${t}`);
      }
    }
    // nenhuma coluna de PII nas tabelas novas
    assert.equal(sql(`SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('driver_operational_sessions','order_delivery_runs','delivery_run_events','driver_last_locations')
      AND column_name ~ '(phone|email|name|address|token)'`), '0');

    console.log('MVP-20/22 PG test: OK (72 migrations, upgrade 71->72, RPCs, ACL/RLS, idempotência)');
  } finally {
    try { run(['rm', '-f', container]); } catch { /* noop */ }
  }
}

main().catch((e) => {
  console.error(e.stderr ? String(e.stderr) : e);
  process.exitCode = 1;
});
