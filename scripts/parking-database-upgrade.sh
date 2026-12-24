#!/usr/bin/env bash
# Moves parking's database from the image in the "# previous:" line of its pin to the pinned image, and back.
# Runbook: docs/operations/parking-database-upgrade-runbook.md. As root, from the deploy tree on the host:
#
#   ./scripts/parking-database-upgrade.sh prepare   no interruption: pulls the image, dry run, backup
#   ./scripts/parking-database-upgrade.sh upgrade   the interruption; goes back by itself when a check fails
#                                                   before parking-service runs again
#   ./scripts/parking-database-upgrade.sh check     read only: versions, indexes, health
#   ./scripts/parking-database-upgrade.sh finish    after a look at the app: removes the copy, takes a backup
#   ./scripts/parking-database-upgrade.sh return    back to the old image, from wherever the upgrade stands
#
# scripts/ci/parking-database-upgrade-drill.sh runs this same file on synthetic data. Only the drill sets PARKING_DB_*.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1

DB="${PARKING_DB_CONTAINER:-parkio-postgres-parking}"
ALERTMANAGER="${PARKING_DB_ALERTMANAGER:-parkio-alertmanager}"
BACKUP="${PARKING_DB_BACKUP:-./scripts/run-production-backup.sh}"
WORK="${PARKING_DB_WORK:-/root/parking-database-upgrade}"
CLOCK="${PARKING_DB_CLOCK:-$(date -u +%H%M)}"
LOCK=/var/lock/parkio-backup.lock
# A volume has this file while it is incomplete. It names the volume that the content comes from. It is written once: on a full disk a
# second time could leave it empty.
UNFINISHED=parking-database-upgrade.unfinished

say() { echo "$(date -u +%H:%M:%SZ) $*"; }
stop() { say "STOP: $*"; exit 1; }
one() { [ "$(wc -w <<<"$1")" -eq 1 ]; }

pin="$(tr -d '\r' < docker/docker-compose.infra-release-pins.yml | sed -n '/^  postgres-parking:$/,/^    image:/p')"
NEW="$(sed -n 's/^    image: *//p' <<<"$pin")"
OLD="$(sed -n 's/^    # previous: *\([^ ]*\).*/\1/p' <<<"$pin")"
reference='^postgis/postgis@sha256:[0-9a-f]{64}$'
[[ "$NEW" =~ $reference && "$OLD" =~ $reference && "$NEW" != "$OLD" ]] ||
  stop "the pin of postgres-parking does not name a new and a previous image"

PROJECT="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB")" || stop "no container $DB"
VOLUME="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$DB")"
NETWORK="$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$DB")"
PARKING="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" --filter label=com.docker.compose.service=parking-service)"
{ one "$VOLUME" && one "$NETWORK" && one "$PARKING"; } || stop "expected one volume, one network and one container of parking-service"
NETWORK="${NETWORK% }"
COPY="$VOLUME-before-upgrade"
RETURN="$VOLUME-return"
{ mkdir -p "$WORK" && chmod 700 "$WORK"; } || stop "$WORK cannot be made"

# runs IMAGE: the database container was made from IMAGE.
runs() {
  local id
  id="$(docker image inspect -f '{{.Id}}' "$1" 2>/dev/null)" && [ "$(docker inspect -f '{{.Image}}' "$DB")" = "$id" ]
}
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$1")" = healthy ]; }

# sql DATABASE [CONTAINER]: runs the statements on stdin and stops at the first error. An empty DATABASE is parking's.
# The server's notices go to a file: until a database is up to date, every connection to it gets a warning.
sql() {
  docker exec -i "${2:-$DB}" sh -c 'exec psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${1:-$POSTGRES_DB}"' sh "$1" \
    2>> "$WORK/messages.txt" && return 0
  tail -n 5 "$WORK/messages.txt" >&2; return 1
}

