# Parkio Marketing Source and Hostinger Deployment

## Status

`web/marketing/` is the canonical, directly deployable source for `https://parkio.dev/`.
It is plain static HTML, CSS, and same-origin assets; Hostinger does not need Node or a
build step.

GOOGLE-STARTUP-REAPPLY-01D is source-only. It does not authorize an upload, Hostinger
mutation, DNS change, or public-explore enablement. Those actions belong to an explicitly
authorized 01E run.

## Version-control baseline

The exact pre-01D live package was imported without copy edits in commit:

```text
1edb16b2fcd5a44a3a5a9cf0dadd6466f67ea15c
```

The 01D candidate is the final exact SHA named by the 01D certification report. Do not
deploy an intermediate commit or infer the candidate from a local branch name.

## Operator-confirmed identity inputs (01E-B2-A)

```text
FOUNDER_LINKEDIN_URL = https://www.linkedin.com/in/oguzhan-tasyaran/
PARKIO_COMPANY_LINKEDIN_URL = https://www.linkedin.com/company/parkio-app
```

These URLs are committed in the visible founder/contact/footer surface and in JSON-LD
(`founder.sameAs` for the personal URL; Organization `sameAs` for the company URL). Do not
guess additional social profiles.

## CTA state after public Explore enablement (01E-B2-A)

Public Explore is live. Marketing CTAs must use:

```text
CTA: Open map / Haritayı aç
Target: https://app.parkio.dev/explore
Context: the map needs no account; registration is closed right now.
Secondary: Sign in → https://app.parkio.dev/login
Secondary (waitlist): waitlist section → POST https://api.parkio.dev/api/v1/waitlist
```

Turkish is the default document language for a fresh visit. Persist explicit language choice in
`localStorage` key `parkio.marketing.locale`. Keep the map as the primary acquisition CTA.
The waitlist collects the full name and the email address, only to tell people when registration
opens, with double opt-in via gateway APIs (`/waitlist`, `/waitlist/confirm`, `/waitlist/withdraw`).
Do not use create-account as the primary CTA. The day registration opens, and the mail to the waitlist:
[waitlist-registration-opens.md](../operations/waitlist-registration-opens.md).

The texts stand in `web/marketing/i18n.js` in both languages, and the Turkish ones also in the HTML,
for readers without JavaScript. `web/marketing/landing.texts.test.mjs` keeps the two the same and
refuses inside words, city names and a second name for the waitlist. A changed shared asset needs a
new `?v=` on all six pages.

The waitlist form and the buttons of the two pages from its emails work only with `waitlist.js`. Until
it has run, the buttons are switched off and the fields have no `name`: a browser that sends the form
itself would put name and address into the address of the page, its history and the log of the host. A
`<noscript>` line says so in both languages.

## Manual deployment boundary

When 01E is authorized:

1. Confirm the exact candidate SHA and a clean tracked worktree.
2. Re-run `node scripts/validate-marketing-site.mjs` and the marketing Playwright suite.
3. Compare the current live critical-file hashes with the recorded baseline before upload.
4. Back up the existing `public_html` contents using the operator-controlled Hostinger
   facility and record the restore point outside the public web root.
5. Upload the contents of `web/marketing/` into `public_html`, not the parent directory.
6. Preserve `.htaccess`; do not weaken its security headers or drop the
   `www.parkio.dev` → `parkio.dev` redirect.
7. Verify `/`, `/privacy/`, `/terms/`, `/robots.txt`, `/sitemap.xml`, `/404.html`, and all
   referenced assets from an independent browser and crawler-like client.
8. Record the dated response headers of `https://parkio.dev/` and
   `https://parkio.dev/waitlist/confirm/` (for example `curl -sSI`) and compare
   `Content-Security-Policy` and `Strict-Transport-Security` with `web/marketing/.htaccess`;
   load both pages in a browser and confirm the console shows no CSP violation. Confirm that
   `http://parkio.dev/` redirects to HTTPS: browsers ignore HSTS sent over plain HTTP. Confirm
   that `https://www.parkio.dev/privacy/?x=1` answers 301 to `https://parkio.dev/privacy/?x=1`,
   and that both pages answer `Cache-Control: no-cache`: otherwise browsers keep an old page for
   days and load the scripts of the next upload into it.

No credential, FTP secret, resolved environment file, or Hostinger token belongs in Git.

## Rollback

If the 01E verification fails, redeploy the exact `web/marketing/` tree from baseline
commit `1edb16b2fcd5a44a3a5a9cf0dadd6466f67ea15c`. The repository baseline, not the
Downloads ZIP, is the canonical rollback source after 01D.

After rollback, verify the same critical URLs and hashes before declaring recovery.

A rollback does not withdraw HSTS: browsers that received
`Strict-Transport-Security: max-age=31536000` keep using HTTPS for parkio.dev for up to a
year. Withdrawing it early requires serving `max-age=0` over HTTPS. The header deliberately
omits `includeSubDomains` and `preload`, which would bind every `*.parkio.dev` host; adding
either is an owner decision.

## Waitlist / gateway publication sequencing (W01B / W01F)

