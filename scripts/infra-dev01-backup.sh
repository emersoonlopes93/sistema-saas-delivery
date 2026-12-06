#!/usr/bin/env bash
# DEV-only scheduled backup. No PostgreSQL port is published; credentials stay in encrypted archives.
set -euo pipefail
umask 077
DB=projeto-saas-delivery-dev-supabase-swbhsd-db-1
STORAGE=projeto-saas-delivery-dev-supabase-swbhsd-storage-1
PROJECT=projeto-saas-delivery-dev-supabase-swbhsd
ROOT=/var/backups/pedehub-supabase-dev
KEY=/root/.config/pedehub-infra-dev01/backup-passphrase
STORAGE_ROOT=/etc/dokploy/compose/projeto-saas-delivery-dev-supabase-swbhsd/files/volumes/storage
test "$(hostname)" = cp-net
test "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$DB")" = "/etc/dokploy/compose/$PROJECT/code"
test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/storage"}}{{.Source}}{{end}}{{end}}' "$STORAGE")" = "$STORAGE_ROOT"
test -s "$KEY"
mkdir -p "$ROOT"
chmod 700 "$ROOT"
exec 9>"$ROOT/.backup.lock"
flock -n 9 || exit 0
# Verify the official Dokploy application and its sole stable Swarm task before pausing Storage.
API_CONTAINER=$(python3 /usr/local/lib/pedehub-infra-dev01/api-identity.py)
STAGE=$(mktemp -d "$ROOT/.stage.XXXXXXXX")
PAUSED=false
cleanup() {
  if "$PAUSED"; then docker unpause "$STORAGE" >/dev/null || true; fi
  case "$STAGE" in "$ROOT"/.stage.*) rm -rf -- "$STAGE" ;; *) return 1 ;; esac
}
trap cleanup EXIT
trap 'exit 1' INT TERM
docker pause "$STORAGE" >/dev/null
PAUSED=true
test "$(docker exec "$DB" psql -XAt -U supabase_admin -d postgres -c "SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE datallowconn AND NOT datistemplate")" = '_supabase,postgres'
docker exec "$DB" pg_dump -U supabase_admin -d postgres --format=custom > "$STAGE/database.dump"
docker exec "$DB" pg_dump -U supabase_admin -d _supabase --format=custom > "$STAGE/services.dump"
docker exec "$DB" pg_dumpall -U supabase_admin --roles-only > "$STAGE/roles.sql"
tar -czf "$STAGE/storage.tar.gz" -C "$STORAGE_ROOT" .
docker unpause "$STORAGE" >/dev/null
PAUSED=false
docker inspect "$DB" "$STORAGE" "$PROJECT-auth-1" "$PROJECT-api-gw-1" "$PROJECT-realtime-1" "$PROJECT-rest-1" > "$STAGE/container-config.json"
# Integration encryption keys live in the API, not in the Supabase database.
# Capture its configuration read-only inside the encrypted archive, without
# changing the running application or importing its operational flags anywhere.
# Abort if a deployment replaced the task during the capture.
test "$API_CONTAINER" = "$(python3 /usr/local/lib/pedehub-infra-dev01/api-identity.py)"
docker inspect "$API_CONTAINER" > "$STAGE/application-config.json"
test "$API_CONTAINER" = "$(python3 /usr/local/lib/pedehub-infra-dev01/api-identity.py)"
cp "/etc/dokploy/compose/$PROJECT/code/docker-compose.yml" "$STAGE/docker-compose.yml"
if test -f "/etc/dokploy/compose/$PROJECT/code/.env"; then cp "/etc/dokploy/compose/$PROJECT/code/.env" "$STAGE/compose.env"; fi
# Envoy, functions, init SQL, pooler and other mounted configuration; exclude live
# PostgreSQL files and the Storage payload already captured above.
tar -czf "$STAGE/stack-files.tar.gz" --exclude='./storage' --exclude='./db/data' -C "/etc/dokploy/compose/$PROJECT/files/volumes" .
tar -czf "$STAGE/automation.tar.gz" -C / \
  usr/local/sbin/pedehub-infra-dev01-backup usr/local/lib/pedehub-infra-dev01 \
  etc/systemd/system/pedehub-infra-dev01-backup.service etc/systemd/system/pedehub-infra-dev01-backup.service.d \
  etc/systemd/system/pedehub-infra-dev01-backup.timer etc/systemd/system/pedehub-infra-dev01-backup-alert.service \
  etc/systemd/system/pedehub-infra-dev01-monitor.service etc/systemd/system/pedehub-infra-dev01-monitor.timer \
  root/.config/pedehub-infra-dev01/monitor.json
printf '%s\n' 'format=2' 'databases=postgres,_supabase' 'backup_key=escrowed_separately_outside_vps' > "$STAGE/RECOVERY"
# Optional maintenance inbox: use SQLite's online backup, never copy an open DB
# without its WAL. Its AES key remains escrowed separately, outside this archive.
if test -f /var/lib/pedehub-maintenance/inbox/inbox.sqlite; then
  python3 - "$STAGE/inbox.sqlite" <<'PY'
import sqlite3, sys
from pathlib import Path
inbox = Path('/var/lib/pedehub-maintenance/inbox/inbox.sqlite')
if inbox.is_symlink() or inbox.resolve() != inbox:
    raise RuntimeError('Maintenance inbox path identity mismatch')
source = sqlite3.connect('file:' + str(inbox) + '?mode=ro', uri=True)
destination = sqlite3.connect(sys.argv[1])
with destination:
    source.backup(destination)
destination.close()
source.close()
PY
  cp /root/.config/pedehub-maintenance/inbox-config.json "$STAGE/inbox-config.json"
  printf '%s\n' 'inbox=encrypted_payloads_with_separate_escrow_key' >> "$STAGE/RECOVERY"
fi
docker exec -i "$DB" pg_restore --list < "$STAGE/database.dump" > "$STAGE/database-contents.list"
docker exec -i "$DB" pg_restore --list < "$STAGE/services.dump" > "$STAGE/services-contents.list"
(cd "$STAGE" && sha256sum database.dump services.dump roles.sql storage.tar.gz stack-files.tar.gz automation.tar.gz RECOVERY container-config.json application-config.json docker-compose.yml database-contents.list services-contents.list > SHA256SUMS && if test -f compose.env; then sha256sum compose.env >> SHA256SUMS; fi)
if test -f "$STAGE/inbox.sqlite"; then (cd "$STAGE" && sha256sum inbox.sqlite inbox-config.json >> SHA256SUMS); fi
NAME="infra-dev01_$(date -u +%Y%m%dT%H%M%SZ).tar.gz.gpg"
test ! -e "$ROOT/$NAME"
test ! -e "$ROOT/$NAME.partial"
tar -czf - -C "$STAGE" . | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$KEY" --symmetric --cipher-algo AES256 --output "$ROOT/$NAME.partial"
gpg --batch --pinentry-mode loopback --passphrase-file "$KEY" --decrypt "$ROOT/$NAME.partial" 2>"$STAGE/decrypt-check.log" | tar -tzf - > "$STAGE/archive-contents.list"
mv "$ROOT/$NAME.partial" "$ROOT/$NAME"
sha256sum "$ROOT/$NAME" > "$ROOT/$NAME.sha256"
python3 /usr/local/lib/pedehub-infra-dev01/offsite.py --archive "$ROOT/$NAME"
echo "BACKUP_AND_OFFSITE_VERIFIED=$NAME"