# state [CONTAINER]: what must not change. Per table the rows and a checksum over them, the sequences, the names of all indexes,
# constraints, triggers and functions, and what lies within 5 km of three places.
state() {
  sql "" "${1:-$DB}" <<'SQL'
SET TimeZone = 'UTC';
SELECT format('SELECT %L, count(*), sum(hashtextextended(t::text, 0)::numeric) FROM %s t', c.oid::regclass, c.oid::regclass)
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
   AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
 ORDER BY c.relname COLLATE "C" \gexec
SELECT format('SELECT %L, last_value, is_called FROM %s', c.oid::regclass, c.oid::regclass)
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' ORDER BY c.relname COLLATE "C" \gexec
SELECT kind, count(*), md5(string_agg(name, ' ' ORDER BY name COLLATE "C")) FROM (
  SELECT 'indexes', indexname::text FROM pg_indexes WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys'
  UNION ALL SELECT 'constraints', conrelid::regclass || '.' || conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0
  UNION ALL SELECT 'triggers', t.tgrelid::regclass || '.' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
  UNION ALL SELECT 'functions', p.proname::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
     AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
) AS object(kind, name) GROUP BY kind ORDER BY kind;
SELECT format('SELECT %L, place, count(*), round(sum(ST_Distance(%I, at))::numeric, 1)
                 FROM %I, (VALUES (''Izmir'', ST_SetSRID(ST_MakePoint(27.1428, 38.4237), 4326)::geography),
                                  (''Istanbul'', ST_SetSRID(ST_MakePoint(28.9784, 41.0082), 4326)::geography),
                                  (''Ankara'', ST_SetSRID(ST_MakePoint(32.8597, 39.9334), 4326)::geography)) AS p(place, at)
                WHERE ST_DWithin(%I, at, 5000) GROUP BY place ORDER BY place COLLATE "C"',
              'metres within 5 km: ' || f_table_name, f_geography_column, f_table_name, f_geography_column)
  FROM geography_columns WHERE f_table_schema = 'public' ORDER BY f_table_name COLLATE "C" \gexec
SQL
}

# same [CONTAINER]: the data are those that `state` wrote down at the beginning of the interruption.
same() {
  if [ -s "$WORK/before" ] && state "$@" > "$WORK/now" && cmp -s "$WORK/before" "$WORK/now"; then
    say "same data: $(wc -l < "$WORK/now") lines"; return 0
  fi
  diff "$WORK/before" "$WORK/now" | head -n 20
  say "these are not the data of before"; return 1
}

databases() { sql postgres <<<"SELECT datname FROM pg_database WHERE datallowconn ORDER BY datname"; }

# bring_up_to_date: extensions, indexes and collation version of every database, the templates included. The new image has no
# postgis_tiger_geocoder (addresses of the United States), which the old one had installed; nothing uses it.
bring_up_to_date() {
  local names name
  names="$(databases)" && [ -n "$names" ] || return 1
  for name in $names; do
    say "database $name: extensions, indexes, collation version, statistics"
    sql "$name" <<'SQL' || return 1
SET client_min_messages = warning;
DROP EXTENSION IF EXISTS postgis_tiger_geocoder;
SELECT format('ALTER EXTENSION %I UPDATE', e.extname)
  FROM pg_extension e JOIN pg_available_extensions a ON a.name = e.extname
 WHERE a.default_version IS DISTINCT FROM e.extversion ORDER BY e.extname <> 'postgis', e.extname \gexec
REINDEX DATABASE;
SELECT format('ALTER DATABASE %I REFRESH COLLATION VERSION', current_database()) \gexec
ANALYZE;
SQL
  done
}

# up_to_date: fails and prints what is left when a database is not up to date.
up_to_date() {
  local names name left=""
  names="$(databases)" && [ -n "$names" ] || return 1
  for name in $names; do
    left+="$(sql "$name" <<'SQL' || echo "$name cannot be read"
SELECT format('%s: extension %s %s', current_database(), e.extname, e.extversion)
  FROM pg_extension e LEFT JOIN pg_available_extensions a ON a.name = e.extname WHERE a.default_version IS DISTINCT FROM e.extversion;
SELECT format('%s: collation version %s', datname, datcollversion) FROM pg_database
 WHERE datname = current_database() AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid);
SQL
)"
  done
  [ -z "$left" ] && { say "extensions and collation versions are those of the image"; return 0; }
  echo "$left"; return 1
}

# indexes: checks every B-tree index of parking, against its table too. The transaction takes amcheck away again.
indexes() {
  sql "" <<'SQL'
SET client_min_messages = warning;
BEGIN;
CREATE EXTENSION IF NOT EXISTS amcheck;
CREATE TEMP TABLE checked (index regclass) ON COMMIT DROP;
DO $$
DECLARE i oid;
BEGIN
  FOR i IN SELECT c.oid FROM pg_class c JOIN pg_am a ON a.oid = c.relam
            WHERE a.amname = 'btree' AND c.relkind = 'i' AND c.relnamespace = 'public'::regnamespace LOOP
    PERFORM bt_index_check(i, true);
    INSERT INTO checked VALUES (i);
  END LOOP;
END $$;
SELECT count(*) || ' indexes are in order and complete' FROM checked;
ROLLBACK;
SQL
}

