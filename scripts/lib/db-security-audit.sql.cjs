'use strict';
// Each check returns one line per finding. `gate: true` checks fail CI on new findings.
const APP_SCHEMAS = "('public','private')";

const CHECKS = [
  {
    id: 'rls_disabled_tables',
    severity: 'critical',
    gate: true,
    title: 'Ordinary tables in app schemas with Row Level Security disabled',
    sql: `SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind IN ('r','p') AND n.nspname IN ${APP_SCHEMAS} AND NOT c.relrowsecurity
            AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype='e')`,
  },
  {
    id: 'anon_table_privileges',
    severity: 'critical',
    gate: true,
    title: 'Tables where role anon holds any privilege',
    sql: `SELECT n.nspname||'.'||c.relname||' ['||string_agg(p,',' ORDER BY p)||']' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
          WHERE c.relkind IN ('r','p','v','m') AND n.nspname IN ${APP_SCHEMAS} AND has_table_privilege('anon', c.oid, p)
          GROUP BY n.nspname, c.relname`,
  },
  {
    id: 'authenticated_without_rls',
    severity: 'critical',
    gate: true,
    title: 'Tables where authenticated can read/write while RLS is disabled',
    sql: `SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind IN ('r','p') AND n.nspname IN ${APP_SCHEMAS} AND NOT c.relrowsecurity
            AND (has_table_privilege('authenticated', c.oid,'SELECT') OR has_table_privilege('authenticated', c.oid,'INSERT')
              OR has_table_privilege('authenticated', c.oid,'UPDATE') OR has_table_privilege('authenticated', c.oid,'DELETE'))`,
  },
  {
    id: 'security_definer_without_search_path',
    severity: 'high',
    gate: true,
    title: 'SECURITY DEFINER functions without a pinned search_path',
    sql: `SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE p.prosecdef AND n.nspname IN ${APP_SCHEMAS}
            AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig,'{}')) c WHERE c LIKE 'search_path=%')`,
  },
  {
    id: 'security_definer_executable_by_anon',
    severity: 'critical',
    gate: true,
    title: 'SECURITY DEFINER functions executable by anon (directly or via PUBLIC)',
    sql: `SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE p.prosecdef AND n.nspname IN ${APP_SCHEMAS} AND has_function_privilege('anon', p.oid, 'EXECUTE')`,
  },
  {
    id: 'security_definer_executable_by_authenticated',
    severity: 'medium',
    gate: true,
    title: 'SECURITY DEFINER functions executable by authenticated (each must validate caller/tenant internally)',
    sql: `SELECT n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE p.prosecdef AND n.nspname IN ${APP_SCHEMAS} AND has_function_privilege('authenticated', p.oid, 'EXECUTE')`,
  },
  {
    id: 'views_without_security_invoker',
    severity: 'high',
    gate: true,
    title: 'Views in app schemas readable by anon/authenticated without security_invoker',
    sql: `SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind='v' AND n.nspname IN ${APP_SCHEMAS}
            AND NOT coalesce((SELECT bool_or(o = 'security_invoker=true' OR o = 'security_invoker=on') FROM unnest(coalesce(c.reloptions,'{}')) o), false)
            AND (has_table_privilege('anon', c.oid,'SELECT') OR has_table_privilege('authenticated', c.oid,'SELECT'))`,
  },
  {
    id: 'permissive_true_policies',
    severity: 'high',
    gate: true,
    title: 'Policies granting anon/authenticated/public with USING (true) or WITH CHECK (true)',
    sql: `SELECT schemaname||'.'||tablename||' :: '||policyname||' ['||cmd||']' FROM pg_policies
          WHERE schemaname IN ${APP_SCHEMAS} AND (roles && ARRAY['anon','authenticated','public']::name[])
            AND (qual IS NOT DISTINCT FROM 'true' OR with_check IS NOT DISTINCT FROM 'true')`,
  },
  {
    id: 'tables_without_primary_key',
    severity: 'medium',
    gate: false,
    title: 'Tables without a primary key',
    sql: `SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind='r' AND n.nspname IN ${APP_SCHEMAS} AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p')`,
  },
  {
    id: 'foreign_keys_without_covering_index',
    severity: 'low',
    gate: false,
    title: 'Foreign keys whose leading columns are not covered by any index (join/delete performance)',
    sql: `SELECT n.nspname||'.'||c.relname||' ('||k.conname||')' FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE k.contype='f' AND n.nspname IN ${APP_SCHEMAS}
            AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=k.conrelid AND (i.indkey::int2[])[0:cardinality(k.conkey)-1] @> k.conkey::int2[] AND cardinality(k.conkey)<=i.indnatts)`,
  },
  {
    id: 'rls_enabled_without_policies',
    severity: 'info',
    gate: false,
    title: 'RLS enabled with no policy (deny-all for non-bypass roles; service_role only)',
    sql: `SELECT n.nspname||'.'||c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE c.relkind IN ('r','p') AND n.nspname IN ${APP_SCHEMAS} AND c.relrowsecurity
            AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid)`,
  },
];

module.exports = { CHECKS };
