#!/usr/bin/env bash
# Drill for docs/operations/parking-database-upgrade-runbook.md on synthetic data. It runs scripts/parking-database-upgrade.sh, the
# file the host runs, against parking's database as production defines it, with parking-service's own migrations.
#
# Usage: scripts/ci/parking-database-upgrade-drill.sh [rows of the largest table, default 50000]
#
# Both images come from the pin of postgres-parking in docker/docker-compose.infra-release-pins.yml. Every container, volume and
# network has a random name (DRILL_NAME changes its beginning) and is removed at the end. A small container stands in for
# parking-service, and an Alertmanager without any network takes the silences.
#
#   0  every place that runs this database names the pinned image, and the runbook names the commands used here
#   1  the old server: migrations, Turkish texts, positions, unique text keys, one large table
#   2  prepare, and what the script refuses
#   3  the wrapper fails in the middle of the upgrade and of the way back: `return` finishes it
#   4  a step of the upgrade fails: the script goes back by itself
#   5  upgrade and check: same rows, every index new, searches by index and without one agree, unique keys hold
#   6  the backup of before the upgrade does not restore on the new server
#   7  the old image on the upgraded volume, which must never happen, does no damage: the new one starts again
#   8  new rows and a deleted one, then `return` on a full disk. It is cut off twice while it copies, and each time somebody starts both
#      containers. With room again, the old server has today's data, and takes the backup of before the upgrade
#   9  upgrade again. The script is killed while parking-service starts; check and finish go on from there: no copy is left, and the
#      new backup restores
# If 6 or 7 ever comes out differently, the drill fails so that the runbook gets corrected.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

ROWS="${1:-50000}"
ID="${DRILL_NAME:-parking-db-drill}-$$-${RANDOM}"
OUT="$(mktemp -d)"
RUNBOOK=docs/operations/parking-database-upgrade-runbook.md
MIGRATIONS=services/parking-service/src/main/resources/db/migration
export PARKING_DB_CONTAINER="$ID-db" PARKING_DB_ALERTMANAGER="$ID-alerts" PARKING_DB_BACKUP="$OUT/backup.sh" PARKING_DB_WORK="$OUT/work" PARKING_DB_CLOCK=1200
export PARKIO_ENV_FILE="$OUT/env"

cleanup() {
  docker rm -f "$ID-db" "$ID-parking" "$ID-alerts" "$ID-old" "${ID}_data-return" "${ID}_data-copying" >/dev/null 2>&1 || true
  docker volume rm "${ID}_data" "${ID}_data-before-upgrade" "${ID}_data-before-upgrade-verified" "${ID}_data-return" "${ID}_data-return-verified" >/dev/null 2>&1 || true
  docker network rm "$ID" >/dev/null 2>&1 || true
  rm -rf "$OUT"
}
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo; echo "== $(date -u +%H:%M:%SZ) $*"; }

# host STEP LINE: runs the host script, which must end well and print LINE. refused STEP LINE: it must fail and print LINE.
host() { ./scripts/parking-database-upgrade.sh "$1" 2>&1 | tee "$OUT/log" && grep -qF -- "$2" "$OUT/log" || fail "$1 did not print: $2"; }
refused() {
  if ./scripts/parking-database-upgrade.sh "$1" > "$OUT/log" 2>&1; then cat "$OUT/log"; fail "$1 did not fail"; fi
  cat "$OUT/log"; grep -qF -- "$2" "$OUT/log" || fail "$1 did not print: $2"
}
sql() { docker exec -i "${2:-$ID-db}" psql -X -q -At -v ON_ERROR_STOP=1 -U "$USER_NAME" -d "${1:-$DATABASE}"; }
image_is() { [ "$(docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' "$ID-db")" = "$1 healthy" ] || fail "the database does not run $1"; }
no_volume_left() { ! docker volume ls -q | grep "^${ID}_data-" || fail "a volume of the upgrade is left"; }

