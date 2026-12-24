# Releases

What ran in production and since when. How a release is made:
[production-release-runbook.md](../operations/production-release-runbook.md).

## What ran in production

Newest first. The merge commit of the pull request with the pins is the commit that the machine has checked out; "Source" is
the commit that the images were built from. Add a line at the end of each release, with what it left out.

| Live since (UTC) | Source | Pins | Images |
|---|---|---|---|
| 2026-12-24, 16:56 | `73e0d8428b97` | #1210, `aa2559473` | all eleven, and Caddy 2.11.9, ClamAV, Kafka and the parking database (PostgreSQL 16.16, PostGIS 3.7.0). The other nine databases, Alertmanager and two exporters still run the images of before; neither Prometheus nor the machine was restarted |
| 2026-12-23, 22:15 | `2d0258b44c74` | #1143, `57a8af78a` | all eleven; Prometheus not started again, one alert has a new text |
| 2026-12-23, 08:00 | `a234b6da83f2` | #1124, `bf8fce518` | all eleven |
| 2026-12-21, 21:02 | `b82d61304567` | #1024, `fadd693f1` | ai-validation-service, web |
| 2026-12-12, 10:14 | `69232b0e780e` | #1015, `7bda026ec` | all eleven |
| 2026-12-08, 16:00 | `e4bfef6a35e9` | #878, `fbb53d72c` | all eleven |
| 2026-12-07, 21:46 | `55cd9d16222f` | #876, `9a657474f` | all eleven |
| 2026-12-03, 18:30 | `3e2a5ec45fa3` | #824, `ee94ef0da` | all eleven |
| 2026-12-02, evening | `3de537c352c4` | #819, `f0b5d396e` | all eleven |
| 2026-11-24, 10:15 | `0438b3754203` | #579, `c67df01a0` | all eleven, the first release on the present machine |

- `fdce6ba00373` has records too (#469 to #478 and #503). It was pinned but never started.
- Which of these images may be started again: [Per-service acceptable rollback](../operations/disaster-recovery-runbook.md#per-service-acceptable-rollback-n-16).
- The photo store is not one of the eleven: [minio-upgrade-runbook.md](../operations/minio-upgrade-runbook.md).

## Pin records

`pin-evidence-<service>-<first 12 characters of the source>.md`, one for each image of a release: digest, the runs that built,
tested and published it, provenance, scan, and the image before it. A record is written before the release and does not say
whether the image ran; the table above does.

## Other pages

| Page | What it is |
|---|---|
| [CANDIDATE-IMAGES.md](CANDIDATE-IMAGES.md) | What the runs that build, test and publish the images prove |
| [HOSTED-BETA-WEB-BAKE.md](HOSTED-BETA-WEB-BAKE.md) | Switches that are fixed in the web image when it is built |
| [MARKETING-SOURCE-DEPLOYMENT.md](MARKETING-SOURCE-DEPLOYMENT.md) | How the landing page parkio.dev is put online |
| [WAITLIST-V2-RECOVERY.md](WAITLIST-V2-RECOVERY.md) | What to do when the waiting list has to be stopped or repaired |
| [RC1-RELEASE-NOTES.md](RC1-RELEASE-NOTES.md), [RC1-READINESS.md](RC1-READINESS.md), [RC1-CHECKLIST.md](RC1-CHECKLIST.md), [KNOWN-ISSUES.md](KNOWN-ISSUES.md) | History: the release candidate `v1.0.0-rc1` of July 2026 |
| [RC2-HOSTED-BETA-DEPLOYMENT-REPORT.md](RC2-HOSTED-BETA-DEPLOYMENT-REPORT.md), [HOSTINGER-LANDING-DEPLOYMENT.md](HOSTINGER-LANDING-DEPLOYMENT.md), [PUBLIC-EXPLORE-CUTOVER-INPUTS.md](PUBLIC-EXPLORE-CUTOVER-INPUTS.md) | History: plans and reports of July to September 2026 |
