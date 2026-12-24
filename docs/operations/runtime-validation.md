# Runtime validation workflow (CI)

`runtime-validation.yml` is the release-candidate runtime gate for P1.5
hardening. It exists because local WSL environments may not have reliable Docker
daemon access, while GitHub-hosted Linux runners provide Docker.

## How To Run

Run it manually from GitHub Actions:

1. Open **Actions**.
2. Select **Runtime validation**.
3. Choose **Run workflow**.

It also runs weekly and on pull requests that touch Dockerfiles, compose files,
application runtime YAML, or the workflow itself.

## What It Validates

- Backend build, unit tests and `integrationTest` are not repeated here: they run in
  `backend-ci.yml` (every PR) and `backend-integration.yml` (backend, build and
  Docker paths), which the CI gate reads for test evidence.
- The web's typecheck, lint, tests and production build are not repeated either:
  they run in `frontend-ci.yml`. The web image is built here from source.
- Hosted-beta compose render from `docker/.env.hosted-beta.example`.
- Full compose stack build and startup on `ubuntu-latest`.
- Required container healthchecks for apps, databases, Kafka, Redis, MinIO,
  ClamAV, Caddy, Prometheus, Grafana, Loki, Promtail, and Alertmanager.
- App readiness endpoints from inside each container.
- Gateway JWKS route.
- Unauthenticated protected gateway route returns `401`.
- Unauthenticated geocoding route returns `401`.
- Direct service access is rejected with `GATEWAY_AUTH_REQUIRED`.
- App container memory, CPU, and PID limits are applied.
- `analytics-service` restart recovery.
- Observability smoke endpoints:
  Prometheus, Grafana, Loki, Tempo, Alertmanager, Kafka exporter, and node exporter.

## Media Upload Storage Consistency Checklist

Use a Docker-enabled environment with media-service, PostgreSQL and MinIO running.
This checklist validates the upload compensation path added for storage/DB
consistency; it is not proven by static review alone.

1. Simulate a media metadata repository failure after `storage.store(...)`
   succeeds.
   - Expected: the request fails with the original application/storage-safe error.
   - Expected: the just-written MinIO object is removed.
   - Expected: `parkio.media.upload.orphan_cleanup_attempts` increments.
2. Simulate an outbox insert/append failure after `storage.store(...)` succeeds.
   - Expected: the request fails with the original outbox/DB error.
   - Expected: the just-written MinIO object is removed.
   - Expected: no `MediaUploaded` event is published for the failed upload.
3. Simulate a cleanup delete failure after the post-store DB/outbox failure.
   - Expected: the original upload failure still wins.
   - Expected: the warning log contains the generated `mediaId` and safe cleanup
     failure class only, not bucket, object key, owner id or filename.
   - Expected: `parkio.media.upload.orphan_cleanup_attempts` and
     `parkio.media.upload.orphan_cleanup_failures` both increment.
4. Simulate a transaction rollback or commit failure after the service method
   body completes.
   - Expected: the transaction synchronization deletes the stored object on
     non-committed completion.
5. Run a successful upload.
   - Expected: upload response and media metadata are unchanged.
   - Expected: MinIO object remains present and the cleanup counters do not
     increment.

## CI Environment

The workflow copies `docker/.env.hosted-beta.example` to
`docker/.env.runtime-validation` and patches in throwaway CI-only values:

- an ephemeral RSA key for auth-service JWT signing;
- a non-secret gateway internal secret;
- logging email provider;
- valid Kafka cluster id;
- non-secret MinIO/Grafana passwords;
- blank Slack webhook.

No real hosted-beta or production secrets are required or used.

## What It Intentionally Does Not Validate

- Real public DNS.
- Real ACME certificate issuance.
- Real Slack alert delivery.
- Real frontend hosting behind the Caddy SPA upstream.
- Destructive OOM tests.
- Public-production high availability.
- Manual browser flows against a deployed beta host.

The workflow validates runtime hardening on a CI Docker host. It does not by
itself prove production readiness.

## Failure Artifacts

On failure the workflow uploads:

- rendered compose config;
- `docker compose ps` output;
- healthcheck result tables;
- resource-limit inspection output;
- logs for every compose service.

The stack is always cleaned up with `docker compose down -v --remove-orphans`.
