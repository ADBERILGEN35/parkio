# Disk cleanup on the production host

For the alerts `HostDiskSpaceLow`, `HostDiskSpaceCritical`, `HostDiskWillFillSoon`, `HostInodesLow` and `HostInodesCritical`.
Nothing is built on this host: each release pulls eleven images (about 2 GB) and leaves those of the releases before it. They
are what usually fills the disk.

## Never, however full it is

- `docker image prune -a` and `docker system prune`. The first removes every image without a container: the release before,
  which is the way back, a release that was fetched a minute ago, and the storage client that the nightly backup starts.
  While one image of the production files is missing, the deployment wrapper starts nothing. The second also removes every
  stopped container.
- `docker volume prune`, `docker compose down -v`, or any other way to remove a volume (databases, photos, certificates).
- A restart of Docker. `live-restore` is off, so it stops every container.
- Environment files, SSH keys, official OSM and İZELMAN inputs, evidence of releases.

## What takes the room

```bash
sudo -i
```

```bash
df -h /; df -ih /          # bytes and inodes
docker system df
du -xh --max-depth=1 /var/lib/containerd /var/lib/docker /var/backups/parkio /opt /var/log | sort -h | tail -15
```

The images are in `/var/lib/containerd`, the volumes in `/var/lib/docker/volumes`.

## Make room, in this order

1. **Images of older releases.** This lists those that no container uses, oldest first, with the commit of the release:

   ```bash
   used="$(docker ps -aq | xargs docker inspect --format '{{.Image}}')"
   docker image ls -q --no-trunc | sort -u | grep -vxF "$used" | xargs docker image inspect --format \
     '{{.Created}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{join .RepoDigests " "}}' \
     | grep adberilgen35/parkio/ | grep -v parkio/minio- | sort
   ```

   Keep the two newest commits of the list: the release before the running one, and one that was perhaps just fetched. Remove
   the others one by one by their digest, never with `-f`: `docker image rm <repository>@sha256:<digest>`. Look first whether
   the registry still has the image: `docker manifest inspect <repository>@sha256:<digest>` (needs the registry sign-in).
   An unused image of a database is not on the list on purpose. The old one of parking's database is the only one that reads
   the [backups of its time](parking-database-upgrade-runbook.md#afterwards).
2. **Old copies of the checkout.** Each release makes one: `ls -d /opt/parkio.pre-*`. Keep the newest, remove the others by name.
3. **Build cache.** `docker builder prune -f`. There is none unless somebody built on the host.
4. **Backups.** The nightly run removes local copies older than 14 days, but only after a complete run with its upload. If they
   pile up, one of the two is broken: [backup-runbook.md](backup-runbook.md#failed-backups). Never remove a copy that has no
   `<stamp>.offsite-receipt.json` beside it: it may be the only one.
5. **Logs.** Compose limits each container to five files of 10 MB (`docker/docker-compose.yml`, `x-logging`), so a large file is
   outside Docker, usually in `/var/log`.
6. **Still too little:** enlarge the disk.

## The limit of the deploy script

`scripts/deploy-hosted-beta.sh`, for a host of your own, builds the images there and refuses to start below **12 GiB** of free
disk (`scripts/lib/disk-space.sh`). It never cleans up by itself.

| Variable | Meaning |
|----------|---------|
| `PARKIO_DEPLOY_MIN_FREE_GIB` | Minimum free GiB (default `12`) |
| `PARKIO_DEPLOY_MIN_FREE_BYTES` | Exact byte threshold (wins over GiB) |
| `PARKIO_DEPLOY_ALLOW_LOW_DISK=1` | Warn and continue despite low disk |