# start_database IMAGE: makes the database container from IMAGE, whatever the deploy tree names, and waits until it is healthy.
name_image() { printf 'services:\n  postgres-parking:\n    image: %s\n' "$1" > "$WORK/image.yml"; }
start_database() {
  if name_image "$1" && ./scripts/parkio-prod-compose.sh -f "$WORK/image.yml" up -d --no-build --no-deps --wait --wait-timeout 180 \
    postgres-parking < /dev/null && runs "$1"; then return 0; fi
  docker logs --since 5m --tail 10 "$DB"; say "the database did not start from $1"; return 1
}

start_parking() {
  docker start "$PARKING" >/dev/null || return 1
  for _ in $(seq 1 100); do
    healthy "$PARKING" && { say "parking-service is healthy"; return 0; }
    sleep 3
  done
  say "parking-service is not healthy"; return 1
}

# For a shell in the new image: the database in /from was shut down, so its files are complete.
SHUT_DOWN='pg_controldata /from | grep -q "^Database cluster state: *shut down$" || { echo "not a database that was shut down"; exit 1; }'

# replace FROM TO: gives volume TO the content of volume FROM, writes it to the disk and compares the two.
replace() {
  # The container of a script that was killed works on, and two of them would disturb each other.
  docker rm -f "$VOLUME-copying" >/dev/null 2>&1
  if docker volume inspect "$1" >/dev/null 2>&1 && docker run --rm --name "$VOLUME-copying" --network none -v "$1:/from:ro" -v "$2:/to" \
    --entrypoint sh "$NEW" -c "$SHUT_DOWN"'
      note="/to/$1"
      [ -s "$note" ] || { echo "$2" > "$note" && sync "$note"; } || { rm -f "$note"; exit 1; }
      find /to -mindepth 1 ! -path "$note" -delete && cp -a /from/. /to/ && sync -f /to && rm "$note" && sync -f /to || exit 1
      diff -r -x "$1" /from /to || { echo "$2" > "$note"; exit 1; }' sh "$UNFINISHED" "$1"; then
    say "copied, identical: $1 to $2"; return 0
  fi
  say "not copied: $1 to $2"; return 1
}

# unfinished: when a way back was cut off while it copied, prints the volume that it copied from. Only that one is complete then,
# whatever has been started since.
unfinished() {
  docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint sh "$NEW" -c '[ ! -e "/data/$1" ] || cat "/data/$1"' sh "$UNFINISHED"
}

# mark NAME: volume NAME is complete. marked NAME: it is, and parking-service has not run since: the marker knows its last start.
mark() { docker volume create --label "parking-started=$(docker inspect -f '{{.State.StartedAt}}' "$PARKING")" "$1-verified" >/dev/null; }
marked() {
  [ "$(docker inspect -f '{{.State.Running}} {{.State.StartedAt}}' "$PARKING")" = \
    "false $(docker volume inspect -f '{{index .Labels "parking-started"}}' "$1-verified" 2>/dev/null)" ]
}
# Only this script makes these four. They hold users' data that an erasure does not reach.
leftovers() { docker volume ls -q | grep -F -x -e "$COPY" -e "$COPY-verified" -e "$RETURN" -e "$RETURN-verified"; }
remove_leftovers() {
  local volume
  for volume in $(leftovers); do docker volume rm "$volume" >/dev/null || return 1; done
}
no_leftovers() {
  [ -z "$(leftovers)" ] || stop "volumes of an earlier attempt. One may be the only complete copy, so run return: $(leftovers | tr '\n' ' ')"
}

# silence: exactly the alerts that this interruption causes, with an end. Planned work sends nothing to Slack.
silence() {
  [ -n "$(docker ps -q --filter "name=^/$ALERTMANAGER\$")" ] || { say "$ALERTMANAGER does not run: no alert goes out"; return 0; }
  local add=(docker exec "$ALERTMANAGER" amtool --alertmanager.url=http://127.0.0.1:9093 silence add --author=operator --duration=25m
    --comment="planned work on parking's database")
  "${add[@]}" 'alertname=~"ServiceDown|CoreServiceDown"' service=parking-service >/dev/null &&
    "${add[@]}" alertname=PostgresDown component=postgres-parking >/dev/null &&
    "${add[@]}" 'alertname=~"GatewayHigh5xxRate|Gateway5xxElevated"' >/dev/null && say "the alerts of this interruption are silent for 25 minutes"
}

