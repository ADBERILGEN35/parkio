# FAQ

## What is Parkio?

Parkio is a community-powered parking intelligence platform that helps drivers find, share, verify, and manage real-world parking availability.

## Is Parkio live?

Yes, at https://app.parkio.dev. Everybody can use the map of car parks. Registration is closed; the waiting list is on https://parkio.dev.

## Is Parkio public-production ready?

It runs in production on one machine, with a backup every night. A public launch still needs managed HA data services, a secrets manager, an on-call process, and production-scale load/security testing.

## Does Parkio guarantee a parking spot?

No. Parkio can improve parking intelligence with recent community signals, but it cannot guarantee that a public or shared spot will remain available.

## How does spot verification work?

Users can verify a spot as available or flag it as illegal/risky. A community illegal/risky signal makes the spot suspicious and can open moderation review. It does not automatically reject the spot or penalize the contributor. Authoritative rejection requires moderation.

## Does Parkio track my location?

Parkio stores spot location when a user intentionally submits a spot. Smart Return may require saved home/return settings when enabled. Precise user location history should be treated as sensitive, and the repo's privacy guidance says not to expose one user's movement patterns to others.

## What is Smart Return?

Smart Return is opt-in return-trip parking assistance. It supports saved settings, prompts, expected return time, notification hooks, and scheduler logic. It is feature-flagged and requires operator/runtime validation before cohort enablement.

## Is Parkio free?

During beta, monetization is TBD. No current revenue is documented. The business model document lists possible future options but does not claim pricing is active.

## What cities are supported?

The map covers some cities for now, with free spaces where the city shares them. Open the map and type where you are going.

## Is Parkio safe?

Parkio has strong application security foundations: gateway-only ingress, RS256/JWKS auth, rotated refresh tokens, HttpOnly web refresh cookies, mobile SecureStore, media scanning, signed media URLs, CORS allow-list, rate limiting, and CI security scanning. A public launch still requires additional operational validation and hardening.

## How does moderation work?

Users can report problematic spots. Moderators handle content outcomes, while admins handle account-level actions such as sanctions, appeals, trust/point overrides, and platform analytics. An automatic check publishes a photo that shows a parking place and refuses one that clearly does not; a moderator decides the rest. It does not say whether parking there is legal or safe.

## How can I join beta?

Join the waiting list on https://parkio.dev. We send an e-mail when registration opens.

## What data is stored?

Parkio stores account/session data, user profile/preferences, spot submissions, spot photos, parking metadata, verification/claim/report events, notifications, moderation records, and operational metrics. PII is intended to stay primarily in auth/user services; other services should use identifiers and minimize sensitive data.

## Can I delete my data?

In the app or at https://app.parkio.dev/delete-account; by e-mail to info@parkio.dev if you cannot sign in: an operator checks who is asking and deletes the account ([runbook](../operations/account-deletion-by-email.md)). The server refuses every deletion while `PARKIO_ACCOUNT_ERASURE_ENABLED` is off, which is its default.
