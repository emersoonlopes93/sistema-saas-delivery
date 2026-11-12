#!/usr/bin/env bash
set -euo pipefail
db=(psql -X -qAt -v ON_ERROR_STOP=1 -U postgres -d saas_delivery_geo_test)
identity=$("${db[@]}" -c "SELECT current_database()||'|'||current_setting('saas.isolated_geo_test',true)")
[[ "$identity" == 'saas_delivery_geo_test|true' ]] || { echo 'Wrong isolated database'; exit 1; }
actor=00000000-0000-4000-8000-000000000901
tenant=00000000-0000-4000-8000-000000000902
store=00000000-0000-4000-8000-000000000903
area=00000000-0000-4000-8000-000000000904
# No ON CONFLICT or deletion of old rows. An identifier collision aborts before cleanup.
"${db[@]}" -c "BEGIN;
 INSERT INTO auth.users(id,email) VALUES('$actor','concurrency@example.invalid');
 INSERT INTO public.tenants VALUES('$tenant','Concurrent test','$tenant','active');
 INSERT INTO public.stores VALUES('$store','$tenant','Concurrent test','$store','active');
 SET LOCAL ROLE service_role;
 INSERT INTO public.delivery_areas(id,tenant_id,store_id,name,effect,kind,center,radius_meters,priority,fee_cents,created_by,updated_by)
 VALUES('$area','$tenant','$store','Concurrent area','allow','radius',extensions.ST_SetSRID(extensions.ST_MakePoint(0,0),4326),1000,0,500,'$actor','$actor');COMMIT;"
cleanup() {
 "${db[@]}" -c "BEGIN;DELETE FROM public.delivery_area_audit WHERE tenant_id='$tenant' AND store_id='$store' AND area_id='$area';
 DELETE FROM public.delivery_areas WHERE id='$area' AND tenant_id='$tenant' AND store_id='$store';
 DELETE FROM public.stores WHERE id='$store' AND tenant_id='$tenant';DELETE FROM public.tenants WHERE id='$tenant';DELETE FROM auth.users WHERE id='$actor';COMMIT;"
 remaining=$("${db[@]}" -c "SELECT (SELECT count(*) FROM public.delivery_areas WHERE id='$area')+(SELECT count(*) FROM public.delivery_area_audit WHERE area_id='$area')+(SELECT count(*) FROM public.stores WHERE id='$store')+(SELECT count(*) FROM public.tenants WHERE id='$tenant')+(SELECT count(*) FROM auth.users WHERE id='$actor')")
 [[ "$remaining" == '0' ]] || { echo 'Fixture cleanup failed'; exit 1; }
}
trap cleanup EXIT
logs=$(mktemp -d)
statement="BEGIN;SET LOCAL ROLE service_role;
 WITH changed AS (UPDATE public.delivery_areas SET fee_cents=600,updated_by='$actor'
 WHERE id='$area' AND tenant_id='$tenant' AND store_id='$store' AND version=1 RETURNING id)
 SELECT CASE WHEN count(*)=1 THEN 'WIN' ELSE 'CONFLICT' END FROM changed;
 SELECT pg_sleep(0.3);COMMIT;"
"${db[@]}" -c "$statement" >"$logs/a.log" 2>&1 & first=$!
"${db[@]}" -c "$statement" >"$logs/b.log" 2>&1 & second=$!
wait "$first"; wait "$second"
outcomes=$(grep -hE '^(WIN|CONFLICT)$' "$logs/a.log" "$logs/b.log" | sort | tr '\n' ' ')
[[ "$outcomes" == 'CONFLICT WIN ' ]] || { echo "Unexpected concurrency outcomes: $outcomes";exit 1; }
persisted=$("${db[@]}" -c "SELECT version||'|'||fee_cents||'|'||(SELECT count(*) FROM public.delivery_area_audit WHERE area_id='$area') FROM public.delivery_areas WHERE id='$area'")
[[ "$persisted" == '2|600|2' ]] || { echo "Unexpected persisted state: $persisted";exit 1; }
echo 'CONCURRENCY: one WIN, one CONFLICT (zero rows), version=2, audit insert+update=2'
echo 'This validates PostgreSQL UPDATE predicates, not HTTP 409 or API guards.'
