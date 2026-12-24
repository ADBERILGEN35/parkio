# Support

Support is best-effort and focused on making the project understandable,
reproducible, and safe to evaluate.

## Status

Parkio runs at <https://app.parkio.dev>, on one machine, with registration closed.

| Track | Status |
|-------|--------|
| Local development | Supported through repository docs and issues |
| Production at `app.parkio.dev` | Run by the maintainer; [what ran since when](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md) |
| An installation of your own | Runbooks and preflight scripts, no promise |
| Broad public open source | Pending final license selection |

## Documentation

| Topic | Location |
|-------|----------|
| Repository overview | [README](README.md) |
| Documentation index | [docs/README.md](https://github.com/ADBERILGEN35/parkio/blob/api/docs/README.md) |
| Architecture | [docs/architecture/README.md](https://github.com/ADBERILGEN35/parkio/blob/api/docs/architecture/README.md) |
| Docker / local stack | [`docker/README.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docker/README.md) |
| Production and incidents | [`docs/operations/README.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/README.md) |
| Installation of your own | [`docs/beta/deploy-runbook.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docs/beta/deploy-runbook.md), [checklist](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/vps-hosted-beta-checklist.md) |
| Backup & restore | [`docs/operations/backup-runbook.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/backup-runbook.md) |
| Disaster recovery | [`docs/operations/disaster-recovery-runbook.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/disaster-recovery-runbook.md) |
| Phone app | [`frontend/apps/mobile-v2/README.md`](https://github.com/ADBERILGEN35/parkio/blob/api/frontend/apps/mobile-v2/README.md), [release build](https://github.com/ADBERILGEN35/parkio/blob/api/frontend/apps/mobile-v2/NATIVE-BUILD.md) |
| Releases | [`docs/releases/README.md`](https://github.com/ADBERILGEN35/parkio/blob/api/docs/releases/README.md) |

## Getting Help

| Need | Where to go |
|------|-------------|
| Bug report | Use the GitHub bug report template |
| Documentation problem | Use the documentation issue template |
| Scoped product proposal | Use the feature request template |
| Security vulnerability | Follow [SECURITY.md](SECURITY.md), not public issues |
| Operation | Start with [docs/operations/README.md](https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/README.md) |
| Leaving the waiting list, or deleting data | The contact on <https://parkio.dev/privacy/> |

Good support requests include the command run, expected result, actual result,
environment, logs with secrets redacted, and the relevant commit or branch.

## Troubleshooting

| Symptom | First check |
|---------|-------------|
| Services fail to start | JWT key and gateway secret set? (`PARKIO_JWT_PRIVATE_KEY_PEM`, `PARKIO_GATEWAY_INTERNAL_SECRET`) |
| 401 after login | CORS origins match SPA URL? Refresh cookie domain/path correct? |
| Media 403 in browser | `PARKIO_MEDIA_STORAGE_PUBLIC_ENDPOINT` matches public media domain |
| Upload stuck on SCANNING | ClamAV healthy? `PARKIO_MEDIA_SCANNER_ENABLED=true` |
| Alerts not delivered | Slack webhook or `PARKIO_ALERT_WEBHOOK_URL` configured? Alertmanager running? |
| Mobile push not working | Expo access token set? Dev client vs Expo Go limitations |
| Waitlist submission rejected | Consent checked? Email valid? Redis/database configured? Rate limit hit? |

## Response Expectations

There is no guaranteed service-level agreement for public repository support.
Security reports and faults in production come before general questions and
enhancement ideas.
