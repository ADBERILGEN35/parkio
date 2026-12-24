# Municipal registry review runbook

DATA-WP-04 is dark by default. Never enable automatic linking; `PARKIO_MUNICIPAL_REGISTRY_AUTOMATIC_LINKING_ENABLED` must remain `false`. Binding `true` fails startup. Candidate generation never applies links; enabling the review API alone does not enable reviewed-link application (`reviewed-linking-enabled` is required separately).

## Compose location and validation

Canonical Azure overlay mapping for registry flags:

`docker/docker-compose.azure-hosted-beta.yml` → `services.parking-service.environment`

Full hosted-beta Azure validation (no `--skip-compose`):

```bash
PARKIO_DEPLOYMENT_PROFILE=azure-hosted-beta \
  PARKIO_ENV_FILE=docker/.env.azure-hosted-beta.example \
  ./scripts/validate-hosted-beta-compose.sh
```

That command merges five files via `scripts/lib/deploy-common.sh`. Do not validate `docker-compose.azure-hosted-beta.yml` against only the base compose file: the Azure overlay has no `image`/`build` and fails with "neither an image nor a build context".

## Kill switches

Disable in this order when anomalies appear:

1. `PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED=false`
2. `PARKIO_MUNICIPAL_REGISTRY_REVIEWED_LINKING_ENABLED=false`
3. `PARKIO_MUNICIPAL_REGISTRY_REVIEW_API_ENABLED=false`
4. `PARKIO_MUNICIPAL_REGISTRY_CANDIDATE_GENERATION_ENABLED=false`

These switches do not affect IZUM availability collection. Do not enable IZELMAN publication as part of registry review.

## Public provenance publication (DATA-WP-09 / DATA-WP-11)

`PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_PUBLICATION_ENABLED` defaults **true**
(canonical `application.yml` and the production Compose `:-true`), and it is on in the
running deployment; the DATA-WP-11A observation step is still open (owner). The `prod`
Spring profile (`application-prod.yml`) re-pins the env default to **false**, but no
deployment activates that profile today. The preflight prints the effective value.

When enabled, nearby/detail DTOs may include:

- `contributingSourceKeys` — distinct publishable source keys
- `selectedFieldProvenanceSummary` — allow-listed field → `source_key` only

Empty publishable provenance yields empty list/map (not null). Flag off yields **null**
for both fields.

Never expect confidence, review status, candidate IDs, or İZELMAN fields while İZELMAN
publication remains off. Disabling the flag restores null provenance fields immediately; no
database rewrite.

**DATA-WP-11A** (leave-on hosted-beta gate) is complete (ACCEPT WITH NON-BLOCKING NOTES).

## Nearby duplicate-presentation (DATA-WP-07 / DATA-WP-12)

`PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_PRESENTATION_ENABLED` defaults **true**
(canonical `application.yml` and the production Compose `:-true`), and it is on in the
running deployment since DATA-WP-12A. The `prod` Spring profile (`application-prod.yml`)
re-pins the env default to **false**, but no deployment activates that profile today. The
preflight prints the effective value.

Affects the lists (nearby, streets, public Explore); detail lookup for suppressed IDs remains
available. Kill-switch `false` restores every row immediately. Zero suppressions is valid;
do not lower thresholds. Independent of provenance and linking flags.

