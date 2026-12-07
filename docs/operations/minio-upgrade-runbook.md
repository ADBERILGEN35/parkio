# MinIO upgrade runbook: September 2024 to the Chainguard fork

**Status:** prepared, not published and not deployed. Compose digests change only in the release PR (owner decision O8).

## Why

- Upstream archived `minio/minio` and `minio/mc`. It publishes no community images or binaries any more, so the pinned September 2024 images get no fixes.
- The owner chose Chainguard's fork on 2026-12-07. It is AGPLv3, takes mostly security and dependency fixes, and reads the existing data in place. Chainguard promises best effort, not support.
- Parkio builds both images from source ([`docker/minio/Dockerfile`](../../docker/minio/Dockerfile)), pinned by commit: the fork's server unmodified, and upstream's last `mc` with newer dependencies.

Trivy 0.64.1, database of 2026-12-07, unique CRITICAL / HIGH:

| | September 2024 (Go binaries only) | New image (OS packages included) |
|---|---|---|
| server | 5 / 75 | 0 / 0 |
| `mc` | 2 / 51 | 0 / 0 |

## What the drill proves

[`scripts/ci/minio-upgrade-drill.sh`](../../scripts/ci/minio-upgrade-drill.sh) runs on synthetic data in the `MinIO upgrade drill` workflow, which also runs the media and object-lock integration tests against the new server.

