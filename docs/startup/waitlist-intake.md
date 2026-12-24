# Parkio Waitlist Intake Contract

Status: implemented in gateway-service. The addresses and fields of today are in
[PARKIO-API-REFERENCE.md](../../PARKIO-API-REFERENCE.md); the consent texts in
[waitlist-consent-text-versions.md](../architecture/waitlist-consent-text-versions.md).

## Goal

Collect the minimum useful hosted-beta interest signal without inventing demand,
tracking users beyond consented beta communication, or creating a general CRM.

## Minimal Data Model

`waitlist_interest`

| Field | Required | Notes |
|---|---:|---|
| `id` | yes | Server-generated UUID. |
| `email` | yes | Lowercase normalized email. Store as PII; restrict access. |
| `emailHash` | yes | HMAC-SHA-256 or equivalent keyed hash for duplicate/rate checks without exposing raw email in logs. |
| `consentTimestamp` | yes | Client-submitted timestamp may be accepted for UX, but server must stamp canonical receipt time. |
| `consent` / `consentTextVersion` | yes (CL-F18) | `consent` must be `true`; `consentTextVersion` names the registered text shown (`waitlist-consent-v1`), stored as `consent_text_version`. See [waitlist-consent-text-versions.md](../architecture/waitlist-consent-text-versions.md). |
| `city` | no | Free-text city/general area, trimmed and length-limited. No precise coordinates. |
| `role` | no | One of `driver`, `tester`, `partner`. |
| `source` | yes | Example: `parkio.dev-landing`. |
| `createdAt` | yes | Server timestamp. |
| `ipHash` | yes | Short-retention keyed hash for rate limiting/abuse review. |
| `userAgentHash` | no | Optional abuse signal; avoid storing full UA unless needed. |

## Smallest Public API

`POST /api/v1/waitlist`

Request:

```json
{
  "email": "driver@example.com",
  "consentTimestamp": "2026-07-08T00:00:00.000Z",
  "consent": true,
  "consentTextVersion": "waitlist-consent-v1",
  "city": "Izmir",
  "role": "tester",
  "source": "parkio.dev-landing"
}
```

Response:

```json
{
  "status": "accepted"
}
```

Return the same `202 Accepted`-style body for new and duplicate emails to avoid
enumeration. Do not return whether an email was already present.

## Validation

- `email`: required, normalized, max 254 chars.
- `consentTimestamp`: required ISO-8601 timestamp; server records canonical receipt time.
- `consent`: required `true` (an explicit `false` is always refused); `consentTextVersion`: required registered id (400 `WAITLIST_CONSENT_REQUIRED` / `WAITLIST_CONSENT_VERSION_INVALID` otherwise). The gateway's `consent-required=false` compatibility mode accepts old clients and records `unversioned-client`.
- `city`: optional, max 120 chars, no coordinates.
- `role`: optional enum: `driver`, `tester`, `partner`.
- `source`: required allow-list value, initially `parkio.dev-landing`.

## Abuse Controls

- Rate limit by IP hash and email hash at the gateway/API layer.
- Limit the mails to all addresses together (`PARKIO_WAITLIST_MAIL_DAILY_LIMIT`, 40 a day, UTC). A sign-up
  above it is stored and answered like any other; its confirmation goes out on a later day, the longest
  waiting first, and nobody who signs up later overtakes. A withdrawal notice above it is left out.
- Add a honeypot field only if spam appears; keep it absent from the initial public contract.
- Do not log raw email, city, IP, or full user agent.
- Store raw email encrypted at rest if available; otherwise restrict DB role access and exports.

## Admin Export

Smallest safe path: authenticated admin-only CSV export from the service that owns
the table, with audit logging and explicit date filters. Export columns are:
`email`, `fullName`, `city`, `role`, `source`, `createdAt`, `consentTimestamp`, `consentTextVersion`, `confirmedAt`
(the last two since CL-F18).

Do not expose export to moderators. Do not include IP/user-agent hashes in normal export.

## Owner

gateway-service, with a database of its own (`parkio-postgres-gateway`). Administrators export the list and take people
off it ([ADMIN-PANEL.md](../operations/ADMIN-PANEL.md)). No other service reads that data.
