-- Synthetic data for scripts/ci/parking-database-upgrade-drill.sh, on top of parking-service's own migrations.
-- Nothing here comes from a person or from production. :snapshots is the size of the one big table.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL TimeZone = 'UTC';

-- Names whose order depends on the collation: Turkish letters, both kinds of i, case, punctuation, digits, marks.
CREATE TEMP TABLE word (n int PRIMARY KEY, text text NOT NULL);
INSERT INTO word (n, text)
SELECT n - 1, text
  FROM unnest(ARRAY[
    'Iğdır', 'ığdır', 'İnönü', 'inönü', 'Isparta', 'ISPARTA', 'İSPARTA', 'Istanbul', 'İstanbul', 'istanbul',
    'Çankaya', 'Cankaya', 'çankaya', 'Şişli', 'Sisli', 'Şişli-2', 'Şişli 2', 'Üsküdar', 'Uskudar', 'Ödemiş',
    'Odemis', 'Güzelyalı', 'Guzelyali', 'Kadıköy', 'Kadikoy', 'Karşıyaka', 'KARŞIYAKA', 'Bağcılar', 'Bağ-cılar', 'Beşiktaş',
    'Kat-2 (Otopark)', 'Kat 2 Otopark', 'No: 5/B', 'No 5B', 'no:5b', '5. Sokak', '15. Sokak', '100. Yıl', '100 Yıl', 'Yıl''100',
    'Şehitler Cd.', 'Sehitler Cd', 'Âşık Veysel', 'Aşık Veysel', 'Kâğıthane', 'Kağıthane', 'Hâl', 'Hal', 'Çığ', 'Çiğ'
  ]) WITH ORDINALITY AS w(text, n);

CREATE FUNCTION pg_temp.uuid_of(kind text, n bigint) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $$ SELECT md5(kind || '-' || n)::uuid $$;
CREATE FUNCTION pg_temp.name_of(n bigint) RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT text || CASE $1 / 50 WHEN 0 THEN '' ELSE ' ' || $1 / 50 END FROM word WHERE word.n = $1 % 50 $$;
-- İzmir, İstanbul and Ankara, with the points up to about 9 km around them.
CREATE FUNCTION pg_temp.lat_of(n bigint) RETURNS double precision LANGUAGE sql IMMUTABLE AS
  $$ SELECT (ARRAY[38.4237, 41.0082, 39.9334])[1 + n % 3] + ((n * 7919) % 1601 - 800) / 10000.0 $$;
CREATE FUNCTION pg_temp.lon_of(n bigint) RETURNS double precision LANGUAGE sql IMMUTABLE AS
  $$ SELECT (ARRAY[27.1428, 28.9784, 32.8597])[1 + n % 3] + ((n * 104729) % 2003 - 1001) / 10000.0 $$;

CREATE TEMP TABLE source AS
  SELECT id, row_number() OVER (ORDER BY id) - 1 AS n, count(*) OVER () AS total FROM municipal_data_sources;

INSERT INTO municipal_source_sync_runs (id, source_id, correlation_id, started_at, completed_at, status)
SELECT pg_temp.uuid_of('run', n), (SELECT id FROM source WHERE source.n = r.n % source.total), 'drill-' || n,
       timestamptz '2026-12-01 00:00Z' + n * interval '5 minutes', timestamptz '2026-12-01 00:01Z' + n * interval '5 minutes', 'SUCCESS'
  FROM generate_series(0, 199) r(n);

INSERT INTO municipal_parking_facilities (id, facility_type, display_name, address_text, latitude, longitude, capacity_total, created_at, updated_at)
SELECT pg_temp.uuid_of('facility', n), (ARRAY['ON_STREET', 'OFF_STREET', 'UNKNOWN'])[1 + n % 3], pg_temp.name_of(n),
       pg_temp.name_of(n * 3 + 1) || ', ' || pg_temp.name_of(n + 7), pg_temp.lat_of(n), pg_temp.lon_of(n), 20 + n % 400,
       timestamptz '2026-10-01 08:00Z' + n * interval '1 minute', timestamptz '2026-12-01 08:00Z' + n * interval '1 minute'
  FROM generate_series(0, 2999) f(n);

INSERT INTO municipal_facility_source_links (id, facility_id, source_id, external_id, source_name, raw_record_hash, first_seen_at, last_seen_at, created_at, updated_at)
SELECT pg_temp.uuid_of('link', n), pg_temp.uuid_of('facility', n), (SELECT id FROM source WHERE source.n = f.n % source.total),
       pg_temp.name_of(n) || '/' || n, pg_temp.name_of(n), md5('link-hash-' || n), '2026-10-01Z', '2026-12-20Z', '2026-10-01Z', '2026-12-20Z'
  FROM generate_series(0, 2999) f(n);

INSERT INTO municipal_occupancy_snapshots (id, facility_id, source_id, source_link_id, sync_run_id, source_observed_at, fetched_at,
                                           timestamp_provenance, capacity_total, occupied_spaces, available_spaces, occupancy_status, raw_record_hash, created_at)
SELECT pg_temp.uuid_of('snapshot', n), l.facility_id, l.source_id, l.id, pg_temp.uuid_of('run', n % 200),
       timestamptz '2026-11-25 00:00Z' + n * interval '3 seconds', timestamptz '2026-11-25 00:01Z' + n * interval '3 seconds',
       'SOURCE', 400, n % 401, 400 - n % 401, (ARRAY['LIVE', 'AGING', 'STALE'])[1 + n % 3], md5('snapshot-hash-' || n) || md5('second-half-' || n),
       timestamptz '2026-11-25 00:01Z' + n * interval '3 seconds'
  FROM generate_series(0, :snapshots - 1) s(n)
  JOIN municipal_facility_source_links l ON l.id = pg_temp.uuid_of('link', n % 3000);