# rows: every row that pg_dump reads. It does not share a line with the comparison inside the host script.
rows() {
  docker exec "$ID-db" pg_dump -U "$USER_NAME" -d "$DATABASE" --data-only --schema=public --exclude-table=public.spatial_ref_sys 2> "$OUT/dump-messages" |
    grep -v -e '^$' -e '^--' -e '^SET ' -e '^SELECT pg_catalog.set_config' -e '^\\restrict' -e '^\\unrestrict' | sha256sum
}
# searches HOW: answers that depend on an index, with indexes (on) or by reading the whole table (off).
searches() {
  local other=on; [ "$1" = on ] && other=off
  { echo "SET enable_seqscan = $other; SET enable_indexscan = $1; SET enable_bitmapscan = $1; SET enable_indexonlyscan = $1;"
    cat <<'SQL'
SELECT 'spots', count(*), md5(string_agg(id::text, ' ' ORDER BY id)) FROM parking_spots WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(27.1428, 38.4237), 4326)::geography, 3000);
SELECT 'car parks', count(*), md5(string_agg(id::text, ' ' ORDER BY id)) FROM municipal_parking_facilities WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(28.9784, 41.0082), 4326)::geography, 4000);
SELECT 'sessions', count(*), md5(string_agg(id::text, ' ' ORDER BY id)) FROM parking_sessions WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(32.8597, 39.9334), 4326)::geography, 2500);
SELECT 'external ids from Ç to Ş', count(*), md5(string_agg(external_id, '|' ORDER BY external_id)) FROM municipal_facility_source_links
 WHERE source_id = (SELECT min(id::text)::uuid FROM municipal_data_sources) AND external_id >= 'Ç' AND external_id < 'Ş';
SELECT 'one key', count(*) FROM idempotency_records WHERE idempotency_key = 'Iğdır 1-50' AND user_id = md5('user-50')::uuid AND http_method = 'POST';
SQL
  } | sql
}
index_files() { sql <<<"SELECT c.relname, pg_relation_filenode(c.oid) FROM pg_class c WHERE c.relkind = 'i' AND c.relnamespace = 'public'::regnamespace ORDER BY 1"; }
# restores DUMP: whether a backup restores into an empty database of the server that runs now.
restores() {
  sql postgres <<<"DROP DATABASE IF EXISTS restore_check"
  sql postgres <<<"CREATE DATABASE restore_check TEMPLATE template0"
  sql restore_check < "$1" > /dev/null 2> "$OUT/restore-error"
}

pin="$(sed -n '/^  postgres-parking:$/,/^    image:/p' docker/docker-compose.infra-release-pins.yml)"
NEW="$(sed -n 's/^    image: *//p' <<<"$pin")"
OLD="$(sed -n 's/^    # previous: *\([^ ]*\).*/\1/p' <<<"$pin")"
echo "old: $OLD"; echo "new: $NEW"

step "0. one image everywhere"
for file in docker/docker-compose.yml docker/.env.example .github/workflows/restore-drill-01-procedure.yml \
  services/parking-service/src/test/java/com/parkio/parking/testsupport/PostgisTestImages.java; do
  [ "$(grep -v -E '^ *(#|\*)' "$file" | grep -o 'postgis/postgis[@:][A-Za-z0-9.:@-]*' | sort -u)" = "$NEW" ] || fail "$file does not name the pinned image, or another one too"
done
for name in prepare upgrade check finish return; do
  grep -qxF "./scripts/parking-database-upgrade.sh $name" "$RUNBOOK" || fail "the runbook has no command for $name"
done

step "1. the old server, as production runs it"
sed -E 's/REPLACE_ME_[A-Za-z0-9_]+/synthetic_value_0123456789abcdef/g' docker/.env.azure-hosted-beta.example > "$OUT/env"
./scripts/parkio-prod-compose.sh config --format json > "$OUT/model.json"
python3 - "$OUT" "$ID" <<'PY'
import json, sys
out, name = sys.argv[1:]
with open(f"{out}/model.json", encoding="utf-8") as handle:
    service = json.load(handle)["services"]["postgres-parking"]
assert service["user"] == "999:999" and service["read_only"] and service["mem_limit"], "not production's definition"
service.update(container_name=f"{name}-db", networks={"drill": None})
service.pop("logging", None)
service["volumes"] = [{"type": "volume", "source": "data", "target": "/var/lib/postgresql/data"}]
model = {"name": name, "services": {"postgres-parking": service}, "networks": {"drill": {"name": name}}, "volumes": {"data": {"name": f"{name}_data"}}}
with open(f"{out}/compose.json", "w", encoding="utf-8") as handle:
    json.dump(model, handle)