**Accepted duplicate (#810).** An İZUM facility and its OSM counterpart that lie farther
apart than `duplicate-radius-meters` (100 m) are listed twice, by design: false merges are
worse than duplicates. To list such a pair once, an ADMIN links it through the reviewed
registry flow below (candidate generation accepts up to 250 m) and accepts the İZUM record as
canonical. Raising `duplicate-radius-meters` instead would loosen the rule for every pair.
"Konak Katlı Otoparkı", the case of 2026-12-02, is none of these: on 2026-12-24 its two records
lay 32 m apart, and the rule kept both because the map names the municipality as the operator
and İZUM names İZELMAN. Both count as one operator now.

**DATA-WP-12A** (leave-on hosted-beta gate) is separate and not started by DATA-WP-12.

## Provenance ingest writes (DATA-WP-10)

`PARKIO_MUNICIPAL_REGISTRY_PROVENANCE_INGEST_WRITE_ENABLED` defaults **true**.
Successful İZUM sync and OSM import select allow-listed field provenance via
`FieldProvenanceApplicationService`. This does **not** enable publication.

- Kill ingest writes without touching publication: set ingest-write to `false`.
- Historical backfill is **not** provided: `primary_source_key` is not trustworthy for
  field ownership; re-run sync/import instead.
- Existing foreign-source provenance rows are never overwritten (`skipped_other_source`).
- **DATA-WP-13:** OSM `NAME` provenance is written only when the display label came from
  a real name-bearing tag (`name:tr` / `name` / `official_name` / `short_name`).
  Operator/brand/type/neutral fallback labels do not claim `NAME`. Brand must not invent
  `OPERATOR`. See `docs/architecture/wp-data-13-engineering-specification.md`.

## Review notes

Use only ADMIN or SUPER_ADMIN credentials. Inspect bounded evidence and hard conflicts. Accept only when multiple independent signals identify the same facility and choose one of the two canonical facility IDs. Reject insufficient evidence; use distinct when evidence establishes separate facilities. Reopen reverses an accepted link without deleting source identities, aliases history, audit, or occupancy history. To take back a wrong accept, reopen the candidate first and then reject it, mark it distinct or accept it with the other facility: any of these on an accepted candidate returns HTTP 409 ("reopen it first") and changes nothing. An accept also returns HTTP 409 while one of the two facilities is merged by another candidate. Concurrent reviewers must supply the current optimistic `expectedVersion`; a stale version returns HTTP 409 and leaves exactly one applied final state.

Rejections suppress candidate regeneration only for the same pair of source versions and algorithm version. A source version covers what the matcher reads of a record: name, operator, address, district, type, access, position, and whether the two capacities diverge. A change of İZUM's free and occupied counts is no new version unless it changes whether the capacities diverge; a changed name or position can legitimately create a new candidate. Candidates stored by releases before this change carry the raw record hash instead, so the first generation after the update proposes such a pair once more. After reopening a pair that had kept the OSM facility, import OSM before the next generation: until then that facility still shows the municipal values, and the pair would be proposed again.

## Bounded candidate generation (DATA-WP-05)

The ADMIN/SUPER_ADMIN endpoint is available only when
`PARKIO_MUNICIPAL_REGISTRY_CANDIDATE_GENERATION_ENABLED=true`:

`POST /api/v1/parking/admin/municipal/registry/link-candidates/generate`

Supported pair: `IZUM` + `OSM`. `IZUM` + `IZELMAN` and `OSM` + `IZELMAN`
are designed but rejected until a later explicit data-availability gate. This does
not claim that OSM or IZELMAN input is available in any environment.

Bounds default to 100 m / 100 left records / 1,000 pairs / 20 samples and clamp
at 250 m / 1,000 left records / 10,000 pairs / 20 samples. Non-positive values
return HTTP 400. `dryRun=true` and `persistCandidates=false` evaluate only.
`persistCandidates=true` requires `dryRun=false`; it inserts PENDING review
candidates but never links aliases or mutates occupancy, tariffs, or publication.
Only one RUNNING audit exists per source-family pair; overlap returns HTTP 409.
A run that a restart of parking-service cut off is ended at the next start (`FAILED`,
`failureCategory=process_restarted`), so its pair can be generated again. If a pair answers
409 "already running" while nothing is running, restart parking-service.

Inspect runs with:

- `GET /api/v1/parking/admin/municipal/registry/link-candidate-runs/{runId}`
- `GET /api/v1/parking/admin/municipal/registry/link-candidate-runs?page=0&size=20&sourceFamilyPair=IZUM_OSM`

DATA-WP-05A has not started. Do not enable registry flags in hosted-beta Compose
or run live source input under this package.

## Integration coverage

Postgres/PostGIS ITs cover V31→V32 and V32→V33 migration, bounded discovery,
candidate uniqueness/idempotency, dry-run write protection, hard-conflict
retention, accept/reject/reopen mutation paths, occupancy preservation,
source-link lifecycle isolation, and automatic-linking prohibition. Live
hosted-beta shadow against official datasets remains an operator gate outside
this package.

## Dry-run

Run `powershell -File scripts/registry-candidate-dry-run.ps1`. It uses deterministic fixtures and prints aggregate counts only. Live input is intentionally unsupported. A dry-run may write its bounded generation-run audit record; it writes no candidates, links, aliases, occupancy, tariffs, provenance publication, or source data.

## Monitoring and rollback

Inspect the bounded `parkio.municipal.registry.*` metrics and the last generation
runs (`/actuator/health` answers only `UP` and shows no registry details):

```bash
docker exec -i parkio-postgres-parking sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
SELECT source_family_pair, status, dry_run, started_at, completed_at, failure_category
FROM municipal_link_candidate_generation_runs
ORDER BY started_at DESC
LIMIT 20;
SQL
```

On rollback, disable all flags. V32 and V33 are forward-only; do not drop
tables. Reopen any incorrect accepted decisions through the API and retain the
audit trail.