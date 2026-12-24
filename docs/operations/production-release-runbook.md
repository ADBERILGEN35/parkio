# Production release runbook

How a new version gets into production: ten services and the web app, eleven images, all built from one commit of `api`.
Merging starts no release, and nothing on this page runs by itself. The phone app has its own way
([mobile-release-policy.md](mobile-release-policy.md)).

- **The owner decides** that there is a release, that the images are published (step 3) and that the pins are merged (step 4).
- **Time:** about 40 minutes until the images are published, 5 minutes for the machine's preparation, 35 for the rollout.
- **Not between 02:50 and 04:30 UTC**, and not in the same hour as other work on the machine. The backup runs from 03:30 and
  holds a lock on the tables it copies: a migration that waits for one gives up, and its service starts again until it is done.

## 1. Choose the commit

In a clone of the repository:

```bash
R=ADBERILGEN35/parkio
git fetch origin api
old=<commit in production>              # the newest line of docs/releases/README.md
new=<commit of api, all 40 characters>
gh run list -R "$R" --branch api --commit "$new"     # every run is green
git log --first-parent --oneline "$old..$new"
git diff --stat "$old..$new" -- docker scripts infra ':(glob)services/*/src/main/resources/db/migration/**'
```

Read what the last command lists, and the release notes in the pull requests:

- **A migration:** the version before it must still work with the new tables. It runs beside them for a minute, and it is
  the way back.
- **A new setting without a default:** it goes into the env file of the machine in step 5.
- **A service that needs another one first:** note the order for step 7.
- **Another image or setting of a database, Kafka, Redis or the proxy, and changes under `docker/prometheus`, `docker/caddy`
  or `docker/blackbox`:** step 8.

**The web app against the real services.** The tests of step 2 give the web app made-up answers. This run starts all
services with accounts of its own, and a browser signs in, uploads a photo, shares a spot and finds it (about 10 minutes):

```bash
gh workflow run frontend-real-e2e.yml -R "$R" --ref api -f source_sha="$new"
```

The images are not approved (step 3) before this run is green.

## 2. Build and test the images

```bash
gh workflow run candidate-images.yml -R "$R" --ref api -f source_sha="$new" -f services=all -f acceptance=true
```

About 13 minutes. It builds and scans the eleven images, starts them as a whole and tests them. It publishes nothing. The
run is green and its summary says `accepted-candidate`. What that proves and what it does not:
[CANDIDATE-IMAGES.md](../releases/CANDIDATE-IMAGES.md).

## 3. Publish the images

Only with the owner's yes for this commit:

```bash
gh variable set PARKIO_CANDIDATE_PUBLISH_APPROVED_SHA -R "$R" --body "$new"     # first: without it the run is skipped
gh workflow run candidate-publish.yml -R "$R" --ref api -f run_id=<run of step 2> -f source_sha="$new" \
  -f confirm="PUBLISH ${new:0:12}" -f services=all
```

The run waits until the owner approves the environment `candidate-publication` on its page. When it is green:

```bash
gh variable delete PARKIO_CANDIDATE_PUBLISH_APPROVED_SHA -R "$R"
gh run download <run of step 3> -R "$R" -n "candidate-published-${new:0:12}" -D published
(cd published && sha256sum -c SHA256SUMS)        # published-digests.json holds the eleven pins
```

## 4. Pull request with the pins

A branch from `api` with these sixteen files and nothing else. Every digest comes from `published-digests.json`, none is
typed by hand:

- the four pin files `docker/docker-compose.gmp-release-pins.yml`, `…app-release-pins.yml`, `…auth-release-pin.yml` and
  `…web-release-pin.yml`: the new digest, and in the comment the digest before it;
