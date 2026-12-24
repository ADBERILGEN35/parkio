# DATA-WP-03 — İZELMAN inventory, roadside and tariffs

This work package adds an import foundation inside `parking-service`; it does not add
a service, scrape HTML, publish data, or claim live availability.

## Official sources and age

- Facility and roadside inventory: İzmir Open Data Portal / İZELMAN A.Ş., November
  2022. It is classified `HISTORICAL`.
- Parking tariffs: portal CSV dated 2 September 2024. It is classified `AGING` as of
  July 2026. CSV is the importer contract; an XLSX resource also exists.
- License: İzmir Metropolitan Municipality Open Data License.

Age is calculated from source-content time to fetch/import time. A new fetch never
makes old content `CURRENT`. Defaults are `AGING` after 180 days and `HISTORICAL`
after 730 days.

## Semantics and safety

Facility rows are official off-street inventory. Roadside rows are either `POINT`,
`STREET_NAME_ONLY`, or `UNKNOWN`; they are not individual parking-space geometry.
Neither inventory type supplies occupancy and `availableSpaces` is always unknown.
İZUM remains the only municipal live-occupancy source.

The answers date these rows by the city's list: `sourceListDate` is the day of the source content time
(`municipal_data_sources.source_content_at` for car parks, the segment's own `source_content_at` for streets),
never the time of the import. A street has no reading time: `updatedAt` of `GET /parking/roadside/nearby` and
`dataUpdatedAt` of a street in Public Explore are null.

The two times of a row go out as `openingHours`, and as `openAroundTheClock: true` for 00:00 to 24:00. Two car
parks add `PAZAR GÜNLERİ KAPALI` (closed on Sundays) in `EK_BILGI`: the city names a day with other hours, so the
answers carry none for them. After a new list, look for other notes about days in that column.

The lists have no column for who may use a car park. Every car park behind a barrier is for subscribers
(`RESTRICTED`), and one car park of the other lists says so in `EK_BILGI`: Göztepe Katlı, `ABONE OTOPARKI`. The
city's tariff list agrees: these two entries have a price by the month and none by the hour. `IzelmanAccessPolicy`
reads the note at the import, and once more when a row is read, because rows from an earlier import say `PUBLIC`.
All other car parks are `PUBLIC`. After a new list, look for other notes about who may use a car park, too.

A published street has a detail like a car park: `GET /parking/facilities/{id}` answers for its id under the
same conditions as the lists, so no row leads to "not found".

Tariff bands preserve decimal amounts and source text. Without explicit validity
evidence, a tariff is `UNKNOWN`; aged-out material is `HISTORICAL`. Neither may be
presented as a current guaranteed price.

CSV parsing supports UTF-8, UTF-8 BOM, and Windows-1254, detects comma/semicolon from
the header, and rejects formula-like cells. External IDs hash dataset key, normalized
name, six-decimal coordinates, and district.

The database keeps the name as the list writes it ("KONAK KATLI", "H"), because the ids are
built from it and a corrected row finds its car park by it. Answers carry the name people read,
made by `MunicipalDisplayNamePolicy` when a row is read: "Konak Katlı", "Mustafa Kemal Sahil
Bulvarı, H bloğu". `src/test/resources/fixtures/municipal/izelman/display-names.txt` lists all
99 names of the four lists beside each other; look through it after a new list.

## Flags and operator procedure

All `parkio.municipal.izelman.*` flags default false. Import, facility publication,
roadside publication, tariff publication, scheduling, candidate generation, and
auto-match are independent controls. Auto-match is intentionally unsupported.

1. Place a reviewed CSV under the configured read-only `allowed-input-dir`.
2. Enable only the required data-type import flag in a non-production environment.
3. Call `POST /api/v1/parking/municipal/sources/{sourceKey}/izelman-import?dryRun=true`
   with an `ADMIN` or `SUPER_ADMIN` role.
4. Review counts, age classification, rejects, and the persisted quality report.
5. Repeat without dry-run only after approval.

Complete successful snapshots may deactivate missing rows. Dry runs, partial input,
and failures never mass-deactivate. A row that cannot be read (`invalid_record`) may be a car park the
file still lists, so a file with one removes nothing and its quality report
(`municipal_izelman_import_runs.quality_report_json`, not the answer of the import) says
`"removalSkipped": "unreadable_rows"`; correct the row and import again. The same goes for a roadside row with an
unreadable coordinate: the row is accepted without its place, as an entry of its own, until the corrected file
is imported. Publication must remain disabled until legal, freshness, and product review is complete.

A row's record hash covers its cells whatever the order of the columns, so importing the same file again
reports its rows as unchanged, also after a restart. A roadside segment that an earlier file left out, or
that was imported while the publication switch stood the other way, is corrected by the same import and
counts as updated; so is a roadside segment or tariff plan whose content date or age changed.

## Publication filter note

Publication decisions use stable `source_key` identity via `MunicipalSourcePublicationPolicy`.
Attribution text, publisher display labels, and dataset titles are never used to decide visibility.
IZUM attribution may mention IZELMAN in a legal disclaimer; that text must not hide live IZUM facilities.
Multi-source facilities remain visible when any linked publishable source remains enabled.
Unpublished IZELMAN inventory fields are gated independently from facility visibility.