Do not publish a live-looking waitlist form on Hostinger before the gateway waitlist
API and email path are operational.

**Staged Hostinger packaging** (`scripts/package-marketing-waitlist-bundles.sh staged`):
landing meta `parkio-waitlist-mode=unavailable` hides the signup form and never
simulates registration success. Confirmation and withdrawal pages stay `api`.
`?waitlistMock=1` cannot enable fake success when meta is `api` or `unavailable`.

**Launch packaging** (`… launch`): landing meta `api` posts to the real gateway.
Mock mode requires an explicit local `meta content="mock"` and must not ship in
production bundles.

**Logging-only delivery cannot satisfy live waitlist acceptance.** Production must use
`PARKIO_WAITLIST_EMAIL_PROVIDER=resend` with a verified sender domain and
`PARKIO_WAITLIST_ALLOW_LOGGING_PROVIDER=false`. A logging provider (even when
temporarily allowed in local/dev) never proves real email delivery.

(Note: PR #58 release narrative still carried earlier “if not logging-only”
phrasing in agent evidence; that wording is outdated — logging-only is not an
accepted live path.)

### Server-side admissions containment

`parkio.waitlist.admissions-enabled` / `PARKIO_WAITLIST_ADMISSIONS_ENABLED`
defaults to **false**. While disabled, `POST /api/v1/waitlist` and
`POST /api/v1/waitlist/resend` return HTTP 503 `WAITLIST_ADMISSIONS_DISABLED`
before any waitlist DB write or confirmation-email provider call. Direct HTTP
clients cannot bypass this. Confirmation of already-issued tokens and
withdrawal remain available. The property is bound at process start — changing
it requires a **recreated gateway** (not hot-switched, and a restart keeps the old value).

In-flight requests that already passed the admissions check may still complete
DB writes or provider calls after an operator decides to disable admissions;
recreate the gateway after setting `false`, so that the process loads the new value.
Withdrawal notice emails may still be attempted for successful withdrawals.

Required order:

1. Source merge of waitlist containment + recovery work into the authorized deploy branch.
2. Build/scan/publish a new **gateway** image; update only the gateway digest in
   `docker/docker-compose.gmp-release-pins.yml` (preserve media and parking pins).
   That digest is a V2-compatible candidate and same-version restart/redeploy
   artifact (and a containment vehicle when admissions are disabled). It is **not**
   independent application rollback. A defective binary requires a newly built
   accepted V2 digest — the pre-V2 pin remains unsafe after migration.
3. Deploy gateway with Flyway V1→V2 on `parkio_gateway`, CORS including
   `https://parkio.dev`, `PARKIO_WAITLIST_EMAIL_PROVIDER=resend`,
   `PARKIO_WAITLIST_ALLOW_LOGGING_PROVIDER=false`, and admissions initially
   **disabled** until cutover.
4. Before admissions open: check that the waitlist's daily number of mails fits the mail
   provider's plan. The gateway limits sign-ups per client address (60 an hour) and per email
   address (3 an hour), and the waitlist's mails to all addresses together
   (`PARKIO_WAITLIST_MAIL_DAILY_LIMIT`, 40 a day, UTC), so a flood of made-up addresses cannot
   use up the quota that auth-service's verification and password mails share. A sign-up above
   the number is stored and gets its mail on a later day, the longest waiting first
   (`parkio_waitlist_mail_queued` shows how many wait; "EmailDeliveryFailing" in
   `docs/operations/alert-response-runbook.md` has the queue's log lines and a query that takes
   made-up addresses out of it). 40 suits a plan of 100 mails a day; before an event raise it
   together with the plan, or give the waitlist its own Resend account
   (`PARKIO_WAITLIST_RESEND_API_KEY`).
5. Authorized live email + persistence acceptance with a test address after
   setting `PARKIO_WAITLIST_ADMISSIONS_ENABLED=true` and recreating the gateway.
6. Hostinger upload of `web/marketing/` from the exact approved SHA.

Rollback / containment:

- **Containment:** set `PARKIO_WAITLIST_ADMISSIONS_ENABLED=false` and recreate the gateway
  (and/or hide the Hostinger form). Form hide alone does not stop direct API writes.
- **Same-digest restart/redeploy:** restart or redeploy the accepted V2-compatible
  gateway digest (not the pre-V2 pin). Do not run destructive down-migrations;
  preserve `waitlist_interest` rows.
- **Defective binary:** build/scan/accept a new V2-compatible digest from fixed
  source — do not treat same-digest redeploy as general application rollback.




The deterministic validator checks the required `.htaccess` directives statically, including
a `script-src` without `'unsafe-inline'`, an HSTS header, `no-cache` for HTML, the `www` → apex redirect, and no
executable inline script, inline event handler or `javascript:` URL in any page (CL-F39.5).
Its local Node server validates routes, content types, links, assets, crawler equivalence, and
responsive rendering, and sends the `Header always set` directives of `.htaccess`, so the
marketing Playwright suite runs under the configured CSP and fails on any CSP violation. It
does not emulate other Apache module behavior (expiry, `FilesMatch`, `ErrorDocument`,
rewrites). Apache/Hostinger header verification remains an 01E post-deploy check (step 8 above).
