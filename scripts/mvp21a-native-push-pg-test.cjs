const assert = require("node:assert/strict");
const {
  startDisposable,
  stopDisposable,
  psql,
  applyRepositoryMigrations,
  execAsync,
} = require("./lib/disposable-db.cjs");
const { randomUUID } = require("node:crypto");
async function main() {
  const name = `pedehub-native-pg-${process.pid}`,
    db = "native_audit";
  let checks = 0;
  const sql = (s) => psql(name, db, s).trim();
  const eq = (actual, expected, label) => {
    assert.equal(actual, expected, label);
    checks++;
  };
  const denied = (fn, pattern) => {
    assert.throws(fn, pattern);
    checks++;
  };
  const [u, u2, t, t2, s, s2, sOther, session, session2, installation, n1, n2] =
    Array.from({ length: 12 }, randomUUID);
  const secret = "a".repeat(64),
    hash = "b".repeat(64);
  const register = (
    expected = 0,
    user = u,
    sess = session,
    tenant = t,
    store = s,
    sec = secret,
    tokenHash = hash,
  ) =>
    `SELECT row_to_json(x) FROM public.register_native_push_device('${installation}','${sec}',${expected},'${user}','${sess}','${tenant}','${store}','v1:encrypted:test:token','${tokenHash}',ARRAY['order.created'],true,true) x;`;
  try {
    await startDisposable(name);
    eq(sqlVersion(), true, "PostgreSQL 17.11");
    const migrations = applyRepositoryMigrations(name, db);
    assert.ok(migrations >= 61);
    sql(`CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users,not_after timestamptz,created_at timestamptz DEFAULT now());
      INSERT INTO auth.users(id,email) VALUES('${u}','native-one@test.local'),('${u2}','native-two@test.local');
      INSERT INTO public.profiles(id,full_name,email) VALUES('${u}','Native One','native-one@test.local'),('${u2}','Native Two','native-two@test.local') ON CONFLICT DO NOTHING;
      INSERT INTO auth.sessions(id,user_id,not_after) VALUES('${session}','${u}',now()+interval '1 hour'),('${session2}','${u2}',now()+interval '1 hour');
      INSERT INTO public.tenants(id,name,slug) VALUES('${t}','Native A','native-a'),('${t2}','Native B','native-b');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('${s}','${t}','Loja A','native-a'),('${sOther}','${t}','Loja A2','native-a2'),('${s2}','${t2}','Loja B','native-b');
      INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id,status) SELECT '${t}','${u}',id,'active' FROM public.roles WHERE code='owner';
      INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id,status) SELECT '${t2}','${u2}',id,'active' FROM public.roles WHERE code='owner';`);
    const tables = [
      "native_push_devices",
      "native_push_deliveries",
      "native_push_enqueue_state",
    ];
    for (const table of tables) {
      eq(
        sql(
          `SELECT relrowsecurity FROM pg_class WHERE oid='public.${table}'::regclass;`,
        ),
        "t",
        `${table} RLS`,
      );
      for (const role of ["anon", "authenticated"])
        for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"])
          eq(
            sql(
              `SELECT has_table_privilege('${role}','public.${table}','${privilege}');`,
            ),
            "f",
            `${role} no ${privilege}`,
          );
    }
    eq(
      sql(
        `SELECT bool_and(NOT has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE')) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND (p.proname LIKE '%native_push%' OR p.proname='native_push_ready');`,
      ),
      "t",
      "all RPCs private",
    );
    denied(
      () => sql(register(0, u, session, t, s2)),
      /native_context_forbidden/,
    );
    denied(() => sql(register(0, u, session2)), /native_context_forbidden/);
    let d = JSON.parse(sql(register()));
    eq(Number(d.generation), 1, "initial generation");
    eq(
      Number(JSON.parse(sql(register(0))).generation),
      1,
      "lost-response replay is idempotent",
    );
    denied(
      () => sql(register(0, u, session, t, s, secret, "c".repeat(64))),
      /native_generation_conflict/,
    );
    denied(
      () => sql(register(1, u, session, t, s, "c".repeat(64))),
      /native_generation_conflict/,
    );
    sql(`INSERT INTO public.operational_notifications(id,tenant_id,store_id,event_type,origin,priority,title,message,target_path,idempotency_key) VALUES
      ('${n1}','${t}','${s}','order.created','storefront','high','Novo','Mensagem','/orders','native-1'),
      ('${n2}','${t2}','${s2}','order.created','storefront','high','Novo','Mensagem','/orders','native-2');`);
    sql(
      "SELECT public.enqueue_native_push_batch();SELECT public.enqueue_native_push_batch();",
    );
    eq(
      sql("SELECT count(*) FROM public.native_push_deliveries;"),
      "1",
      "dedup + cross tenant isolation",
    );
    let q = JSON.parse(
      sql("SELECT row_to_json(x) FROM public.claim_native_push_batch() x;"),
    );
    eq(
      sql(`SELECT public.native_push_ready('${q.id}','${q.lease_token}');`),
      "t",
      "ready",
    );
    eq(
      sql("SELECT count(*) FROM public.claim_native_push_batch();"),
      "0",
      "no concurrent duplicate claim",
    );
    eq(
      sql(
        `SELECT public.finish_native_push_delivery('${q.id}','${randomUUID()}','sent','test',false);`,
      ),
      "f",
      "wrong lease fenced",
    );
    d = JSON.parse(sql(register(1, u, session, t, sOther)));
    eq(Number(d.generation), 2, "atomic store switch");
    eq(
      sql(`SELECT public.native_push_ready('${q.id}','${q.lease_token}');`),
      "f",
      "old generation blocked",
    );
    sql(
      `SELECT public.finish_native_push_delivery('${q.id}','${q.lease_token}','sent','late',true);`,
    );
    eq(
      sql(
        `SELECT status FROM public.native_push_deliveries WHERE id='${q.id}';`,
      ),
      "skipped",
      "late completion skipped",
    );
    eq(
      sql(`SELECT active FROM public.native_push_devices WHERE id='${d.id}';`),
      "t",
      "late invalid token cannot revoke new generation",
    );
    eq(
      sql(
        `SELECT public.revoke_native_push_device('${u2}','${installation}','${secret}',2) IS NULL;`,
      ),
      "t",
      "cannot revoke another user",
    );
    eq(
      sql(
        `SELECT public.revoke_native_push_device('${u}','${installation}','${secret}',1) IS NULL;`,
      ),
      "t",
      "stale logout cannot revoke new registration",
    );
    eq(
      sql(
        `SELECT public.revoke_native_push_device('${u}','${installation}','${secret}',2);`,
      ),
      "3",
      "own revocation",
    );
    denied(() => sql(register(2)), /native_generation_conflict/);
    d = JSON.parse(sql(register(3)));
    eq(Number(d.generation), 4, "re-register after reconciliation");
    sql(
      `UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id='${session}';`,
    );
    denied(() => sql(register(4)), /native_context_forbidden/);
    sql(
      `UPDATE auth.sessions SET not_after=now()+interval '1 hour' WHERE id='${session}';UPDATE public.tenant_memberships SET status='revoked' WHERE user_id='${u}';`,
    );
    denied(() => sql(register(4)), /native_context_forbidden/);
    eq(
      sql(
        `SELECT public.revoke_native_push_device('${u}','${installation}','${secret}',4);`,
      ),
      "5",
      "revocation works after membership removal",
    );
    sql(
      `UPDATE public.tenant_memberships SET status='active' WHERE user_id='${u}';`,
    );
    const args = (query) => [
      "exec",
      "-i",
      name,
      "psql",
      "-X",
      "-At",
      "-q",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "supabase_admin",
      "-d",
      db,
      "-c",
      query,
    ];
    const races = await Promise.allSettled([
      execAsync(
        "docker",
        args(register(5, u, session, t, s, secret, "c".repeat(64))),
      ),
      execAsync(
        "docker",
        args(register(5, u, session, t, sOther, secret, "d".repeat(64))),
      ),
    ]);
    eq(
      races.filter((r) => r.status === "fulfilled").length,
      1,
      "concurrent context changes have one CAS winner",
    );
    eq(
      sql(
        `SELECT generation FROM public.native_push_devices WHERE installation_id='${installation}';`,
      ),
      "6",
      "only one increment",
    );
    d = JSON.parse(sql(register(6)));
    const n3 = randomUUID();
    sql(
      `INSERT INTO public.operational_notifications(id,tenant_id,store_id,event_type,origin,priority,title,message,target_path,idempotency_key) VALUES('${n3}','${t}','${s}','order.created','storefront','high','Novo','Mensagem','/orders','native-3');SELECT public.enqueue_native_push_batch();`,
    );
    const claims = await Promise.all([
      execAsync(
        "docker",
        args("SELECT count(*) FROM public.claim_native_push_batch();"),
      ),
      execAsync(
        "docker",
        args("SELECT count(*) FROM public.claim_native_push_batch();"),
      ),
    ]);
    eq(
      claims.reduce((sum, r) => sum + Number(r.stdout.trim()), 0),
      1,
      "SKIP LOCKED grants only one concurrent claim",
    );
    q = JSON.parse(
      sql(
        `SELECT row_to_json(x) FROM public.native_push_deliveries x WHERE notification_id='${n3}';`,
      ),
    );
    sql(
      `UPDATE public.native_push_deliveries SET lease_until=now()-interval '1 second' WHERE id='${q.id}';`,
    );
    const reclaimed = JSON.parse(
      sql("SELECT row_to_json(x) FROM public.claim_native_push_batch() x;"),
    );
    assert.notEqual(q.lease_token, reclaimed.lease_token);
    checks++;
    eq(
      sql(
        `SELECT public.finish_native_push_delivery('${q.id}','${q.lease_token}','sent','stale-worker',false);`,
      ),
      "f",
      "expired worker cannot complete recovered lease",
    );
    sql(
      `UPDATE auth.sessions SET not_after=now()-interval '1 second' WHERE id='${session}';`,
    );
    eq(
      sql(
        `SELECT public.native_push_ready('${reclaimed.id}','${reclaimed.lease_token}');`,
      ),
      "f",
      "revoked session blocked before dispatch",
    );
    sql(
      `UPDATE public.native_push_deliveries SET expires_at=now()-interval '1 second' WHERE id='${q.id}';SELECT public.claim_native_push_batch();`,
    );
    eq(
      sql(
        `SELECT status FROM public.native_push_deliveries WHERE id='${q.id}';`,
      ),
      "expired",
      "TTL terminal",
    );
    sql(
      `UPDATE auth.sessions SET not_after=now()+interval '1 hour' WHERE id='${session}';INSERT INTO public.platform_users(user_id,email,full_name,role,status) VALUES('${u2}','native-two@test.local','Platform User','platform_owner','active');`,
    );
    denied(
      () => sql(register(7, u2, session2, t2, s2)),
      /native_context_forbidden/,
    );
    eq(
      sql(
        `SELECT user_id='${u}' FROM public.native_push_devices WHERE installation_id='${installation}';`,
      ),
      "t",
      "forbidden account switch preserves prior installation",
    );
    console.log(
      JSON.stringify({ result: "PASS", postgres: "17.11", migrations, checks }),
    );
  } finally {
    stopDisposable(name);
  }
  function sqlVersion() {
    return require("./lib/disposable-db.cjs")
      .psql(name, "postgres", "SHOW server_version;")
      .startsWith("17.11");
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
