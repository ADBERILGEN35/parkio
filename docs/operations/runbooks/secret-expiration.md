# Secret expiration

| Field | Detail |
|-------|--------|
| Severity | SEV-1 |
| Owner | Platform |
| Alert | None: found on a dashboard, in the logs or by a report |

## Symptom

401 across services

## Impact

Total API failure

## Immediate safety action

Find the secret in the table under "Containment" and follow its row. A new value for a password or a shared secret:
`openssl rand -hex 24`.

## Diagnostics

- Grafana, if it runs ([first steps](../alert-response-runbook.md#first-steps-any-alert)): parkio-operational-readiness, parkio-api-health
- Prometheus: http://localhost:9090 (SSH tunnel)
- Logs: `docker logs parkio-<service>-1 --since 1h` (Loki is off in production)
- Containers: `docker ps -a --filter name=parkio`

## Containment

"Recreate" means this command; a restart keeps the old environment. It is refused without a sign-in to the registry, so first go
through [Commands on the production host](../../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host), with its
rehearsal:

```bash
scripts/parkio-prod-compose.sh up -d --no-build --no-deps --force-recreate <services>
```

| Secret in `docker/.env.azure-hosted-beta` | How it is changed |
|---|---|
| Database password: `POSTGRES_AUTH_PASSWORD`, `POSTGRES_GATEWAY_PASSWORD`, `POSTGRES_USER_PASSWORD`, `POSTGRES_PARKING_PASSWORD`, `POSTGRES_MEDIA_PASSWORD`, `POSTGRES_GAMIFICATION_PASSWORD`, `POSTGRES_NOTIFICATION_PASSWORD`, `POSTGRES_MODERATION_PASSWORD`, `POSTGRES_ANALYTICS_PASSWORD`, `POSTGRES_AIVALIDATION_PASSWORD` | [Also in the database](#database-password). The variable alone leaves the database as it is, and the recreated service can no longer sign in |
| `REDIS_PASSWORD` | Env file, then recreate `redis gateway-service auth-service parking-service` in one command |
| `MINIO_MEDIA_PASSWORD` | [media-storage-account.md](../media-storage-account.md#rotating-the-password) |
| `MINIO_ROOT_PASSWORD` | Env file, then recreate `minio`. Photos do not load until it is up again |
| `PARKIO_JWT_PRIVATE_KEY_PEM`, `PARKIO_GATEWAY_INTERNAL_SECRET` | [Secret and key rotation](../../../docker/README.md#secret--key-rotation-zero-downtime): old and new overlap. After a leak leave the overlap out: set only the new value and recreate in one command auth-service and gateway-service (key) or all ten services (gateway secret) |
| `PARKIO_LOGIN_THROTTLE_HMAC_KEY` | [login-throttling.md](../../architecture/login-throttling.md#throttling-policy-v2) |
| Key of a provider: `PARKIO_RESEND_API_KEY` (auth-service), `PARKIO_WAITLIST_RESEND_API_KEY` (gateway-service), `PARKIO_EXPO_ACCESS_TOKEN` (notification-service), `PARKIO_AI_VISION_CLAUDE_API_KEY` or `PARKIO_AI_VISION_GEMINI_API_KEY` (ai-validation-service) | A new key at the provider, env file, recreate the service, then revoke the old key at the provider |
| `PARKIO_WAITLIST_HASH_SECRET`, `PARKIO_WAITLIST_HASH_TOKEN_SECRET` | "Waitlist HMAC rotation" in [HOSTED-BETA-RUNBOOK.md](../../../HOSTED-BETA-RUNBOOK.md#waitlist-and-databases): old and new overlap, or people on the list are no longer found and their links stop working. Then recreate `gateway-service` |
| `PARKIO_REGISTRATION_INVITE_OPERATOR_TOKEN`, `PARKIO_ADMIN_BOOTSTRAP_TOKEN` (empty while it is not needed) | Env file, then recreate `auth-service` |
| Where alerts go: `PARKIO_ALERT_SLACK_WEBHOOK_URL`, `PARKIO_ALERT_WEBHOOK_URL`, `PARKIO_ALERT_WEBHOOK_SECRET`, `PARKIO_ALERT_HEARTBEAT_URL`, `PARKIO_ALERT_HEARTBEAT_SECRET` | A new address at the provider, env file, recreate `alertmanager`, then revoke the old address |
| `BACKUP_ENCRYPT_PASSPHRASE` | **Keep the old value for 42 days in the secrets store, beside the new one:** every backup made with it opens only with it, and the last copy in the bucket lives that long (35 days, and 7 as a deleted object). Then env file, and one backup with the new value: `flock -n /var/lock/parkio-backup.lock /opt/parkio/scripts/run-production-backup.sh`. No container reads it |
| `GRAFANA_ADMIN_PASSWORD` | Nothing to do: Grafana is off in production |

Not in that file: the [address for the waiting-list notices](../waitlist-slack-notifications.md#secret-ownership-and-rotation)
and the [registry sign-in](../registry-pull-recovery.md#creating-or-rotating-it).

### Database password

`POSTGRES_<NAME>_PASSWORD` counts only while a volume is still empty. For auth (the others are `parkio-postgres-<name>` and
`<name>-service`, with `ai-validation` for `AIVALIDATION`):

1. Put the new value into the env file.
2. Rehearse, as above: `scripts/parkio-prod-compose.sh --dry-run up -d --no-build --no-deps auth-service && echo "rehearsal passed"`.
   Does it not print `rehearsal passed`, stop here: after step 3 only step 4 brings auth-service back to its database.
3. Set the same value in the database:

   ```bash
   docker exec -it parkio-postgres-auth sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
   ```

   Type `\password`, then the value twice, then `\q`.

4. Recreate `auth-service` at once: open connections go on, but each new one needs the new password.

## Rollback

See ../rollback-runbook.md and ../kill-switch-catalogue.md.

## Recovery verification

- /actuator/health/readiness green for affected services
- Error rate normalized 15m
- From outside: `PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta ./scripts/smoke-hosted-beta.sh --no-account` in `/opt/parkio`, then sign in once in the app

## Escalation

SEV-1: incident commander within 15m per ../incident-management.md

## Data reconciliation

Document any backlog replay (outbox, Kafka DLT) per ../dlq-redrive-runbook.md.

## Follow-up

Post-incident review if SEV-2+.