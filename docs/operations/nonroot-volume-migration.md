# Non-root volume migration (CL-F29.3, owner decision B8)

The root-start services keep starting as root because their data volumes are owned by root or by
an image user (`container-hardening-inventory.md`, exception 3). To run such a service with a fixed
non-root `user:`, its volumes must first be owned by that uid:gid.

`scripts/nonroot-volume-migration.sh` prepares that change. It ran on the production
host on 2026-10-14: all twelve volumes are migrated and the non-root overlay is live. Running it on
another host needs its own authorization, a maintenance window and a backup.

## What it does

```
scripts/nonroot-volume-migration.sh plan    --project P [--service S]...
scripts/nonroot-volume-migration.sh apply   --project P --service S... --confirm-project P --evidence-dir D
scripts/nonroot-volume-migration.sh restore --project P --service S... --confirm-project P --evidence-dir D
```

- **plan** is read-only. It prints one line per volume: target, readiness, `absent_bringup`, owner
  histogram and `COMPLIANT`, `NEEDS_CHOWN` or `ABSENT`.
- **init-absent** prepares an **empty** fresh volume for map rows marked `absent_bringup=init-chown`
  (MinIO today). It creates the labelled volume when missing, writes the same manifest as apply, and
  chowns the empty tree to the target owner. It refuses rows marked `self-init` (Postgres, Redis)
  and non-empty volumes (use apply on a stopped service instead). DR/fresh-host only; live migration
  still uses stop → apply → overlay → up.
- **apply** works through every selected volume in two passes.
  - The first pass checks them all, so a refusal never leaves a service half migrated.
  - The second pass then, for each volume:
    - writes `<volume>.before.manifest` (uid, gid, mode and path of every entry), checks that it
      lists every path in the volume, and writes its `.sha256`;
    - runs `chown -R -h` to the target owner;
    - verifies that every path now has the target owner.
- **restore** reads that manifest after checking its checksum.
  - Paths the manifest lists get their recorded owner and mode back. Modes come second, because
    `chown` clears set-id bits.
  - Paths created since apply get the volume root's recorded owner.
  - Paths deleted since apply are skipped and counted.
  - It then verifies the result and reports `missing=` and `new=`.

**Volumes** are found by their Compose labels (`com.docker.compose.project`, `.volume`), never by
name.

**Helper container.** Every step runs in a throwaway busybox container, pinned by digest, with no
network, a read-only root and `cap_drop ALL`. It adds back only:
- `DAC_READ_SEARCH`, to read every directory;
- for apply: `CHOWN`, and `FOWNER`, because `chown` clears the set-id bits of an entry root does not
  own, which is a mode change;
- for restore: `CHOWN`, `FOWNER`, and `FSETID`, because without it `chmod` drops the set-gid bit of an
  entry whose group is not root's.

**apply and restore refuse:**
- a missing or different `--confirm-project`;
- a volume that a running container mounts;
- a map row marked `blocked`;
- a path containing a newline, because the manifest is line based.

apply also refuses an evidence directory that already holds a manifest for the volume. A second
apply would otherwise record the migrated owners as the originals.

Exit codes: 0 done, 1 verification failed, 2 usage, 3 refused, 4 a helper step failed.
- The line for exit 4 names the step.
- If apply fails before the manifest's `.sha256` is written (steps `manifest` and `count`), nothing
  was changed, but the incomplete manifest stays. Apply again with a new `--evidence-dir`; the same
  directory is refused.
- After a failed `chown` the manifest is already written, so restore can roll back.
- If restore fails at step `restore` after a transient error, run it again; it reapplies the whole
  manifest. If the helper reports a malformed manifest or no line for `/v`, the manifest and its
  `.sha256` were changed after apply. Nothing was changed, and a rerun fails the same way: restore
  needs the manifest apply wrote.

The manifests list every path in the volume, for example MinIO object keys, so store them as
restricted evidence.

**Limitation: extended attributes.** The manifest records owners and modes, not extended
attributes. `chown` removes a file capability (`security.capability`), and restore does not bring
it back. None of the data volumes in the map holds executables with file capabilities. Check a
volume with `getcap -r` before migrating it if that could change.

