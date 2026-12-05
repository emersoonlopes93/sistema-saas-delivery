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
docker exec "$DB" pg_dump -U supabase_admin -d postgres --format=custom > "$STAGE/database.dump"
docker exec "$DB" pg_dumpall -U supabase_admin --roles-only > "$STAGE/roles.sql"
tar -czf "$STAGE/storage.tar.gz" -C "$STORAGE_ROOT" .
docker unpause "$STORAGE" >/dev/null
PAUSED=false
docker inspect "$DB" "$STORAGE" "$PROJECT-auth-1" "$PROJECT-api-gw-1" "$PROJECT-realtime-1" "$PROJECT-rest-1" > "$STAGE/container-config.json"
cp "/etc/dokploy/compose/$PROJECT/code/docker-compose.yml" "$STAGE/docker-compose.yml"
if test -f "/etc/dokploy/compose/$PROJECT/code/.env"; then cp "/etc/dokploy/compose/$PROJECT/code/.env" "$STAGE/compose.env"; fi
docker exec -i "$DB" pg_restore --list < "$STAGE/database.dump" > "$STAGE/database-contents.list"
(cd "$STAGE" && sha256sum database.dump roles.sql storage.tar.gz container-config.json docker-compose.yml > SHA256SUMS)
NAME="infra-dev01_$(date -u +%Y%m%dT%H%M%SZ).tar.gz.gpg"
test ! -e "$ROOT/$NAME"
test ! -e "$ROOT/$NAME.partial"
tar -czf - -C "$STAGE" . | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$KEY" --symmetric --cipher-algo AES256 --output "$ROOT/$NAME.partial"
gpg --batch --pinentry-mode loopback --passphrase-file "$KEY" --decrypt "$ROOT/$NAME.partial" 2>"$STAGE/decrypt-check.log" | tar -tzf - > "$STAGE/archive-contents.list"
mv "$ROOT/$NAME.partial" "$ROOT/$NAME"
sha256sum "$ROOT/$NAME" > "$ROOT/$NAME.sha256"
echo "BACKUP_VERIFIED=$NAME; OFFSITE_MIRROR_REQUIRES_CONFIGURED_DESTINATION"