with open(f"{out}/names", "w", encoding="utf-8") as handle:
    handle.write("{POSTGRES_USER} {POSTGRES_DB} {POSTGRES_PASSWORD}\n".format(**service["environment"]))
PY
read -r USER_NAME DATABASE PASSWORD < "$OUT/names"
realpath --relative-to=. "$OUT/compose.json" > "$OUT/files"
export PARKIO_COMPOSE_FILES_LIST="$OUT/files"
printf 'services:\n  postgres-parking:\n    image: %s\n' "$OLD" > "$OUT/old.yml"
docker pull -q "$OLD"
./scripts/parkio-prod-compose.sh -f "$OUT/old.yml" up -d --no-build --wait postgres-parking
for file in $(ls "$MIGRATIONS"/V*.sql | sort -V); do
  docker exec -i "$ID-db" psql -X -q -v ON_ERROR_STOP=1 --single-transaction -U "$USER_NAME" -d "$DATABASE" -o /dev/null < "$file" || fail "$file"
done
docker exec -i "$ID-db" psql -X -q -v snapshots="$ROWS" -U "$USER_NAME" -d "$DATABASE" < scripts/ci/parking-database-upgrade-data.sql
echo "migrations: $(ls "$MIGRATIONS"/V*.sql | wc -l), size: $(sql <<<"SELECT pg_size_pretty(pg_database_size(current_database()))")"
[ "$(sql <<<"SELECT count(*) FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_collation l ON l.oid = a.attcollation
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND l.collname NOT IN ('default', 'C', 'POSIX')")" = 0 ] ||
  fail "a column names a collation of its own: the upgrade has to refresh that one too (ALTER COLLATION ... REFRESH VERSION)"
# As the nightly backup dumps a database (scripts/lib/backup-common.sh).
cat > "$OUT/backup.sh" <<BACKUP
#!/usr/bin/env bash
docker exec "$ID-db" pg_dump -U "$USER_NAME" -d "$DATABASE" --no-owner --clean --if-exists > "$OUT/backup.sql" && echo "Backup completed successfully."
BACKUP
chmod +x "$OUT/backup.sh"
# Healthy like the service: a login over the network and a search by position.
docker run -d --init --name "$ID-parking" --network "$ID" --memory 64m --label com.docker.compose.project="$ID" \
  --label com.docker.compose.service=parking-service -e PGPASSWORD="$PASSWORD" --health-interval 3s --health-timeout 5s --health-retries 20 \
  --health-cmd "psql -h postgres-parking -U $USER_NAME -d $DATABASE -Atc 'SELECT count(*) FROM parking_spots WHERE ST_DWithin(location, ST_SetSRID(ST_MakePoint(27.1, 38.4), 4326)::geography, 500)'" \
  --entrypoint sleep "$OLD" infinity >/dev/null
docker run -d --name "$ID-alerts" --network none --memory 64m --tmpfs /tmp \
  "$(sed -n '/^  alertmanager:$/,/^    image:/s/^    image: *//p' docker/docker-compose.infra-release-pins.yml)" \
  --config.file=/etc/alertmanager/alertmanager.yml --storage.path=/tmp --cluster.listen-address= >/dev/null
rows_before="$(rows)"; searches_before="$(searches on)"; index_files > "$OUT/files-before"
echo "$searches_before"
[ "$(searches off)" = "$searches_before" ] || fail "the old server's indexes disagree with its tables"
[ "$(sed -n 's/^spots|\([0-9]*\).*/\1/p' <<<"$searches_before")" -gt 20 ] || fail "too few positions to compare"

step "2. prepare, and what the script refuses"
refused upgrade "first run prepare"
host prepare "PREPARED"
image_is "$OLD"
cp "$OUT/backup.sql" "$OUT/backup-before.sql"
PARKING_DB_CLOCK=0315 refused upgrade "too near the nightly backup"
refused finish "not upgraded"