- eleven records `docs/releases/pin-evidence-<service>-<first 12 characters>.md`;
- the table [Per-service acceptable rollback](disaster-recovery-runbook.md#per-service-acceptable-rollback-n-16).

Somebody who did not write it compares every digest with the file. The merge commit is what the machine gets, so what was
merged into `docker/` and `scripts/` after `$new` comes along: look at it once more
(`git diff --stat "$new" <merge commit> -- docker scripts infra`).

## 5. Bring the files to the machine

On the machine, as root. No container changes in this step. Not while the nightly backup runs (from 03:30 UTC): it works with the
scripts of this folder.

```bash
sudo -i
```

```bash
cd /opt/parkio && umask 022
pins=<merge commit of step 4>
owner="$(stat -c %U .git)"                             # git runs as the owner of the checkout, never as root
g() { sudo -u "$owner" git -C /opt/parkio "$@"; }
g fetch -q --no-tags origin api && g merge-base --is-ancestor "$pins" FETCH_HEAD && echo "on api" || echo "STOP: not on api"
g status --short; df -h /                              # at least 6 GB free
back="/opt/parkio.pre-${pins:0:12}"                    # the way back for this step
[ -e "$back" ] || { cp -aT /opt/parkio "$back.part" && mv "$back.part" "$back"; } || echo "STOP: no way back"
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta
w=scripts/parkio-prod-compose.sh
before="/root/hashes-before-${pins:0:12}.txt"          # step 6 compares with it
[ -s "$before" ] || $w config --hash '*' | sort > "$before"; wc -l "$before"      # more than 30 lines, one for each service
```

```bash
units="parkio-slack-biz-textfile-export.timer parkio-slack-biz-worker.service parkio-slack-biz-waitlist-consumer.service"
systemctl stop $units                                  # they run out of this folder
find . -path ./.git -prune -o -type d -not -user "$owner" -printf '%u:%g %m %p\n' > /root/folders.txt
while read -r who mode dir; do chown "$owner" "$dir"; chmod u+rwx "$dir"; done < /root/folders.txt
g checkout -q -f --detach "$pins"; g rev-parse HEAD
while read -r who mode dir; do [ ! -d "$dir" ] || { chown "$who" "$dir"; chmod "$mode" "$dir"; }; done < /root/folders.txt
line=docker/docker-compose.waitlist-ops-inbox.yml      # only on this machine, the checkout has just taken it away
grep -qx "$line" docker/compose.production.files || echo "$line" >> docker/compose.production.files
./scripts/preflight-hosted-beta.sh --env-file docker/.env.azure-hosted-beta | tail -3      # PREFLIGHT: PASS
systemctl start $units; sleep 20; systemctl is-active $units                              # active, three times
```

- Some folders belong to root, `docker/prometheus` for one. They are handed over **before** the checkout: otherwise git leaves
  their old files in place, moves to the new commit all the same and ends with exit 0. A second checkout then changes nothing.
- A new setting goes into `docker/.env.azure-hosted-beta` by hand **between the two blocks**: after the list, or step 6 does
  not name the container that needs it, and before the preflight. The file stays `600 root:root`.
- From now on every start of Prometheus loads the alert rules of this commit, a restart of the machine too. They change what
  the team's channel receives. Is the owner's yes for them still missing, note that nobody may start it before (step 8).
- Something is wrong: `rsync -ac --delete "/opt/parkio.pre-${pins:0:12}/" /opt/parkio/`, then start the three units again.

## 6. Fetch the images and rehearse

In the same shell. Still nothing changes. The registry login of the machine belongs to another account than root; every `up`
needs it, because the wrapper checks the signature of each image:

```bash
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta DOCKER_CONFIG=/home/<account>/.docker
w=scripts/parkio-prod-compose.sh
$w config --quiet && echo "files and settings fit"
$w config --images | sort -u | while read -r image; do
  docker image inspect "$image" > /dev/null 2>&1 || docker pull -q "$image" || echo "MISSING: $image"
done
$w config --hash '*' | sort | diff "$before" - | awk '/^[<>]/ { print "changes: " $2 }' | sort -u
for s in gateway-service web; do                            # the web image has checks of its own
  $w --dry-run up -d --no-build --no-deps "$s" && echo "rehearsal passed: $s"      # "Recreated" is only the rehearsal
done
```

- Fetch **all** images before the first start. The wrapper refuses every `up` while one of them is missing.
- `changes:` stands before each service that step 5 has changed: the ten services and `web`. Is there another name, read
  [step 8](#8-everything-else-only-when-it-changed) now: a database, Redis and Kafka come before the services. The two helpers
  and the silences at the start of step 7 come before that.
- The databases, ClamAV, Alertmanager and others were made from older files than these. The list leaves them out on purpose:
  that alone is no reason to make them again.
- Check a new setting in the model, one name at a time and never a secret:

  ```bash
  $w config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"][sys.argv[1]]["environment"].get(sys.argv[2]))' <service> <NAME>
  ```

## 7. Roll out, one service at a time

In the shell of [step 6](#6-fetch-the-images-and-rehearse), which has the sign-in. First two silences: an hour for what the
change of a container causes by itself, and six hours for the forecast of the disk. It takes the 2 GB of step 6 for a trend:
with less than about 17 GB free before, it can fire two to five hours later. The alerts for a disk that is nearly full stay on.

```bash
am() { docker exec parkio-alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 "$@"; }
q()  { docker exec parkio-prometheus promtool query instant http://127.0.0.1:9090 "$1"; }
am silence add --author=operator --duration=60m --comment="release" \
  'alertname=~"GatewayDown|CoreServiceDown|ServiceDown|Municipal.*Recovered"'
am silence add --author=operator --duration=6h --comment="images of the release" 'alertname=~"HostDiskWillFillSoon"'
```

The usual order: gateway-service, user-service, notification-service, analytics-service, gamification-service,
moderation-service, media-service, parking-service, auth-service, ai-validation-service, web. Firm in it, unless the release
notes say otherwise: gateway first, web last; moderation, media and gamification before parking; gateway and moderation
before auth.

For each of them:

```bash
s=gateway-service
$w up -d --no-build --no-deps --wait --wait-timeout 420 "$s"
c="parkio-$s-1"; [ "$s" != web ] || c=parkio-web
docker inspect --format '{{.State.Health.Status}} {{.RestartCount}} {{index .Config.Labels "org.opencontainers.image.revision"}}' "$c"
sleep 20; docker logs --since 5m "$c" 2>&1 | grep -c -E ' ERROR |APPLICATION FAILED'
q 'sum(clamp_min(kafka_consumergroup_lag{consumergroup=~"parkio\\..+"}, 0))'        # -1: nothing was read there yet
```

`healthy 0 <commit of the release>`, then `0`, then `=> 0`. For a service with a new migration also:

```bash
ls "services/$s/src/main/resources/db/migration" | sort -V | tail -1        # the number behind the V …
docker exec "parkio-postgres-${s%-service}" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
  "SELECT max(version::int) FILTER (WHERE success), count(*) FILTER (WHERE NOT success) FROM flyway_schema_history"'
```

… is the first number here, and the second is 0. After the gateway:

```bash
a=https://api.parkio.dev
for u in $a/actuator/health $a/api/v1/auth/.well-known/jwks.json $a/api/v1/parking/review-queue; do
  curl -s -o /dev/null --max-time 15 -w "%{http_code} $u\n" "$u"
done      # 200, 200, 401
```

- **The first thing that is not as written: stop.** Do not start the next service. Read `docker logs`, then decide between
  going on and going back.
- **Always `--no-deps` and one name.** Without them `up` also makes every other container again whose files or settings have
  changed since it was made: databases, Kafka, MinIO.
- A service is away for one to two minutes while it changes. The gateway answers 503 for its requests in that time.

## 8. Everything else, only when it changed

In the shell of [step 6](#6-fetch-the-images-and-rehearse) again. A database, Redis, Kafka or the proxy that starts again can
set off `PostgresDown`, `RedisDown`, `KafkaBrokerUnavailable` or `PublicAddressDown`, which the silence of step 7 does not hold:
first add the longer one of the [restart page](host-restart-runbook.md#before), step 6.

**Another name on the list of step 6:** the same `up` line as in step 7, one name at a time, each healthy before the next. A
database, Redis and Kafka go before the services: what depends on them fails for that minute, and events wait in their
outbox. Not this way:

- **The parking database with another version of PostGIS:** [parking-database-upgrade-runbook.md](parking-database-upgrade-runbook.md),
  at a time of its own. A plain `up` would start the new program on data that are not up to date. The same holds for another
  main version of PostgreSQL in any database, which needs a page of its own first.
- Another version of the virus scanner or of another image that Parkio does not build:
  [infrastructure-images.md](infrastructure-images.md#on-the-host), with a silence for what their start causes.
- **`prometheus` and `alertmanager`:** only with the owner's yes. They decide what the team's channel receives. Alertmanager was
  started from another folder (`/opt/parkio-release`); a new container takes the settings of this one.
- MinIO: [minio-upgrade-runbook.md](minio-upgrade-runbook.md). The proxy: [edge-proxy-upgrade.md](edge-proxy-upgrade.md), after
  the services.

**New content in the files of Blackbox, Prometheus and Caddy** is not on that list. A container keeps the old content until it
starts again. The command in step 5 of the [restart page](host-restart-runbook.md#before) prints each file that is newer than
what runs; a container that it does not name stays as it is. Every block here checks the new file with the program of the
container first, and nothing starts when it is not valid.

Blackbox:

```bash
docker run --rm --network none -v "$PWD/docker/blackbox/blackbox.yml:/check.yml:ro" \
  "$(docker inspect --format '{{.Config.Image}}' parkio-blackbox-exporter)" --config.check --config.file=/check.yml \
  && docker restart parkio-blackbox-exporter
```

Prometheus, **only with the owner's yes**: each start loads all alert rules of this folder, also what an earlier release left
out, and they change what the team's channel receives. What the owner has to see before, for each of its files that the
command printed: `docker exec parkio-prometheus cat /etc/prometheus/alerts.yml | diff - docker/prometheus/alerts.yml`.

```bash
docker run --rm --network none --entrypoint promtool -v "$PWD/docker/prometheus:/etc/prometheus:ro" \
  "$(docker inspect --format '{{.Config.Image}}' parkio-prometheus)" check config /etc/prometheus/prometheus.yml \
  && $w up -d --no-build --no-deps --force-recreate prometheus
```

Caddy, the very last: all three addresses are away for a few seconds.

```bash
docker exec -i parkio-caddy caddy validate --adapter caddyfile --config - < docker/caddy/Caddyfile \
  && docker restart parkio-caddy
```

Afterwards `https://app.parkio.dev/` and `https://api.parkio.dev/actuator/health` answer 200, `https://media.parkio.dev/`
answers 403.

## 9. Afterwards

- `q 'up == 0'` prints nothing; `docker ps -a --filter name=parkio` shows every container up, except `parkio-minio-setup`.
- Sign in to the app, look at the map and open a photo.
- `am silence query`, then `am silence expire <id>` for the one with the comment `release`. The longer ones end by themselves.
- Write the release into the list in [docs/releases/README.md](../releases/README.md), with what you left out in step 8. The
  next release does not list it again.
- The next morning: the backup of the night is there ([host-restart-runbook.md](host-restart-runbook.md#before), step 1).
- Old images take about 2 GB for each release. Remove them by name and keep the last two releases:
  [hosted-beta-disk-cleanup.md](hosted-beta-disk-cleanup.md).

## The way back

Forward is the rule: correct the code, or put another digest into the pin file, and go through steps 4 to 7 for that service.
The digest of the release before is such a pin only when the table
[Per-service acceptable rollback](disaster-recovery-runbook.md#per-service-acceptable-rollback-n-16) and the pull requests of
the release have nothing against it, and the owner agrees: an older version may not be able to read what the new one has
written. Its image is still on the machine. The database never goes back.
