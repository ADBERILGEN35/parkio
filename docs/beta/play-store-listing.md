# Parkio — Play Store Listing & Data Safety (Internal Testing)

## App identity

- **App name:** Parkio
- **Package:** `dev.parkio.mobilev2` (`frontend/apps/mobile-v2`)
- **Category:** Maps & Navigation
- **Short description (≤80 chars):**
  > Find and share free street parking near you — powered by drivers like you.
- **Full description:**
  > Parkio helps drivers find parking faster. See parking spots shared moments ago
  > by other drivers near you, and give back by sharing the spot you're leaving —
  > snap a photo, confirm the location, done.
  >
  > • Live map of nearby shared spots
  > • Share a spot in under 30 seconds: photo → pin → publish
  > • Smart Return: one parking check before you head home
  > • Points and trust levels for reliable sharers
  > • No ads. No precise-location tracking in the background.
- **Keywords (ASO):** parking, street parking, find parking, share parking, park, spot

## Permissions & rationale (user-facing strings already in `app.json`)

| Permission | Why | When asked |
|---|---|---|
| Camera | Capture the parking-spot photo | First "Take photo" |
| Photo library (Android Photo Picker — no broad media permission) | Choose an existing spot photo | First "Choose from gallery" |
| Location (fine + coarse, while-in-use only) | Place the spot where you stand; show spots near you | First map / spot creation |
| Notifications | Nearby-spot and account notifications | First app start after login |
| `RECORD_AUDIO` | **Blocked** in `app.json` (`blockedPermissions`) — the app never records audio | — |

No background location. No contacts, SMS, call log, or storage-wide access.

## Data Safety questionnaire: what the app and the servers really do

Checked against the code on 2026-12-23. The form must say the same as the published privacy policy, so fill it
in after that text is final. Which of the receivers below count as "sharing" in Google's sense, and which as
service providers, is decided together with that text; do not answer "no data shared" from this file.

| Question | Facts for the answer |
|---|---|
| Does the app collect user data? | Yes, the types below. Nothing is sold and there are no ads |
| Who receives data besides Parkio? | Google Cloud (hosting and backups), Anthropic (automatic photo check), Resend (e-mail), Expo and then Google or Apple (push), OpenStreetMap (map tiles: IP address and the map area viewed; address search: the text typed and the search area, sent by the server) |
| Location, approximate and precise | Read only while the app is in use. Sent to Parkio's server when the user looks for parking nearby, shares a spot, records where the car is parked, or saves a home location for Smart Return. Each nearby search is stored with the account, the exact coordinates and the time, and so are the searches Smart Return makes around the home. The coordinates of a published spot are shown to signed-in users. Product analytics events carry no coordinates |
| Photos | The photo of a shared spot is uploaded and shown with it. The phone re-encodes it before the upload and the server does so again, which removes EXIF and location data. The photo is sent to Anthropic for the automatic check. Faces and licence plates are not blurred |
| Personal info | E-mail, name and language; phone, city, vehicle type and licence plate only if the user enters them. The e-mail address goes to Resend to deliver e-mail |
| App activity | Shares, verifications, parking sessions, points and reports are stored with the account, and the server counts them per account whatever the analytics choice in the app is. The optional analytics in the app (PostHog) is off unless a build sets its key and the user agrees |
| Device or other IDs (push token) | App functionality (push delivery), through Expo and Google or Apple. Deactivated on logout |
| Crash logs / diagnostics | No crash service. The last 20 app errors stay on the phone; a reduced error event is sent only through the optional analytics above |
| Data encrypted in transit? | Yes (TLS on hosted environments) |
| Can users request deletion? | Yes: in the app (Profile → Delete account) and at https://app.parkio.dev/delete-account, from the first store build with #1103; by e-mail to info@parkio.dev for people who cannot sign in. The entry shows only while the server offers it (`PARKIO_ACCOUNT_ERASURE_ENABLED`) |

## Store assets checklist

- [x] App icon, adaptive icon, splash image and white notification icon: in
      `frontend/apps/mobile-v2/assets/images`
- [ ] App icon as 512×512 for the store form, from `icon.png` (1024×1024)
- [ ] Feature graphic 1024×500 — **needs design artwork**
- [ ] ≥2 phone screenshots from a physical device (emulator evidence exists; Play prefers real captures)
- [ ] Reviewed privacy policy online at its address (below)

## Privacy policy

The policy is the page <https://parkio.dev/privacy/>; the store form takes its address, not a text from this file.
The page does not yet name the points of the table above (stored searches, the receivers, the automatic photo
check, retention periods). Its replacement needs the lawyer's review, and has to be online before the form is
submitted. Contact address: info@parkio.dev.