step "3. the wrapper fails in the middle, in both directions"
PARKIO_COMPOSE_FILES_LIST=/nonexistent refused upgrade "the way back did not finish"
[ "$(docker inspect -f '{{.State.Running}}' "$ID-parking")" = false ] || fail "parking-service runs beside a half finished return"
refused upgrade "volumes of an earlier attempt"
host return "BACK ON THE OLD IMAGE"
image_is "$OLD"; no_volume_left; [ "$(rows)" = "$rows_before" ] || fail "other rows after the return"

step "4. a step of the upgrade fails"
sql <<<"CREATE VIEW drill_blocks_the_upgrade AS SELECT name FROM tiger.geocode_settings"
host prepare "PREPARED"
refused upgrade "BACK ON THE OLD IMAGE"
grep -q "INTERRUPTION over" "$OUT/log" || fail "the interruption was not ended"
image_is "$OLD"; no_volume_left; [ "$(rows)" = "$rows_before" ] || fail "other rows after going back"
sql <<<"DROP VIEW drill_blocks_the_upgrade"

step "5. upgrade and check"
host prepare "PREPARED"
docker restart "$ID-alerts" >/dev/null   # it forgets the silences of the steps before
for _ in $(seq 1 30); do docker exec "$ID-alerts" wget -q -O /dev/null http://127.0.0.1:9093/-/ready && break; sleep 1; done
host upgrade "UPGRADED"
image_is "$NEW"
[ "$(docker inspect -f '{{.State.Health.Status}}' "$ID-parking")" = healthy ] || fail "parking-service is not healthy"
host check "CHECKED"
[ "$(rows)" = "$rows_before" ] || fail "other rows after the upgrade"
[ "$(searches on)" = "$searches_before" ] || fail "other answers from the new indexes"
[ "$(searches off)" = "$searches_before" ] || fail "other answers from the new server"
index_files > "$OUT/files-after"
[ "$(cut -d'|' -f1 "$OUT/files-before")" = "$(cut -d'|' -f1 "$OUT/files-after")" ] || fail "other indexes after the upgrade"
[ -z "$(comm -12 <(sort "$OUT/files-before") <(sort "$OUT/files-after"))" ] || fail "an index was not rebuilt"
echo "$(wc -l < "$OUT/files-after") indexes rebuilt"
again="$(sql <<<"WITH again AS (INSERT INTO municipal_facility_source_links (id, facility_id, source_id, external_id, raw_record_hash, first_seen_at, last_seen_at, created_at, updated_at)
  SELECT gen_random_uuid(), facility_id, source_id, external_id, raw_record_hash, first_seen_at, last_seen_at, created_at, updated_at FROM municipal_facility_source_links
  ON CONFLICT DO NOTHING RETURNING 1) SELECT count(*) FROM again")"
[ "$again" = 0 ] || fail "$again unique keys were taken twice"
docker exec "$ID-alerts" amtool --alertmanager.url=http://127.0.0.1:9093 silence query -o json > "$OUT/silences"
python3 - "$OUT/silences" <<'PY'
import datetime, json, sys
wanted = {("alertname=~ServiceDown|CoreServiceDown", "service=parking-service"), ("alertname=PostgresDown", "component=postgres-parking"),
          ("alertname=~GatewayHigh5xxRate|Gateway5xxElevated",)}
found = {}
silences = json.load(open(sys.argv[1], encoding="utf-8"))
for silence in silences:
    matchers = tuple(sorted(f"{m['name']}={'~' if m['isRegex'] else ''}{m['value']}" for m in silence["matchers"]))
    start, end = (datetime.datetime.fromisoformat(silence[key][:19]) for key in ("startsAt", "endsAt"))
    found[matchers] = round((end - start).total_seconds() / 60)
assert found == dict.fromkeys(wanted, 25) and len(silences) == 3, silences
print(f"{len(found)} silences of 25 minutes, for exactly the alerts of the interruption")
PY

step "6. the backup of before the upgrade needs the old image"
if restores "$OUT/backup-before.sql"; then fail "it restores on the new image: correct the runbook"; fi
grep -q 'postgis_tiger_geocoder" is not available' "$OUT/restore-error" || { cat "$OUT/restore-error"; fail "another reason than the runbook's"; }
sql postgres <<<"DROP DATABASE restore_check"

