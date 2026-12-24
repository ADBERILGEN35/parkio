# Infrastructure images

Production uses fourteen images that Parkio does not build for its own services: the proxy, the databases, the broker, the cache, the object storage, the virus scanner and the monitoring. They are pinned by digest in `docker/docker-compose.infra-release-pins.yml`. A new pin takes effect when the container is made again on the host, not before. Dependabot does not raise the pins (decision O8 in the [update strategy](../security/DEPENDENCY-UPDATE-AND-VULNERABILITY-STRATEGY.md)), so a person updates each one in a pull request of its own, the proxy first.

## The weekly report

The job `Infrastructure images (age, findings with a fix)` belongs to the workflow [`Dependency vulnerability report`](../../.github/workflows/dependency-vulnerability-report.yml). The dispatcher on `master` starts it every Monday at 07:29 UTC on `api`. It can be started by hand on any branch, also on one that changes a pin.

It renders production's Compose model, scans every image in it that we do not build for a service or the web app, and writes one table to the summary of the run: when the image was built, its age, its operating system, and the HIGH and CRITICAL findings that a newer package fixes. The scans are in the artifact `infrastructure-image-report` for 90 days.

Two things it cannot see:

- **What the host runs.** It reads the pins on its branch, so it is green for the proxy as soon as the new pin is merged, whether or not the container was made again. On the host, `docker inspect --format '{{.Config.Image}}' parkio-caddy` shows the image that a container was made from.
- **Some of the programs themselves.** Of PostgreSQL, Redis, Kafka, ClamAV, MinIO, Prometheus and Grafana the scanner judges only the packages around the program. The scan of PostgreSQL 16.4, for example, does not name CVE-2025-1094, which 16.7 fixed. A row with 0 does not say that the program is current: read its release notes.

| Result | Meaning | What to do |
| --- | --- | --- |
| Red, `The proxy needs an update` | The newest `caddy:2` closes a HIGH or CRITICAL finding that the pinned proxy still has | Upgrade the proxy, `docs/operations/edge-proxy-upgrade.md` |
| Red, `Infrastructure images` | The message says which: an image could not be read (its row says `not read`, the others are complete), an image has no digest, or the internet reaches a second service | Run it again first. An image that is gone needs a new pin |
| Warning, `Old infrastructure images` | An image is older than a year, or its operating system is out of support | Plan an update |

Nothing else makes it red. A finding names a library in the image, not a way to attack Parkio: only the proxy can be reached from the internet, and a finding that its newest version has too cannot be closed by an update. A pull request gets the same table, and for the proxy a warning in place of the error.

## Updating an image

1. Read the release notes of every version in between, and take a version that has been out for at least a week.
2. Take the digest of the multi-platform index: `docker buildx imagetools inspect <image>:<tag> --format '{{.Manifest.Digest}}'`.
3. Change the pin, and put the digest that it replaces into a `# previous:` line above it. `scripts/slack_biz/deploy/civo/validate-compose-integration.sh` accepts no other change of a pin. Change the default in `docker/docker-compose.yml` and in `docker/.env.example` too.
4. The report counts five programs as judged by the scanner: `JUDGED` in `scripts/ci/infra_image_report.py`. When one of them gets a new image, see that the scanner still finds the program with its version in it: `trivy image --format cyclonedx <image>`. If not, take it off that list.
5. Three images need more than a new container and have a page of their own in this folder: the proxy (`edge-proxy-upgrade.md`), [MinIO](minio-upgrade-runbook.md) and parking's database (`parking-database-upgrade-runbook.md`).

### On the host

Pull the image directly after the checkout that brings the new pin, before any other start from that tree: the wrapper never pulls, and it refuses to start anything while a pinned image is missing. Then replace only this container. For the virus scanner:

```bash
cd /opt/parkio
export PARKIO_ENV_FILE=docker/.env.azure-hosted-beta DOCKER_CONFIG=/home/<account>/.docker  # the account that is signed in: ls /home/*/.docker/config.json
NEW="$(./scripts/parkio-prod-compose.sh config --images | grep '^clamav/clamav@')"
docker pull "$NEW"
docker exec parkio-alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 silence add --author=operator --duration=30m \
  --comment="planned work on the virus scanner" 'alertname=~"ClamAVDown|MediaScanFailing"'
./scripts/parkio-prod-compose.sh --dry-run up -d --no-build --no-deps clamav
./scripts/parkio-prod-compose.sh up -d --no-build --no-deps --wait --wait-timeout 600 clamav
docker exec parkio-clamav clamd --version
```

The dry run may name only `parkio-clamav`. Until the new container is healthy, uploads are refused with 503; nothing else waits for it. The silence covers the slowest start: it may take ten minutes, and `MediaScanFailing` looks back over fifteen. Then upload one photo in the app. The signatures stay in the volume.

To go back, set the silence again, start the container with the digest of the `# previous:` line, and put that digest back into the pin with a pull request:

```bash
printf 'services:\n  clamav:\n    image: %s\n' '<previous digest>' > /root/parkio-clamav-back.yml
./scripts/parkio-prod-compose.sh -f /root/parkio-clamav-back.yml up -d --no-build --no-deps --wait --wait-timeout 600 clamav
```

## What to update next

Read on 24 December 2026. The internet reaches none of these, and nothing of this list is done yet. The findings are those of the weekly report, critical / high with a fix, in the pinned image and in the proposed one.

| Image | Pinned | Take | Findings | Reason, and what to watch |
| --- | --- | --- | --- | --- |
| Kafka | 7.7.1 | 7.7.13 | 5 / 220, then 0 / 73 | The same Kafka 3.7: one restart of the only broker. Community support of 7.7 ended on 26 July 2026, so 7.9.11 (Kafka 3.9, until 19 February 2027) comes after it. There, raise the metadata version last: that step cannot be undone. |
| PostgreSQL, nine databases | 16.15 | 16.16 | 1 / 73, then 1 / 32 | Security release of 12 November 2026. The same data format: one restart of each database. |
| Prometheus | 2.54.1 | 2.55.1, then 3.13.7 | 4 / 62, then 0 / 6 | No 2.x line gets fixes any more; 3.13 gets them until 31 July 2027. 2.55 is the only 2.x that can read what 3.x has written, so without it there is no way back. Production's flags and rule files load in both. In 3.x a range leaves out the sample on its left edge: `PrometheusNotificationsFailing` fires one evaluation later, and two rule tests need new numbers (`alert-delivery.test.yml`, `gamification-rejection-penalty.test.yml`). |
| Alertmanager | 0.27.0 | 0.35.1 | 2 / 58, then 0 / 7 | From February 2024. Silences and sent notifications stay in the volume. The message templates pass their test with it. |
| blackbox-exporter | 0.25.0 | 0.30.0 | 3 / 57, then 0 / 6 | One restart |
| node-exporter | 1.8.2 | 1.13.1 | 1 / 55, then 0 / 6 | One restart |
| kafka-exporter | 1.8.0 | 1.12.0 | 1 / 55, then 0 / 7 | One restart |
| Redis | 7.4.11 | nothing yet | 0 / 8, then 0 / 13 | 7.4.12 fixes only the cluster mode, which Parkio does not use. Take the next build. |
| Grafana | 11.2.0 | a current version, before anyone starts it | 7 / 88 | Off in production since 22 December 2026 |

Prometheus, Alertmanager and the exporters wait for the owner: a restart can repeat messages in Slack.
