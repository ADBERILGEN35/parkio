# MinIO upgrade runbook: September 2024 to the Chainguard fork

**Status:** done. Published as `2026-12-21-2` (run 51446533677), pinned in #1145, and on the production host since 2026-12-23, 23:18Z. The next version takes the same steps.

| Step | Where | Interruption |
|---|---|---|
| [1. Publish the images](#1-publish-the-images) | GitHub Actions, with the owner's approval | none |
| [2. Move the pins](#2-move-the-pins) | pull request into `api` | none |
| [3. Upgrade the host](#3-upgrade-the-host) | production host | about 5 minutes for photos and uploads (2 min 46 s on 2026-12-23) |
| [4. Going back](#4-going-back) | production host | about the same again |

## Why

- Upstream archived `minio/minio` and `minio/mc`. It publishes no community images or binaries any more, so the September 2024 images get no fixes.
- The owner chose Chainguard's fork on 2026-12-07. It is AGPLv3, takes mostly security and dependency fixes, and reads the existing data in place. Chainguard promises best effort, not support.
- Parkio builds both images from source ([`docker/minio/Dockerfile`](../../docker/minio/Dockerfile)), pinned by commit: the fork's server with one dependency raised, and upstream's last `mc` with newer dependencies.

Trivy 0.64.1, unique CRITICAL / HIGH:

| | September 2024 (Go binaries only, database of 2026-12-07) | New image (OS packages included, database of 2026-12-22) |
|---|---|---|
| server | 5 / 75 | 0 / 0 |
| `mc` | 2 / 51 | 0 / 0 |

## What the drill proves

[`scripts/ci/minio-upgrade-drill.sh`](../../scripts/ci/minio-upgrade-drill.sh) runs on synthetic data in the `MinIO upgrade drill` workflow, which also runs the media and object-lock integration tests against the new server.

- **Upgrade in place works.** Content, metadata, versions, delete markers, retention, policies, users and earlier presigned URLs are unchanged. `minio-setup` succeeds, and an old `mc mirror` backup restores into the new server.
- **The old server cannot run on the upgraded volume.** It starts and reports healthy, but photo reads answer 500. Starting the new server again repairs that.
- **Both ways back work**: putting the copy of before the upgrade back, and copying the photos over S3 to the old server.

## 1. Publish the images

The [`MinIO upgrade drill`](../../.github/workflows/minio-upgrade-drill.yml) workflow publishes the images it has just built, scanned and drilled. Nobody needs a GHCR login.

It pushes to two packages of its own, `parkio/minio-server` and `parkio/minio-client`, and creates them the first time. The September 2024 images stay in `parkio/minio` and `parkio/mc`, which GitHub Actions can only read.

1. Set the repository variable to the commit of `api` and start the workflow. GitHub shows no "Run workflow" button, because the file is not on `master`:

   ```bash
   SHA="$(gh api repos/ADBERILGEN35/parkio/commits/api --jq .sha)"
   gh variable set PARKIO_MINIO_PUBLISH_APPROVED_SHA --repo ADBERILGEN35/parkio --body "$SHA"
   gh workflow run minio-upgrade-drill.yml --repo ADBERILGEN35/parkio --ref api \
     -f publish_tag=2026-12-21 -f confirm="PUBLISH MINIO ${SHA:0:12}"
   ```

   If `api` moves on in between, the run stops before it builds. Run the block again.
2. When the drill is green, the job `Publish the drilled MinIO images` waits for the owner. Approve the environment `candidate-publication`, or reject it: another run on `api` waits until then.
3. When the job is green, clear the variable: `gh variable delete PARKIO_MINIO_PUBLISH_APPROVED_SHA --repo ADBERILGEN35/parkio`.
4. The job's summary shows both digests. The artifact `minio-published` keeps them for 90 days with the image ids, the platform, the tag and the commit.

- **A tag is never moved.** If the tag already names another image, the job stops before it pushes anything. Every new run builds new images, so publish a second build under a new tag, for example `2026-12-21-2`.
- **The packages are public.** GitHub creates them that way when a workflow of a public repository pushes them, and a public package cannot be made private again. The owner accepted this on 2026-12-23: they hold only public software, built by the public [`docker/minio/Dockerfile`](../../docker/minio/Dockerfile), and no setting or key of Parkio. The September 2024 images and the application images stay private.
- **After any other failure of this job** use "Re-run failed jobs" within 7 days: it publishes the same images, and completes a run that pushed only one of the two. The variable must still be set, or the job is skipped.

### Without the workflow

Only if GitHub Actions can not publish. Run it from a clean checkout of `api`, after `docker login ghcr.io` with a token that has `write:packages`. If the push is refused because the workflow already created the package, give your account write access in its settings. In Git Bash on Windows, first run `export MSYS_NO_PATHCONV=1`.

```bash
TAG=2026-12-21
for pair in server:minio-server mc:minio-client; do
  docker buildx build --platform linux/amd64 --provenance=false --sbom=false --push \
    --target "${pair%%:*}" -t "ghcr.io/adberilgen35/parkio/${pair##*:}:$TAG" docker/minio
  docker buildx imagetools inspect "ghcr.io/adberilgen35/parkio/${pair##*:}:$TAG" --format '{{.Manifest.Digest}}'
done
```

The two printed digests are the only names used from here on. Scan and drill what was pushed. Both must pass:

```bash
export MINIO_NEW_IMAGE=ghcr.io/adberilgen35/parkio/minio-server@sha256:<server digest>
export MINIO_NEW_MC_IMAGE=ghcr.io/adberilgen35/parkio/minio-client@sha256:<mc digest>
docker pull "$MINIO_NEW_IMAGE" && docker pull "$MINIO_NEW_MC_IMAGE"
TRIVY_IMAGE="$(sed -n 's/^FROM //p' .github/actions/trivy-image/Dockerfile)"
for image in "$MINIO_NEW_IMAGE" "$MINIO_NEW_MC_IMAGE"; do
  docker save "$image" -o scan.tar
  docker run --rm -v "$PWD/scan.tar:/scan.tar:ro" "$TRIVY_IMAGE" \
    image --input /scan.tar --scanners vuln --severity HIGH,CRITICAL --exit-code 1 || echo "STOP: $image"
done
rm -f scan.tar
bash scripts/ci/minio-upgrade-drill.sh
```

## 2. Move the pins

Replace both images everywhere except in the records and the drill. The block reads the present pins from the compose file, so it also works for the next version. The first line of `sed` moves whole references, the second the digests that stand alone:

```bash
NEW_SERVER=<server digest, without sha256:>
NEW_MC=<client digest, without sha256:>
pinned() { sed -n "s#.*{$1:-ghcr.io/adberilgen35/\(parkio/[a-z-]*@sha256:[0-9a-f]\{64\}\)}.*#\1#p" docker/docker-compose.yml | head -n 1; }
OLD_SERVER="$(pinned MINIO_IMAGE)"; OLD_MC="$(pinned MINIO_MC_IMAGE)"; echo "$OLD_SERVER $OLD_MC"   # two references
CHECK=scripts/ci/assert-minio-image-pins.sh
git grep -lE "${OLD_SERVER#*:}|${OLD_MC#*:}" -- . ':!agent-tools' ':!docs/operations/minio-*.md' ':!scripts/ci/minio-upgrade-drill.sh' ":(exclude)$CHECK" |
  xargs sed -i -e "s#$OLD_SERVER#parkio/minio-server@sha256:$NEW_SERVER#g; s#$OLD_MC#parkio/minio-client@sha256:$NEW_MC#g" \
    -e "s/${OLD_SERVER#*:}/$NEW_SERVER/g; s/${OLD_MC#*:}/$NEW_MC/g"
sed -i -e "s/^NEW_SERVER_DIGEST=.*/NEW_SERVER_DIGEST='$NEW_SERVER'/" -e "s/^NEW_MC_DIGEST=.*/NEW_MC_DIGEST='$NEW_MC'/" "$CHECK"
./scripts/ci/assert-minio-image-pins.sh
```

In the same pull request:
- **Add `MINIO_IMAGE` and `MINIO_MC_IMAGE` with the new references to `docker/.env.invite-production.example`.** The invite-production rollback job renders its environment from this checkout but takes the compose files from the release it returns to. Without these lines, a later rollback there would start the September 2024 server on an upgraded volume.
- Add the new images to the table in [minio-ghcr-amd64.md](minio-ghcr-amd64.md), and correct the `RELEASE.2024-09-…` comments next to the changed pins.

**This pull request changes nothing on the production host.** Its env file names both images itself, and those lines win over the compose files. Step 3 changes them.

## 3. Upgrade the host

The images must be published. The pins should be merged, but the host does not need them. Do not run it during an application rollout or near the nightly backup (03:30 UTC).

**During the interruption** photos do not load, and uploading or deleting a photo fails; everything else works. Account erasures wait and are carried out afterwards. Expect about 5 minutes, and announce 15: most of it is the wrapper's image checks and the start of media-service. `ServiceDown` and `CoreServiceDown` for media-service and `MinIODown` fire after 2 minutes and resolve by themselves.

### 3a. Prepare (no interruption)

Work as root in one `bash` session that survives a lost connection, for example in `tmux`. If the session is lost, run this block again: it changes nothing. Then set `BEFORE` to the last line you noted, for example `BEFORE='8 photos, checksum 0123456789abcdef'`.

```bash
cd /opt/parkio
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta DOCKER_CONFIG=/home/<account>/.docker  # the account that is signed in: ls /home/*/.docker/config.json
NEW=ghcr.io/adberilgen35/parkio/minio-server@sha256:<server digest>
NEW_MC=ghcr.io/adberilgen35/parkio/minio-client@sha256:<mc digest>
VOLUME=parkio_minio-data
COPY=parkio-minio-before-upgrade
RETURN=parkio-minio-return
BUCKET=parkio-media
OLD_LINES=/root/minio-images-before-upgrade.txt
[ -s "$OLD_LINES" ] || grep -E '^MINIO_(MC_)?IMAGE=' "$PARKIO_ENV_FILE" > "$OLD_LINES"
OLD="$(sed -n 's/^MINIO_IMAGE=//p' "$OLD_LINES" | tr -d "\"'")"
OLD_MC="$(sed -n 's/^MINIO_MC_IMAGE=//p' "$OLD_LINES" | tr -d "\"'")"
MEDIA="$(docker ps -aq --filter label=com.docker.compose.project=parkio --filter label=com.docker.compose.service=media-service)"
NETWORK="$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' parkio-minio)"

credentials() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' parkio-minio | grep '^MINIO_ROOT_\(USER\|PASSWORD\)='; }

# in_store SCRIPT: runs SCRIPT with mc. `store` is the server in the container $SERVER, normally parkio-minio.
in_store() {
  docker run --rm --network "$NETWORK" --env-file <(credentials) -e BUCKET="$BUCKET" -e SERVER="${SERVER:-parkio-minio}" -e MC_CONFIG_DIR=/tmp/.mc --entrypoint sh "$NEW_MC" -c '
    set -euo pipefail
    printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set store "http://$SERVER:9000" >/dev/null
    '"$1"
}

# state: reads every photo with its metadata, and prints their number and one checksum over all of them.
state() {
  in_store 'mc find "store/$BUCKET" | sort > /tmp/list
    while read -r object; do
      content="$(mc cat "$object" | sha256sum)"
      details="$(mc stat --json "$object")"
      echo "$object $content $(echo "$details" | grep -o "\"metadata\":{[^}]*}")"
    done < /tmp/list > /tmp/state
    echo "$(wc -l < /tmp/state) photos, checksum $(sha256sum < /tmp/state | cut -c1-16)"'
}

# same STATE: compares STATE with $BEFORE.
same() {
  echo "$1"
  [ -n "$BEFORE" ] && [ "$1" = "$BEFORE" ] && { echo "SAME STATE"; return 0; }
  echo "STOP: not the state of before: $BEFORE"; return 1
}

# presigned: reads one photo through a presigned URL, as the apps do.
presigned() {
  in_store 'mc find "store/$BUCKET" > /tmp/list; object="$(head -n 1 /tmp/list)"
    url="$(mc share download --json --expire 10m "$object" | sed -E "s/.*\"share\":\"([^\"]+)\".*/\1/; s/\\\\u0026/\&/g")"
    curl -s -o /dev/null -w "presigned read: %{http_code}\n" "$url"'
}

# replace FROM TO: gives volume TO the content of volume FROM, and compares them. Refuses a FROM without MinIO data.
replace() {
  docker volume inspect "$1" >/dev/null && docker run --rm --network none -v "$1:/from:ro" -v "$2:/to" --entrypoint sh "$NEW" -c \
    'test -d /from/.minio.sys && find /to -mindepth 1 -delete && cp -a /from/. /to/ && diff -r /from /to && echo "copied, identical"' && return 0
  echo "STOP: not copied"; return 1
}

# old_server_in_place: true while the container still has the image of before the upgrade.
old_server_in_place() {
  local id
  id="$(docker image inspect -f '{{.Id}}' "$OLD")" && [ "$(docker inspect -f '{{.Image}}' parkio-minio)" = "$id" ] &&
    { echo "parkio-minio has the old image"; return 0; }
  echo "STOP: parkio-minio does not have the old image"; return 1
}

# create_volume NAME: creates a volume that remembers when media-service was last started.
create_volume() {
  docker volume create --label media-started="$(docker inspect -f '{{.State.StartedAt}}' "$MEDIA")" "$1"
}

# media_has_not_run NAME: true while media-service is stopped and was not started since create_volume NAME.
media_has_not_run() {
  [ "$(docker inspect -f '{{.State.Running}} {{.State.StartedAt}}' "$MEDIA")" = \
    "false $(docker volume inspect -f '{{index .Labels "media-started"}}' "$1")" ] && return 0
  echo "STOP: $1 does not exist, or media-service has run since it was made"; return 1
}

# set_images SERVER MC: names both images in this env file and in those of the older checkouts on the host.
set_images() {
  local file
  for file in "$PARKIO_ENV_FILE" /opt/parkio.pre-*/docker/.env.azure-hosted-beta /opt/parkio-release/docker/.env.azure-hosted-beta; do
    [ -f "$file" ] || continue
    sed -i -e '/^MINIO_IMAGE=/d' -e '/^MINIO_MC_IMAGE=/d' -e '$a\' "$file" &&
      printf 'MINIO_IMAGE=%s\nMINIO_MC_IMAGE=%s\n' "$1" "$2" >> "$file" || { echo "STOP: $file"; return 1; }
    echo "$file: $(grep -c -E '^MINIO_(MC_)?IMAGE=' "$file") image lines"
  done
}

# start_minio: starts the server the env file names, waits until it is healthy, then runs minio-setup.
start_minio() {
  local code
  ./scripts/parkio-prod-compose.sh up -d --no-build minio-setup || { echo "STOP: the wrapper failed"; return 1; }
  code="$(docker wait parkio-minio-setup)"; echo "minio-setup exit code: $code"
  docker logs --tail 1 parkio-minio-setup
  docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' parkio-minio
  [ "$code" = 0 ]
}

# start_media: starts the media-service container that was stopped, and waits until it is healthy.
start_media() {
  docker start "$MEDIA"
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$MEDIA")" = healthy ] && { echo "media-service healthy"; return 0; }
    sleep 5
  done
  echo "STOP: media-service is not healthy"; return 1
}
echo "old: $OLD $OLD_MC"; echo "media-service: $MEDIA"; echo "network: $NETWORK"
```

The last three lines must show two old images, exactly one container id and one network. If the host's env file has no image lines, write the two September 2024 references of [minio-ghcr-amd64.md](minio-ghcr-amd64.md) into `$OLD_LINES` as `MINIO_IMAGE=…` and `MINIO_MC_IMAGE=…`, and run the block again.

```bash
docker pull "$NEW" && docker pull "$NEW_MC"                             # the wrapper never pulls
docker image inspect "$OLD" "$OLD_MC" >/dev/null && echo "old images present"
old_server_in_place
docker volume ls -q | grep "^$COPY"
docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint du "$NEW" -sh /data; df -h /
MINIO_IMAGE="$NEW" MINIO_MC_IMAGE="$NEW_MC" ./scripts/parkio-prod-compose.sh --dry-run up -d --no-build minio-setup
state; presigned
flock -n /var/lock/parkio-backup.lock ./scripts/run-production-backup.sh
```

Go on only if:
- the old images are present. **Do not prune images until the upgrade is accepted:** the old server can no longer be pulled from its publisher.
- `parkio-minio has the old image`. If not, `$OLD_LINES` is from an earlier upgrade: delete that file and run the block of 3a again.
- the `docker volume ls` line prints nothing. If it prints a name, that is left from an earlier attempt. With the old image in place and no return under way it is not needed: `docker volume rm "$COPY" "$COPY-verified"`.
- the disk has room for a second copy of the volume.
- the dry run ends without `ERROR` and names only `parkio-minio` and `parkio-minio-setup`.
- `state` prints the number of photos, without an error, and the presigned read is 200.
- the backup ends with `Backup completed successfully.` It protects against a lost disk. It is not the way back from this upgrade.

### 3b. Upgrade (interruption starts)

```bash
docker stop "$MEDIA"
BEFORE="$(state)"; echo "$BEFORE"
docker stop parkio-minio
docker volume inspect "$COPY" >/dev/null 2>&1 && echo "STOP: a copy exists already" ||
  { replace "$VOLUME" "$COPY" && create_volume "$COPY-verified"; }
```

It must print the number of photos, which you note, `copied, identical`, and the marker `parkio-minio-before-upgrade-verified`. If not, or if the session is lost before the marker exists, nothing has changed yet: run `docker start parkio-minio && start_media`, and stop here. The next block and return A refuse to run without the marker.

```bash
media_has_not_run "$COPY-verified" && set_images "$NEW" "$NEW_MC" && start_minio && same "$(state)" && presigned
```

If it prints `STOP: the wrapper failed`, run `old_server_in_place`. When the old image is still there, the new server never started, and this ends the interruption. Repair what the wrapper named before the next attempt:

```bash
old_server_in_place && set_images "$OLD" "$OLD_MC" && docker start parkio-minio && start_media
```

**Decide here.** Go on only if all of these hold. Otherwise use [return A](#return-a-media-service-has-not-run-since-the-upgrade), which is exact only until the next command.
- `minio-setup exit code: 0`, and its log line ends with `ready.`
- the running image is the new digest and `healthy`
- `SAME STATE`
- `presigned read: 200`

```bash
start_media
```

The interruption is over.

### 3c. Check and finish

1. In the app, open an existing spot photo. Upload a new photo and open it.
2. `docker logs --since 10m "$MEDIA" 2>&1 | grep -c -i 'access denied'` prints `0`.
3. `curl -s -o /dev/null -w '%{http_code}\n' https://media.parkio.dev/minio/health/live` prints `403`: the server is still closed to the outside.
4. Remove the copy the same day. It holds users' photos, and an erasure does not reach it: `docker volume rm "$COPY" "$COPY-verified"`.
5. Run the backup command of 3a again. It is the first backup with the new `mc`, and must end with `Backup completed successfully.`
6. `mv "$OLD_LINES" "$OLD_LINES.done"`, so that the next upgrade does not take these images for the old ones. A return after this step first needs `mv "$OLD_LINES.done" "$OLD_LINES"` and the block of 3a again.

Do 4 and 6 only when 1 and 2 are fine. If 1 or 2 fails, use [return B](#return-b-media-service-has-run-since-the-upgrade).

## 4. Going back

**Never start the September 2024 server on the upgraded volume.** If it happened, start the new one again: `set_images "$NEW" "$NEW_MC" && start_minio`.

| When | Way back | Data it needs |
|---|---|---|
| Before media-service runs again (3b) | Return A | the copy `parkio-minio-before-upgrade` and its marker |
| After media-service has run | Return B | the running new server |
| The application has to go back, MinIO is fine | The normal rollback. It keeps the new MinIO, because `set_images` also changed the env files of the older checkouts | none |

Prefer a fix forward with another build from `docker/minio` when the problem allows waiting for it.

**No other backup is a way back.** A nightly backup or a disk snapshot would bring back photos of accounts erased since, and production refuses it (#365, [disaster-recovery-runbook.md](disaster-recovery-runbook.md)). The copy of return A does not have that problem: only media-service writes or deletes photos, and it has not run since the copy was made. Once it has run, the copy is as unusable as a backup. Both returns need the block of 3a in the session.

### Return A: media-service has not run since the upgrade

```bash
media_has_not_run "$COPY-verified" && docker stop parkio-minio && replace "$COPY" "$VOLUME" &&
  set_images "$OLD" "$OLD_MC" && start_minio && same "$(state)"
```

After `copied, identical` and `SAME STATE`, run `start_media`, check the app as in 3c, and remove the copy: `docker volume rm "$COPY" "$COPY-verified"`. For a `STOP`, see [below](#when-a-return-stops-half-way).

### Return B: media-service has run since the upgrade

It copies the current photos over S3 to the old server on an empty volume. New photos are kept, and erased photos stay erased.

```bash
if docker volume inspect "$RETURN" >/dev/null 2>&1; then echo "STOP: $RETURN exists already"; else
  docker stop "$MEDIA"
  BEFORE="$(state)"; echo "$BEFORE"
  OWNER="$(docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint stat "$NEW" -c %u:%g /data)"
  docker volume create "$RETURN"
  docker run --rm --network none -v "$RETURN:/data:nocopy" --entrypoint chown "$NEW" "$OWNER" /data
  docker run -d --name "$RETURN" --network "$NETWORK" --user "$OWNER" -v "$RETURN:/data:nocopy" \
    --env-file <(credentials) "$OLD" server /data
  for _ in $(seq 1 30); do SERVER="$RETURN" in_store true 2>/dev/null && break; sleep 1; done
  in_store 'printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set return http://parkio-minio-return:9000 >/dev/null
    mc mb "return/$BUCKET"; mc anonymous set none "return/$BUCKET"
    mc mirror --overwrite "store/$BUCKET" "return/$BUCKET" >/dev/null'
  same "$(SERVER="$RETURN" state)" && create_volume "$RETURN-verified"
fi
```

After `SAME STATE` the return server has every photo, and the block creates the marker `parkio-minio-return-verified`. Note the line above `SAME STATE`. Without that result, or after a lost session, run `docker volume inspect "$RETURN-verified"`:
- **The marker does not exist:** the upgraded data is untouched. Run `docker rm -f "$RETURN"; docker volume rm "$RETURN"`, then the block again, or `start_media` to give up the return.
- **The marker exists:** `$RETURN` may be the only complete copy. Do not remove it. Go on with the next block, which can be repeated.

**The next block deletes the upgraded data.** It refuses to run without the marker.

```bash
media_has_not_run "$RETURN-verified" && docker stop parkio-minio "$RETURN" && replace "$RETURN" "$VOLUME" &&
  set_images "$OLD" "$OLD_MC" && start_minio && same "$(state)"
```

`minio-setup` creates media-service's account again, because the copy holds only the photos. After `SAME STATE`, run `start_media` and check the app as in 3c. Then remove what is left:

```bash
docker rm "$RETURN" && docker volume rm "$RETURN" "$RETURN-verified"
docker volume rm "$COPY" "$COPY-verified" 2>/dev/null || true
```

### When a return stops half way

This is for return A and for the second block of return B. Start nothing by hand, and do not remove `$COPY` (return A) or `$RETURN` (return B): it is complete, whatever happened to the volume.
- `STOP: not copied`: the volume may be incomplete. Repair the cause, usually disk space, and run the same block again.
- `STOP: the wrapper failed`: the volume is already right. Repair what the wrapper named, then run `start_minio && same "$(state)"`.
- `minio-setup` failed, or the state differs: leave media-service stopped and read `docker logs parkio-minio-setup`. The data to repeat the return from is still in `$COPY` or `$RETURN`.
- `STOP: … does not exist, or media-service has run since it was made`: this run of the block touched nothing. In return A, use return B. In return B, its first block did not finish, or the return was given up after it. If `state` prints the number of photos you noted, remove the return server and the marker (`docker rm -f "$RETURN"; docker volume rm "$RETURN" "$RETURN-verified"`) and begin with the first block.

**If the new server cannot read its own volume and media-service has run,** neither way works. Leave media-service stopped, delete nothing, and follow "Incident response while data recovery is BLOCKED" in [disaster-recovery-runbook.md](disaster-recovery-runbook.md).

The repository pins can stay on the new images after a return: the host's env file decides what runs there.

## Keeping it current

Nothing updates these images automatically. Once a month, or when the [fork](https://github.com/chainguard-forks/minio/tags) publishes a security fix: move the pins in `docker/minio/Dockerfile` (release time, commit, Go and Alpine digests, `mc` dependencies), and remove our `go get` line for the server once the fork has that version. Open a pull request so that the workflow builds, scans and drills it, then repeat steps 1 to 3. The drill always starts from the September 2024 data. After the first upgrade, also run it with `MINIO_OLD_IMAGE` and `MINIO_OLD_MC_IMAGE` set to the running images: step 5 of it may then fail, which means that the running server can read the newer data.
