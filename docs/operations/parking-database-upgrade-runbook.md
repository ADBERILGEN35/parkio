# Parking database upgrade runbook: PostgreSQL 16.4 to 16.16, PostGIS 3.4 to 3.7

**Status (2026-12-24):** the pins of the repository name the new image. The production host runs the old one until the steps below are done there.

| | Old | New |
|---|---|---|
| `postgis/postgis` | `16-3.4` of 2024-10-14, `sha256:44126d872ac91993766c341e369c539e8196614321765d36a6f1bab0419a5fa5` | `16-3.7` of 2026-12-21, `sha256:7c8b8ae5…` |
| PostgreSQL, PostGIS | 16.4, 3.4.3 | 16.16, 3.7.0 |
| System | Debian 11 (out of support), glibc 2.31 | Debian 13, glibc 2.41 |
| Fixable HIGH / CRITICAL in the system packages (Trivy 0.64.1, 2026-12-23) | 89 / 4 | 0 / 0 |

`16-3.7` is the only PostGIS line that the maintainers of the image still rebuild. `16-3.6` stopped on 2026-10-26 with PostgreSQL 16.15 (100 / 4).

## What happens to the data

The new server reads the data directory in place. Three things have to be brought up to date, in every database of the server:

- **PostGIS.** Its functions belong to one version of its library, so the extension is updated.
- **Indexes.** The system library decides how text is sorted, and another version may sort differently. An index in the wrong order misses rows and lets duplicates in. Every index is rebuilt and the new version is recorded. This is a precaution: 84,612 Turkish and mixed strings sorted the same way in both images.
- **`postgis_tiger_geocoder`** (addresses of the United States). The old image installed it by itself, the new one no longer has it. Nothing uses it, so it is dropped. If something did depend on it, the upgrade would stop and go back.

[`scripts/parking-database-upgrade.sh`](../../scripts/parking-database-upgrade.sh) does all of it. The [`Parking database upgrade drill`](../../.github/workflows/parking-database-upgrade-drill.yml) runs the same file on synthetic data with production's definition of the container and the service's own migrations: upgrade, both ways back, a failure in every phase, and the limits named below.

## The interruption

`upgrade` stops parking-service. The map, car parks, parking sessions and sharing a spot do not work. Signing in, profiles, notifications and photos do. Events of other services wait in Kafka. Expect about 5 minutes, and announce 15. The drill with 534 MB of data needed 2 minutes for `upgrade` and 1 minute for `return`, both without the start of the real parking-service.

The script silences exactly the alerts that this causes, for 25 minutes: `ServiceDown` and `CoreServiceDown` of parking-service, `PostgresDown` of its database, `GatewayHigh5xxRate` and `Gateway5xxElevated`. If it takes longer, they come.

## Steps on the host

- Run `prepare` directly after the checkout that brings the new pin, before any other start from that tree. Until the new image is on the host, the wrapper refuses every start.
- Do not upgrade during an application rollout, or near the nightly backup (03:30 UTC; the script refuses from 02:50 to 04:30).
- Until `upgrade` is done, do not start `postgres-parking` in any other way, and start other services only by name and with `--no-deps`. A plain `up` would put the new image on data that are not up to date. If that happened, run `return`.
- Work as root in a session that survives a lost connection, for example in `tmux`:

```bash
cd /opt/parkio
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta DOCKER_CONFIG=/home/<account>/.docker  # the account that is signed in: ls /home/*/.docker/config.json
```

### 1. Prepare (no interruption)

```bash
./scripts/parking-database-upgrade.sh prepare
```

It pulls the image, checks the room on the disk, sends the start through the wrapper as a dry run (which may touch only this container), reads the data once as `upgrade` will, and takes a complete backup. The last line is `PREPARED`. It is valid for 12 hours.

### 2. Upgrade (about 5 minutes without parking)

```bash
./scripts/parking-database-upgrade.sh upgrade
```

1. It silences the alerts and stops parking-service.
2. It writes down what must not change: rows and a checksum of every table, sequences, the names of indexes, constraints, triggers and functions, and distances around three cities.
3. It stops the database, copies its volume and compares the copy byte by byte.
4. It starts the new image and brings every database up to date.
5. It compares the data with step 2.
6. It starts parking-service and waits until it is healthy. The last line is `UPGRADED`.

If anything fails before step 6, it puts the copy back under the old image, starts parking-service and ends with `BACK ON THE OLD IMAGE`.

If the script ends during step 6, because the session was lost or parking-service was not healthy within 5 minutes, the data are upgraded all the same. Read the log of parking-service and repeat `check`: once it prints `CHECKED`, go on with `finish`. If parking-service does not become healthy, run `return`.

Meanwhile the log of the database has warnings that are expected: `collation version mismatch` until a database is up to date, and `attribute versions of relation "validatetopology_returntype" are non-monotonic` from the update of `postgis_topology`, an extension that Parkio does not use.

### 3. Check, and look at the app

```bash
./scripts/parking-database-upgrade.sh check
```

It only reads: versions, whether anything is left to update, and every B-tree index against its table. The last line is `CHECKED`. Then open the map near a city, search for a car park, and start and end a parking session with a test account.

### 4. Finish, within an hour

```bash
./scripts/parking-database-upgrade.sh finish
```

It removes the copy, because deleting an account does not reach the data in it, and takes a backup from the new server. The last line is `FINISHED`. Keep the old image on the host afterwards too: `return` and the backups of before the upgrade need it.

Do not leave it for later in the day. The new image and the copy take about 2.8 GiB, and the alert `HostDiskWillFillSoon` takes such a step for a trend: with less than about 19 GiB free it goes to Slack two to five hours after the upgrade.

## Going back

```bash
./scripts/parking-database-upgrade.sh return
```

| Where the upgrade stands | What `return` does | Result |
|---|---|---|
| parking-service has not run since the copy was made | puts the copy back under the old image | exactly the data of before |
| parking-service has run with the new image, also after `finish` | stops it again for a few minutes, moves the present data into an old server on an empty volume and compares them | the present data, nothing is lost |
| the old image is in place | starts what is stopped and removes what is left over | nothing changed |

- **If it stops half way,** do not start parking-service: the volume of the database may be incomplete. Repair the cause that it prints and run `return` again. It goes on from the complete copy, even if something was started in between.
- **Never remove the volumes `…-before-upgrade` and `…-return` by hand.** One of them may hold the only complete data. `finish` and `return` remove them when nothing needs them any more.
- **After `return`** the tree still names the new image. Until a pull request puts the old digest back, start this container only with the file that the script leaves behind: `./scripts/parkio-prod-compose.sh -f /root/parking-database-upgrade/image.yml up -d --no-deps postgres-parking`.
- **Never start the old image on upgraded data.** It reports ready, but PostGIS functions that its library does not know fail. If it happened, start the new image again: nothing is damaged.
- **No backup and no disk snapshot is a way back.** It would bring back the data of accounts that were deleted since (#365).

## Afterwards

- **A dump restores only on the image it comes from.** Dumps of before the upgrade create `postgis_tiger_geocoder` and need the old image, by the digest in the table above: the next change of the pin removes it from the other files. Dumps of after the upgrade need the new one. For a [restore drill](restore-drill-01-isolated-database.md) choose the image by the date of the stamp.
- **A release that goes back takes only application images back.** Never start `postgres-parking` from a tree that is older than this change.
- The next rebuild of the same line (PostGIS 3.7.x) changes the pin in the same way: the new digest in `image:`, the one it leaves in `# previous:`. The script and the drill read both from there.