## Production wrapper gate (R-05 / #414)

`scripts/parkio-prod-compose.sh` sources `scripts/lib/prod-nonroot-volume-gate.sh` whenever the
Civo non-root overlay is on the file list. Before `up` / `create` / `run` (and when the Compose
subcommand cannot be identified — fail closed), every overlay volume service must plan as
`COMPLIANT` or `ABSENT`.

- `ABSENT` is allowed through the gate **only** when the map row has `absent_bringup=self-init`
  (Postgres, Redis). Rows with `absent_bringup=init-chown` (MinIO) refuse `ABSENT`; run
  `init-absent` first on a fresh project, then mutating `up`/`create`/`run`.
- `NEEDS_CHOWN` and any other non-ok status still refuse the mutation. Owner break-glass remains
  `PARKIO_SKIP_NONROOT_VOLUME_GATE=I_ACCEPT_UNMIGRATED_VOLUMES`.
- Plan stderr is written to a private `mktemp` file (not a fixed world-readable `/tmp` path).
- Unknown long Compose globals that take a value (for example `--parallel N`) are skipped as
  flag+value so the real subcommand is still found; unidentified subcommands run the gate.

## Targets (`scripts/lib/nonroot-volume-map.tsv`)

| Service | Volumes | Target | Readiness | Compose change once migrated |
|---|---|---|---|---|
| redis | redis-data | 999:1000 (`redis` in redis:7-alpine) | ready | run `redis-server` as `user: "999:1000"`; drop `cap_add: [DAC_OVERRIDE]` |
| minio | minio-data | 10001:10001 (no user in the image) | ready | `user: "10001:10001"`; no capabilities |
| caddy | caddy-data, caddy-config | 10001:10001 (no user in the image) | ready | `user: "10001:10001"` and **keep** `cap_add: [NET_BIND_SERVICE]` (below) |
| postgres-* except parking | postgres-*-data | 70:70 (`postgres` in postgres:16-alpine) | ready | `user: "70:70"`; drop CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID |
| postgres-parking | postgres-parking-data | 999:999 (`postgres` in postgis/postgis:16-3.7) | ready | as above, with 999:999 |
| clamav | clamav-data | 100:101 | blocked | its init needs root and a writable root filesystem (B8 exception) |
| promtail | promtail-positions | 10001:10001 | blocked | reads the Docker socket as root; see `docs/architecture/docker-socket-proxy-design.md` |

**Services with no volume to migrate.** minio-setup (mc keeps its config in `/tmp/.mc`) and
blackbox-exporter need only the `user:` change. web needs an unprivileged nginx image o
configuration, which is outside this tool.

**PostgreSQL volumes are normally compliant already.** The root-start entrypoint chowns `PGDATA`
to `postgres` before it drops privileges, so plan reports `COMPLIANT` for volumes it created.

**Caddy keeps `NET_BIND_SERVICE` for its exec, not for its bind.**
- `/usr/bin/caddy` of 2.8.4 carries the file capability `cap_net_bind_service=ep`. When that capability is
  missing from the bounding set, the kernel refuses to exec the binary ("operation not permitted").
  2.11.9 has it as `=p` and starts without any capability, but `cap_add` stays as long as 2.8.4 is the way
  back ([edge-proxy-upgrade.md](edge-proxy-upgrade.md)).
- The bind itself needs no capability: Docker sets `net.ipv4.ip_unprivileged_port_start=0` in every
  container network namespace (Docker 29.8.1 here).

## Civo Option C overlay

The reviewed Compose change for Civo production is `docker/docker-compose.civo-nonroot.yml`.
`scripts/parkio-prod-compose.sh` appends it after the Civo Alertmanager overlay when the
invocation uses the hosted-beta production file list. invite-production and hosted-beta
deploy/rollback (canonical list only) do **not** use this overlay, so fresh root-owned volumes
there keep working.

