#!/usr/bin/env bash
set -euo pipefail
db=(psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d saas_delivery_geo_test)
[[ $("${db[@]}" -c "SELECT current_database()||'|'||current_setting('saas.isolated_geo_test',true)") == 'saas_delivery_geo_test|true' ]] || exit 1
actor=00000000-0000-4000-8000-000000000911
tenant=00000000-0000-4000-8000-000000000912
store=00000000-0000-4000-8000-000000000913
key=00000000-0000-4000-8000-000000000914
"${db[@]}" -c "INSERT INTO auth.users VALUES('$actor','idempotency@example.invalid'); INSERT INTO public.tenants VALUES('$tenant','Idempotency','$tenant','active'); INSERT INTO public.stores VALUES('$store','$tenant','Idempotency','$store','active');"
payload='{"name":"Concurrent creation","effect":"allow","kind":"radius","center":"SRID=4326;POINT(0 0)","radius_meters":1000,"priority":0,"fee_cents":500,"active":true}'
statement="BEGIN;SET LOCAL ROLE service_role;SELECT public.create_delivery_area_once('$tenant','$store','$actor','$key',repeat('a',64),'$payload'::jsonb)->>'id';SELECT pg_sleep(0.5);COMMIT;"
logs=$(mktemp -d)
"${db[@]}" -c "$statement" >"$logs/a" 2>&1 & a=$!
"${db[@]}" -c "$statement" >"$logs/b" 2>&1 & b=$!
wait "$a";wait "$b"
first=$(grep -E '^[0-9a-f-]{36}$' "$logs/a");second=$(grep -E '^[0-9a-f-]{36}$' "$logs/b")
[[ -n "$first" && "$first" == "$second" ]] || { echo 'Different IDs after concurrent replay';exit 1; }
state=$("${db[@]}" -c "SELECT (SELECT count(*) FROM public.delivery_areas WHERE tenant_id='$tenant' AND store_id='$store')||'|'||(SELECT count(*) FROM public.delivery_area_audit WHERE area_id='$first')||'|'||(SELECT count(*) FROM public.delivery_area_creation_requests WHERE area_id='$first')")
[[ "$state" == '1|1|1' ]] || { echo 'Unexpected persisted counts';exit 1; }
"${db[@]}" -c "SET ROLE service_role;DO \$\$ BEGIN PERFORM public.create_delivery_area_once('$tenant','$store','$actor','$key',repeat('b',64),'$payload'::jsonb);RAISE EXCEPTION 'conflict not raised';EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;END \$\$;"
echo 'IDEMPOTENCY_CONCURRENCY_PASS=one_area_one_audit_one_key'