INSERT INTO municipal_roadside_segments (id, display_name, district, neighborhood, geometry_kind, latitude, longitude, created_at, updated_at)
SELECT pg_temp.uuid_of('segment', n), pg_temp.name_of(n), pg_temp.name_of(n + 11), pg_temp.name_of(n + 23),
       CASE WHEN n % 5 = 0 THEN 'STREET_NAME_ONLY' ELSE 'POINT' END, CASE WHEN n % 5 <> 0 THEN pg_temp.lat_of(n) END,
       CASE WHEN n % 5 <> 0 THEN pg_temp.lon_of(n) END, '2026-10-01Z', '2026-12-20Z'
  FROM generate_series(0, 999) s(n);

INSERT INTO municipal_roadside_source_links (id, segment_id, source_id, external_id, raw_record_hash, first_seen_at, last_seen_at, created_at, updated_at)
SELECT pg_temp.uuid_of('segment-link', n), pg_temp.uuid_of('segment', n), (SELECT id FROM source WHERE source.n = s.n % source.total),
       pg_temp.name_of(n) || '#' || n, md5('segment-hash-' || n), '2026-10-01Z', '2026-12-20Z', '2026-10-01Z', '2026-12-20Z'
  FROM generate_series(0, 999) s(n);

INSERT INTO municipal_tariff_plans (id, source_id, external_id, plan_name, original_text, created_at, updated_at)
SELECT pg_temp.uuid_of('tariff', n), (SELECT id FROM source WHERE source.n = t.n % source.total), pg_temp.name_of(n), pg_temp.name_of(n + 5),
       'İlk saat ücretsiz, sonrası ₺' || n, '2026-10-01Z', '2026-12-20Z'
  FROM generate_series(0, 199) t(n);

INSERT INTO parking_spots (id, owner_user_id, latitude, longitude, address_text, description, suitable_vehicle_types, parking_context,
                           legal_status, status, expires_at, created_at, updated_at, moderation_deadline_at)
SELECT pg_temp.uuid_of('spot', n), pg_temp.uuid_of('user', n % 400), pg_temp.lat_of(n), pg_temp.lon_of(n), pg_temp.name_of(n),
       pg_temp.name_of(n + 3) || ' önü, köşede', 'SEDAN', 'STREET_PARKING', 'LEGAL', 'PENDING_VALIDATION', NULL,
       timestamptz '2026-12-01 00:00Z' + n * interval '7 minutes', timestamptz '2026-12-01 00:00Z' + n * interval '7 minutes', timestamptz '2026-12-01 00:30Z' + n * interval '7 minutes'
  FROM generate_series(0, 1999) s(n);

INSERT INTO parking_spot_verifications (id, spot_id, verifier_user_id, result, created_at)
SELECT pg_temp.uuid_of('verification', n), pg_temp.uuid_of('spot', n), pg_temp.uuid_of('user', 400 + n % 100), 'STILL_AVAILABLE', '2026-12-20Z'
  FROM generate_series(0, 999) v(n);

INSERT INTO parking_spot_status_history (id, spot_id, new_status, reason, created_at)
SELECT pg_temp.uuid_of('history', n), pg_temp.uuid_of('spot', n), 'PENDING_VALIDATION', 'Gönderildi', '2026-12-20Z'
  FROM generate_series(0, 1999) h(n);

INSERT INTO parking_sessions (id, user_id, status, parking_source, started_at, ended_at, latitude, longitude, created_at, updated_at)
SELECT pg_temp.uuid_of('session', n), pg_temp.uuid_of('user', n % 500), CASE WHEN n < 100 THEN 'ACTIVE' ELSE 'COMPLETED' END, 'MANUAL',
       timestamptz '2026-12-10 06:00Z' + n * interval '4 minutes', CASE WHEN n >= 100 THEN timestamptz '2026-12-10 07:00Z' + n * interval '4 minutes' END,
       pg_temp.lat_of(n), pg_temp.lon_of(n), timestamptz '2026-12-10 06:00Z' + n * interval '4 minutes', timestamptz '2026-12-10 07:00Z' + n * interval '4 minutes'
  FROM generate_series(0, 1499) s(n);

INSERT INTO parking_spot_search_logs (id, searcher_user_id, latitude, longitude, radius_meters, result_count, created_at)
SELECT pg_temp.uuid_of('search', n), pg_temp.uuid_of('user', n % 500), pg_temp.lat_of(n), pg_temp.lon_of(n), 500 + n % 2500, n % 40, '2026-12-20Z'
  FROM generate_series(0, 2999) s(n);

INSERT INTO idempotency_records (id, user_id, http_method, operation_path, idempotency_key, request_fingerprint, status, response_status, response_body, created_at, expires_at)
SELECT pg_temp.uuid_of('idempotency', n), pg_temp.uuid_of('user', n % 500), 'POST', '/api/parking/spots', pg_temp.name_of(n) || '-' || n,
       md5('fingerprint-' || n), 'COMPLETED', 201, '{"ad":"' || pg_temp.name_of(n) || '"}', '2026-12-20Z', '2026-12-27Z'
  FROM generate_series(0, 1999) i(n);

INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, occurred_at, published)
SELECT pg_temp.uuid_of('event', n), 'ParkingSpot', pg_temp.uuid_of('spot', n % 2000), 'ParkingSpotCreated', '{"adres":"' || pg_temp.name_of(n) || '"}',
       timestamptz '2026-12-20 00:00Z' + n * interval '1 minute', true
  FROM generate_series(0, 1999) e(n);
COMMIT;
ANALYZE;