take_backup() {
  if flock -n "$LOCK" "$BACKUP" > "$WORK/$1.log" 2>&1 < /dev/null && grep -q 'Backup completed successfully' "$WORK/$1.log"; then
    say "backup complete"; return 0
  fi
  tail -n 5 "$WORK/$1.log"; return 1
}

# interrupt: nobody writes from here on, and the nightly backup cannot begin before this script has ended.
interrupt() {
  exec 9> "$LOCK"; flock -n 9 || stop "a backup is running"
  silence || stop "the alerts could not be silenced; nothing was changed"
  say "INTERRUPTION begins"
  docker stop "$PARKING" >/dev/null || stop "parking-service does not stop"
}

# back_to NAME: puts volume NAME back under the old image. It is exact, because parking-service has not run since it was made, or had
# no complete database to write to.
back_to() {
  { marked "$1" || [ "$(unfinished)" = "$1" ]; } && docker stop "$DB" >/dev/null && replace "$1" "$VOLUME" &&
    start_database "$OLD" && same && start_parking && remove_leftovers && rm -f "$WORK/prepared" "$WORK/upgraded" &&
    say "INTERRUPTION over" && say "BACK ON THE OLD IMAGE"
}

# dump_to_return: parking has written since the upgrade, so its present data go to an old server on an empty volume.
dump_to_return() {
  state > "$WORK/before" && docker volume create "$RETURN" >/dev/null &&
    docker run -d --name "$RETURN" --network "$NETWORK" --user 999:999 --cap-drop ALL --security-opt no-new-privileges \
      --memory 384m --shm-size 128m --env-file <(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$DB" | grep '^POSTGRES_') \
      -v "$RETURN:/var/lib/postgresql/data" "$OLD" >/dev/null || return 1
  # Over TCP: the server that sets the volume up listens on the socket only.
  for _ in $(seq 1 60); do
    docker exec "$RETURN" sh -c 'pg_isready -q -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' && break
    sleep 2
  done
  # psql of the new image, because the old one does not know the \restrict in the dump. The old image has set up the extensions.
  docker exec "$DB" bash -o pipefail -c 'export PGPASSWORD="$POSTGRES_PASSWORD"
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -e postgis -e fuzzystrmatch -N topology -N "tiger*" |
      psql -X -q -v ON_ERROR_STOP=1 --single-transaction -o /dev/null -h "$1" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' bash "$RETURN" &&
    sql "" "$RETURN" <<<"ANALYZE" && same "$RETURN" && docker stop -t 120 "$RETURN" >/dev/null && docker rm "$RETURN" >/dev/null &&
    docker run --rm --network none -v "$RETURN:/from:ro" --entrypoint sh "$NEW" -c "$SHUT_DOWN" && mark "$RETURN"
}
# forget_return: removes what an earlier `return` left. Only while the database's own volume is complete.
forget_return() { docker rm -f "$RETURN" >/dev/null 2>&1; docker volume rm "$RETURN-verified" "$RETURN" >/dev/null 2>&1; }

case "${1:-}" in
prepare)
  docker pull -q "$NEW" >/dev/null || stop "the new image cannot be pulled"
  docker image inspect "$OLD" >/dev/null 2>&1 || stop "the old image is not on this host: without it there is no way back"
  runs "$OLD" || stop "$DB was not made from the old image"
  no_leftovers
  room="$(docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint sh "$NEW" -c 'du -sm /data 2>/dev/null | cut -f1; df -Pm /data | awk "NR == 2 {print \$4}"')"
  [[ "$room" =~ ^([0-9]+)[[:space:]]+([0-9]+)$ ]] || stop "the size of the data cannot be read"
  say "the data take ${BASH_REMATCH[1]} MB, free are ${BASH_REMATCH[2]} MB"
  [ "${BASH_REMATCH[2]}" -gt $((BASH_REMATCH[1] * 3 + 3000)) ] || stop "no room for the copy, the new indexes and a return"
  name_image "$NEW"
  ./scripts/parkio-prod-compose.sh -f "$WORK/image.yml" --dry-run up -d --no-build --no-deps postgres-parking > "$WORK/dry-run.txt" 2>&1 < /dev/null ||
    { tail -n 5 "$WORK/dry-run.txt"; stop "the dry run failed"; }
  touched="$(grep -o -E 'Container [^ ]+ +(Recreate|Create|Start)' "$WORK/dry-run.txt" | awk '{print $2}' | sed -E 's/^[0-9a-f]{12}_//' | sort -u | tr '\n' ' ')"
  [ "$touched" = "$DB " ] || stop "the dry run touches: $touched"
  say "the dry run touches only $DB"
  state > "$WORK/rehearsal" || stop "the data cannot be read"
  say "the data can be read: $(wc -l < "$WORK/rehearsal") lines"
  take_backup backup-before || stop "no backup, no upgrade"
  echo "$NEW" > "$WORK/prepared"
  say "PREPARED"
  ;;
