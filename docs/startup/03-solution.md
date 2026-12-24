# Solution

## Core Workflow

Parkio turns a parking observation into a structured, time-sensitive community signal:

1. A driver shares a spot with a photo, location, description, vehicle fit, parking context, and legal-status signals.
2. Other drivers discover nearby spots on web or mobile.
3. The community verifies availability, claims a spot after parking, or reports a problem.
4. An automatic check of every photo, moderation, and trust keep unreliable or risky data from being treated as final truth.

## Spot Sharing

Users submit:

- Photo evidence.
- Latitude and longitude.
- Description.
- Vehicle fit.
- Parking context.
- Legal status and optional risk reasons.

The media pipeline scans uploads with ClamAV before storage, normalizes accepted images, strips original EXIF/GPS/device metadata, and serves images through short-lived signed URLs.

## Verification, Claiming, and Reports

- Verification confirms availability or flags a spot as illegal/risky.
- A community illegal/risky signal makes a spot suspicious and can open moderation review; it does not automatically reject the spot or penalize the contributor.
- Claiming represents a driver successfully taking a spot and creates a strong usefulness signal.
- Reports handle wrong location, illegal, fake, occupied, or offensive spots.
- High-risk writes such as spot creation, claim, and verify use idempotency keys to avoid duplicate actions on retries.

## Trust and Incentives

Parkio tracks points, level, Trust Score, and Contribution Score. The intent is to reward useful behavior, make reliability visible, and support better ranking and moderation decisions as real beta data becomes available.

## Smart Return

Smart Return is opt-in return-trip parking assistance. It supports saved settings, prompts, expected return time, scheduler logic, and notification hooks. It has a switch on the server.

## Notifications

Parkio includes inbox APIs, push delivery paths, Expo push integration, and deep-link metadata. Live push delivery remains operator-dependent because provider credentials and device validation must be configured in the deployed environment.

## Moderation and AI Validation

Moderators handle content outcomes. Admins handle account-level actions such as sanctions, appeals, trust/point overrides, and platform analytics. An automatic check publishes a photo that shows a parking place and refuses one that clearly does not; a moderator decides the rest. It does not say whether parking there is legal or safe.

## Product Surfaces

- Web: React/Vite SPA with map, upload, spot detail, reports, notifications, gamification/impact, moderation, analytics, auth, and route guards.
- Mobile: Expo React Native app sharing API client, DTOs, validation, session logic, map/upload/Smart Return modules, notifications, profile, and secure token storage.

## Stage

The web app is live on one machine, and the map of car parks is open to everybody. Registration is closed; it opens to small groups from the waiting list first. That is not a public launch.