**Volume readiness gate (N-05 / Y-06 #440).** For mutating commands (`up`, `create`, `run`) that
carry this overlay, the wrapper runs a read-only `nonroot-volume-migration.sh plan` for every
overlay service that has a `ready` volume row (ten Postgres volumes, redis, minio). Every line must
be `status=COMPLIANT`, or `status=ABSENT` with `absent_bringup=self-init`, or the wrapper exits
nonzero **before** any Compose mutation. Non-mutating commands (`ps`, `logs`, …) skip the gate.
Caller-supplied file lists that omit `docker-compose.azure-hosted-beta.yml` never append the overlay
and never run the gate.

**Fresh-host drill (Y-06).** `scripts/fresh-host-nonroot-drill.sh` brings up each overlay service on
a disposable project with this overlay and records plan/bringup/owner/health per service. CI runs it
via `.github/workflows/fresh-host-nonroot-drill.yml`.

Break-glass (default off, wrong values refused):
`PARKIO_SKIP_NONROOT_VOLUME_GATE=I_ACCEPT_UNMIGRATED_VOLUMES`. Documented only for an
owner-authorized exception; it does not migrate volumes.

Regression: `scripts/test-prod-nonroot-readiness.sh` (stub docker + stub plan; real wrapper).

**Live activation ordering.** The overlay file may exist on `api` before the window. Do not
check out a release tip that includes the wrapper wiring onto the live host until redis-data
and minio-data are migrated: stop redis and minio → `apply` both under the pre-overlay
(root-start) model → activate the overlay / `U18-REL` once → `up` redis, then minio. Never leave
redis or minio under `user:` non-root while their volume entries are still 0:0. The N-05 gate
enforces that ordering for mutating wrapper commands once the overlay is on the file list.

## Procedure (when a migration is authorized)

1. `plan` for the service, and keep the output.
2. Take a backup as the backup runbooks describe.
3. In the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host), so that step 6 is not
   refused: stop the service and everything that mounts its volumes (`scripts/parkio-prod-compose.sh stop <service>`). Do
   not start it again until step 6. The running-container check cannot see a start that happens
   during apply.
4. `apply` with `--confirm-project` and a new `--evidence-dir`, then keep the directory with the
   change record.
5. Deploy the reviewed Compose change: for Civo, activate `docker-compose.civo-nonroot.yml`
   (wrapper wiring / `U18-REL`) only after redis and minio applies when both volumes are in
   scope; otherwise `user:` and the capabilities from the table above.
6. Start the service and check readiness and one write.

**Rollback.**
1. Stop the service.
2. Run `restore` from the same evidence directory.
3. Deploy the previous Compose file (for Civo: the recorded pre-overlay release tip).
4. Start the service.

restore gives files created while the service ran non-root to the volume root's original owner,
so the root-start service can use them again.

## Validation

`scripts/test-nonroot-volume-migration.sh` runs against disposable volumes labelled with a random
project. It covers:
- plan output;
- every refusal;
- a refusal on a service's second volume, which leaves the first untouched;
- apply on two volumes, including a symlink to a path on the helper's read-only root;
- the manifest checksum;
- restore of mixed owners, a set-uid bit, and set-gid bits on entries whose group is not root's;
- a helper step that fails, which must exit 4 and name the step;
- restore after files were added and deleted;
- a second restore;
- a restore that cannot match, which must report it.

Local evidence is in `agent-tools/parkio-u18-nonroot-tooling/` (not committed).
- **Test suite:** 24/24.
- **Mutants:** 13 of 14 were killed. The survivor removes `-h`, which is equivalent: `chown -R`
  already defaults to `-P` in busybox and coreutils. A variant that traverses symlinks (`-R -L`) is
  killed.
- **Real images**, on disposable volumes created the way the root-start services create them:
  - redis: fails to start as non-root before apply ("Permission denied" on its AOF) and runs afte
    it with no capabilities.
  - MinIO: fails before apply ("file access denied") and serves the old object and a new one afte
    it. restore then gives the two new files to root.
  - caddy: logs "permission denied" on `/data/caddy/instance.uuid` before apply and serves without
    errors after it.
  - postgres:16-alpine: already compliant, and runs as 70:70 with no capabilities.
  - Every restore verified.