upgrade)
  { [ "$(cat "$WORK/prepared" 2>/dev/null)" = "$NEW" ] && [ -n "$(find "$WORK/prepared" -mmin -720)" ]; } || stop "first run prepare, not more than 12 hours before"
  { [ $((10#$CLOCK)) -lt 250 ] || [ $((10#$CLOCK)) -gt 430 ]; } || stop "too near the nightly backup (03:30 UTC)"
  runs "$OLD" || stop "$DB was not made from the old image"
  no_leftovers
  interrupt
  if ! { state > "$WORK/before" && docker stop "$DB" >/dev/null && replace "$VOLUME" "$COPY" && mark "$COPY"; }; then
    docker start "$DB" >/dev/null; start_parking; remove_leftovers
    stop "no exact copy, so there was no upgrade; the database is as it was"
  fi
  if start_database "$NEW" && bring_up_to_date && up_to_date && same; then
    # Before the wait: parking-service may become healthy after this script gave up or was ended, and `finish` asks for this file.
    echo "$NEW" > "$WORK/upgraded"
    start_parking || stop "the data are upgraded. Read the log of parking-service: once it is healthy go on with check, otherwise run return"
    say "INTERRUPTION over"
    say "UPGRADED"
  else
    say "a check failed before parking-service ran: the copy comes back"
    back_to "$COPY" || stop "the way back did not finish. Do not start parking-service. Repair the cause above, then run return"
    exit 1
  fi
  ;;
check)
  docker inspect -f '{{.Name}} {{.Config.Image}} {{.State.Status}} {{.State.Health.Status}}' "$DB" "$PARKING"
  runs "$NEW" || stop "$DB was not made from the new image"
  sql "" <<<"SELECT version(); SELECT postgis_full_version()"
  up_to_date || stop "the upgrade is not complete"
  indexes || stop "an index is wrong: REINDEX it, then check again"
  healthy "$PARKING" || stop "parking-service is not healthy"
  leftovers
  say "CHECKED"
  ;;
finish)
  { [ "$(cat "$WORK/upgraded" 2>/dev/null)" = "$NEW" ] && runs "$NEW" && healthy "$PARKING"; } || stop "not upgraded, or parking-service is not healthy"
  { from="$(unfinished)" && [ -z "$from" ]; } || stop "a return was cut off: run return again"
  remove_leftovers || stop "the copy could not be removed"
  take_backup backup-after || stop "the copy is gone, but the backup failed: run finish again"
  rm -f "$WORK/prepared" "$WORK/upgraded"
  say "FINISHED"
  ;;
return)
  again="Do not start parking-service. Repair the cause above, then run return again"
  # Before anything is removed: the volume of the database may be incomplete, and then the copy is all there is.
  from="$(unfinished)" || stop "the volume of the database cannot be read"
  if [ -z "$from" ] && marked "$RETURN"; then from="$RETURN"; fi
  if [ -z "$from" ] && marked "$COPY"; then from="$COPY"; fi
  if [ -n "$from" ]; then
    interrupt; back_to "$from" || stop "$again"
  elif runs "$OLD"; then
    { docker start "$DB" >/dev/null && start_parking && remove_leftovers; } || stop "the old image is in place, but parking-service is not healthy"
    say "BACK ON THE OLD IMAGE: the volume had not been changed"
  else
    interrupt
    forget_return
    if ! dump_to_return; then
      forget_return; docker start "$DB" >/dev/null; start_parking
      stop "the present data could not be moved; parking goes on with the new image"
    fi
    back_to "$RETURN" || stop "$again"
  fi
  ;;
*) sed -n '2,12p' "$0"; exit 2 ;;
esac