step "7. the old image on the upgraded volume"
docker stop "$ID-parking" "$ID-db" >/dev/null
docker run -d --name "$ID-old" --network none --user 999:999 --memory 384m -v "${ID}_data:/var/lib/postgresql/data" "$OLD" >/dev/null
for _ in $(seq 1 30); do docker exec "$ID-old" pg_isready -q -h 127.0.0.1 -U "$USER_NAME" -d "$DATABASE" && break; sleep 1; done
if sql "" "$ID-old" <<<"SELECT postgis_full_version()" > "$OUT/careless" 2>&1; then fail "PostGIS works on it: correct the runbook"; fi
grep -q 'could not find function' "$OUT/careless" || { cat "$OUT/careless"; fail "another reason than the runbook's"; }
docker stop "$ID-old" >/dev/null; docker rm "$ID-old" >/dev/null
docker start "$ID-db" "$ID-parking" >/dev/null
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$ID-db" "$ID-parking" | sort -u)" = healthy ] && break; sleep 1; done
host check "CHECKED"
[ "$(rows)" = "$rows_before" ] || fail "other rows after the old image ran on the volume"

step "8. parking has written, then return, cut off twice"
sql <<'SQL'
INSERT INTO parking_spots (id, owner_user_id, latitude, longitude, address_text, suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
VALUES (md5('after')::uuid, md5('user-1')::uuid, 38.42, 27.14, 'Yükseltmeden sonra, İğde Sokağı', 'SEDAN', 'STREET_PARKING', 'LEGAL', 'PENDING_VALIDATION', now() + interval '30 minutes');
DELETE FROM parking_sessions WHERE user_id = md5('user-7')::uuid;
SQL
rows_now="$(rows)"; searches_now="$(searches on)"
[ "$rows_now" != "$rows_before" ] || fail "nothing was written"
# As on a full disk: the copy back ends at its first file above a megabyte, and the next time not one byte can be written.
mkdir "$OUT/bin"
for limit in 1048576 0; do
  cat > "$OUT/bin/docker" <<STANDIN
#!/usr/bin/env bash
[[ "\$*" != *" -v ${ID}_data:/to "* ]] || { shift; set -- run --ulimit fsize=$limit "\$@"; }
exec "$(command -v docker)" "\$@"
STANDIN
  chmod +x "$OUT/bin/docker"
  PATH="$OUT/bin:$PATH" refused return "not copied: ${ID}_data-return to ${ID}_data"
  docker start "$ID-db" "$ID-parking" >/dev/null
done
host return "BACK ON THE OLD IMAGE"
image_is "$OLD"; no_volume_left
[ "$(rows)" = "$rows_now" ] || fail "other rows after the return"
[ "$(searches on)" = "$searches_now" ] || fail "other answers after the return"
[ "$(sql <<<"SELECT count(*) FROM parking_sessions WHERE user_id = md5('user-7')::uuid")" = 0 ] || fail "deleted rows came back"
restores "$OUT/backup-before.sql" || { cat "$OUT/restore-error"; fail "the backup of before the upgrade does not restore on the old image"; }
sql postgres <<<"DROP DATABASE restore_check"

step "9. upgrade again, with the script killed while parking-service starts, then finish"
host prepare "PREPARED"
started() { docker inspect -f '{{.State.StartedAt}}' "$ID-parking"; }
start_before="$(started)"
./scripts/parking-database-upgrade.sh upgrade > "$OUT/log" 2>&1 & script=$!
while [ "$(started)" = "$start_before" ] && kill -0 "$script" 2>/dev/null; do sleep 0.2; done
kill -KILL "$script" || true; wait "$script" || true
cat "$OUT/log"; ! grep -q "parking-service is healthy" "$OUT/log" || fail "the script had already seen parking-service healthy"
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$ID-parking")" = healthy ] && break; sleep 1; done
host check "CHECKED"
host finish "FINISHED"
image_is "$NEW"; no_volume_left; [ "$(rows)" = "$rows_now" ] || fail "other rows after the second upgrade"
restores "$OUT/backup.sql" || { cat "$OUT/restore-error"; fail "the new backup does not restore on the new image"; }
echo; echo "PASS: parking's database goes to the new image and back with the same data"