- **Upgrade in place works.** Content, metadata, versions, delete markers, retention, policies, users and earlier presigned URLs are unchanged. An old `mc mirror` backup restores into the new server.
- **Going back on the same volume does not work.** The new server writes a newer object format. The September 2024 server starts and reports healthy, but answers 500 for new objects and cannot load bucket settings or users. Starting the new server again repairs that.
- **Rollback by S3 copy works**: see [Rollback](#rollback).

## 1. Publish the images (owner)

Needs a GHCR login with `write:packages`. Keep both packages private.

```bash
TAG=2026-12-07
for pair in server:minio mc:mc; do
  docker buildx build --platform linux/amd64 --provenance=false --sbom=false --push \
    --target "${pair%%:*}" -t "ghcr.io/adberilgen35/parkio/${pair##*:}:$TAG" docker/minio
  docker buildx imagetools inspect "ghcr.io/adberilgen35/parkio/${pair##*:}:$TAG" --format '{{.Manifest.Digest}}'
done
```

Then run the drill on what was pushed:

```bash
MINIO_NEW_IMAGE=ghcr.io/adberilgen35/parkio/minio@sha256:<server digest> \
MINIO_NEW_MC_IMAGE=ghcr.io/adberilgen35/parkio/mc@sha256:<mc digest> \
  bash scripts/ci/minio-upgrade-drill.sh
```

## 2. Release PR

Replace both digests everywhere except in the records and the drill:

```bash
OLD_SERVER=efba309ba4dc89e48f37304db52a0b854c0e701ba944ca02205c4e292c1a756c
OLD_MC=456b1e641897329fc9491f9bc8b31df351d728af9a328bf5653707af62d0d6bf
NEW_SERVER=<server digest, without sha256:>
NEW_MC=<mc digest, without sha256:>
git grep -lE "$OLD_SERVER|$OLD_MC" -- . ':!agent-tools' ':!docs/operations/minio-*.md' ':!scripts/ci/minio-upgrade-drill.sh' |
  xargs sed -i "s/$OLD_SERVER/$NEW_SERVER/g; s/$OLD_MC/$NEW_MC/g"
./scripts/ci/assert-minio-image-pins.sh
```

In the same PR:
- **Add `MINIO_IMAGE` and `MINIO_MC_IMAGE` with the new references to `docker/.env.invite-production.example`.** The rollback job renders its environment from this checkout but takes the compose files from the release it returns to. Without these lines, a later rollback of the application would start the September 2024 server on the upgraded volume.
- Add the new images to the table in [minio-ghcr-amd64.md](minio-ghcr-amd64.md), and correct the `RELEASE.2024-09-…` comments next to the changed pins.

On a host whose env file is kept by hand, add the same two lines there.

## 3. Upgrade the host

**Expected downtime:** photos and uploads are unavailable from the first command until the release is up: the time to copy the volume, read it once, and deploy. The server itself starts in about two seconds.

Before: the nightly backup is green, and the disk has room for a second copy of the volume. The infrastructure pins use `pull_policy: never`, so pull both images first.

```bash
NEW=ghcr.io/adberilgen35/parkio/minio@sha256:<server digest>
NEW_MC=ghcr.io/adberilgen35/parkio/mc@sha256:<mc digest>
VOLUME=parkio_minio-data
BUCKET=parkio-media
MEDIA="$(docker ps -q --filter label=com.docker.compose.project=parkio --filter label=com.docker.compose.service=media-service)"
docker pull "$NEW" && docker pull "$NEW_MC"
docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint du "$NEW" -sh /data
```

**Check the new server on a copy.** It has no network and uses throwaway credentials. The original volume stays untouched.

```bash
docker stop "$MEDIA" parkio-minio
docker volume create minio-upgrade-check
docker run --rm --network none -v "$VOLUME:/from:ro" -v minio-upgrade-check:/to --entrypoint cp "$NEW" -a /from/. /to/
docker run -d --name minio-upgrade-check --network none -v minio-upgrade-check:/data:nocopy \
  -e MINIO_ROOT_USER=check -e MINIO_ROOT_PASSWORD=check-password "$NEW" server /data
docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint sh "$NEW" -c "find /data/$BUCKET -name xl.meta | wc -l"
docker run --rm --network container:minio-upgrade-check -e BUCKET="$BUCKET" --entrypoint sh "$NEW_MC" -c '
  export MC_CONFIG_DIR=/tmp/.mc MC_HOST_check=http://check:check-password@127.0.0.1:9000
  mc ready check >/dev/null; mc ls -r "check/$BUCKET" | wc -l
  mc find "check/$BUCKET" | while read -r object; do mc cat "$object" >/dev/null || echo "UNREADABLE $object"; done; echo "read test finished"'
```

Go on only if the two counts match and the read test finishes without an `UNREADABLE` or error line. Whatever the result, remove the copy, because it holds users' photos:

```bash
docker rm -f minio-upgrade-check && docker volume rm minio-upgrade-check
```

- **Check failed:** `docker start parkio-minio "$MEDIA"`. Nothing has changed.
- **Check passed:** deploy the release as usual.

**After the deploy:**
1. `docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' parkio-minio` shows the new digest and `healthy`.
2. `docker logs parkio-minio-setup` ends with `ready.`
3. In the app, an existing spot photo opens, a new photo uploads and opens.
4. The next nightly backup is green (`minioOk=1`).

## Rollback

| When | What to do |
|---|---|
| The check on the copy failed | Start the old containers again. Nothing has changed |
| After the release, the application has to go back | Use the normal rollback. With the two env lines it keeps the new MinIO |
| After the release, MinIO itself is the problem | Fix forward with another build from `docker/minio`. If that is not possible, use the S3 copy below |

**Never start the September 2024 server on the upgraded volume.** If it happened, start the new one again.

**Do not restore a backup or a disk snapshot to undo the upgrade.** That would bring back photos of accounts erased since, and production refuses it (#365, [disaster-recovery-runbook.md](disaster-recovery-runbook.md)). If the new server could no longer read the volume at all, there would be no approved way to recover the photos today.

**S3 copy to the old server.** It copies the current state, so erased photos stay erased. The drill proves the copy on synthetic data; the commands below have been run only on a test volume. Set the variables from step 3 first.

```bash
OLD=ghcr.io/adberilgen35/parkio/minio@sha256:efba309ba4dc89e48f37304db52a0b854c0e701ba944ca02205c4e292c1a756c
NETWORK="$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' parkio-minio)"
OWNER="$(docker run --rm --network none -v "$VOLUME:/data:ro" --entrypoint stat "$NEW" -c %u:%g /data)"
credentials() { docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' parkio-minio | grep '^MINIO_ROOT_\(USER\|PASSWORD\)='; }
docker stop "$MEDIA"
docker volume create minio-rollback
docker run --rm --network none -v minio-rollback:/data:nocopy --entrypoint chown "$NEW" "$OWNER" /data
docker run -d --name minio-rollback --network "$NETWORK" --user "$OWNER" -v minio-rollback:/data:nocopy \
  --env-file <(credentials) "$OLD" server /data
docker run --rm --network "$NETWORK" --env-file <(credentials) -e BUCKET="$BUCKET" --entrypoint sh "$NEW_MC" -c '
  set -eu; export MC_CONFIG_DIR=/tmp/.mc
  for host in parkio-minio minio-rollback; do
    printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set "$host" "http://$host:9000" >/dev/null
  done
  mc mb "minio-rollback/$BUCKET"; mc anonymous set none "minio-rollback/$BUCKET"
  mc mirror --overwrite "parkio-minio/$BUCKET" "minio-rollback/$BUCKET" >/dev/null
  mc ls -r "parkio-minio/$BUCKET" | wc -l; mc ls -r "minio-rollback/$BUCKET" | wc -l'
```

If the two counts match, replace the volume's content. This deletes the upgraded data:

```bash
docker stop parkio-minio minio-rollback
docker run --rm --network none -v minio-rollback:/from:ro -v "$VOLUME:/to" --entrypoint sh "$NEW" -c \
  'find /to -mindepth 1 -delete && cp -a /from/. /to/'
```

Then deploy a release PR that puts the old digests back, env lines included. Once photos open again, remove the copy: `docker rm minio-rollback && docker volume rm minio-rollback`.

## Keeping it current

Nothing updates these images automatically. Once a month, or when the [fork](https://github.com/chainguard-forks/minio/tags) publishes a security fix: move the pins in `docker/minio/Dockerfile` (release time, commit, Go and Alpine digests, `mc` dependencies), open a PR so that the workflow builds, scans and drills it, then repeat steps 1 to 3.
