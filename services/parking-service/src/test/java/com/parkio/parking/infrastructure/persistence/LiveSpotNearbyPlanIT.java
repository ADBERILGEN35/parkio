package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Query;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * The nearby search on a table that keeps every expired spot: 200,000 expired spots within about 5 km
 * of a city centre and 30 live ones about 33 km out, searched from the centre with the widest radius
 * (50 km) and a page larger than the live spots. A nearest-first walk of an index over every spot visits
 * every expired spot before the first live one and cannot stop early; on the live-spot index it visits
 * the live spots only. V67 dropped the index over every spot; the comparison builds it for itself.
 *
 * <p>The search's own SQL is read from the repository. With the planner held to nearest-first index
 * walks, it walks the live-spot index for both forms of the search (the SUSPICIOUS arm on and off) and
 * for a generic prepared plan: each form's status filter implies the index predicate. Which plan the
 * planner picks unconstrained depends on the production statistics; that check needs production
 * access ({@code EXPLAIN (ANALYZE, BUFFERS)} of the search, written down in the pull request). The
 * unconstrained plans of this data are printed for comparison, and must return the same spots.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class LiveSpotNearbyPlanIT {

    private static final int EXPIRED_SPOTS = 200_000;
    private static final double LAT = 38.42;
    private static final double LNG = 27.14;
    private static final int RADIUS_METERS = 50_000;
    private static final int PAGE = 50;
    private static final String LIVE_INDEX = "idx_parking_spots_location_live";
    private static final Pattern BUFFERS = Pattern.compile("Buffers: shared(?: hit=(\\d+))?(?: read=(\\d+))?");

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @BeforeAll
    static void seed() throws Exception {
        Flyway.configure()
                .dataSource(POSTGIS.getJdbcUrl(), POSTGIS.getUsername(), POSTGIS.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        try (Connection db = connect(); Statement st = db.createStatement()) {
            // A 400 x 500 grid of expired spots, about 22 m apart, around the centre.
            st.execute("""
                    INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude,
                        suitable_vehicle_types, parking_context, legal_status, status, expires_at,
                        activated_at, moderation_deadline_at)
                    SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                           %s + ((g %% 400) - 200) * 0.0002, %s + ((g / 400) - 250) * 0.00025,
                           'CAR', 'STREET', 'LEGAL', 'EXPIRED', now() - interval '1 day',
                           now() - interval '2 days', now() - interval '2 days'
                    FROM generate_series(0, %d - 1) AS g
                    """.formatted(LAT, LNG, EXPIRED_SPOTS));
            // 30 live spots on a ring 33 to 35 km out: 15 ACTIVE, 10 VERIFIED, 5 SUSPICIOUS that are listed.
            // The ring widens with g. On a plain ring mirrored spots are equally far, and the search orders by
            // distance alone, so the plan would decide their order.
            st.execute("""
                    INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude,
                        suitable_vehicle_types, parking_context, legal_status, status, confidence_score,
                        filled_report_count, expires_at, activated_at, moderation_deadline_at)
                    SELECT gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
                           %s + 0.3 * (1 + g * 0.002) * sin(g * 2 * pi() / 30),
                           %s + 0.38 * (1 + g * 0.002) * cos(g * 2 * pi() / 30),
                           'CAR', 'STREET', 'LEGAL',
                           CASE WHEN g < 15 THEN 'ACTIVE' WHEN g < 25 THEN 'VERIFIED' ELSE 'SUSPICIOUS' END,
                           0.5, 0, now() + interval '1 hour', now(), now()
                    FROM generate_series(0, 29) AS g
                    """.formatted(LAT, LNG));
            st.execute("ANALYZE parking_spots");
        }
    }

    @Test
    void bothFormsOfTheSearchWalkTheLiveIndexAndReadAFractionOfTheBuffers() throws Exception {
        for (boolean suspiciousListed : List.of(true, false)) {
            String sql = nearbySql(suspiciousListed);
            try (Connection db = connect()) {
                nearestFirstWalksOnly(db);
                List<String> plan = explain(db, sql);
                assertThat(String.join("\n", plan)).as("plan, suspiciousListed=%s", suspiciousListed)
                        .contains("Index Scan using " + LIVE_INDEX);
                List<String> found = ids(db, sql);
                assertThat(found).hasSize(suspiciousListed ? 30 : 25);

                db.setAutoCommit(false);
                try (Statement st = db.createStatement()) {
                    st.execute("DROP INDEX " + LIVE_INDEX);
                    st.execute("CREATE INDEX idx_parking_spots_location ON parking_spots USING GIST (location)");
                    List<String> fullIndexWalk = explain(db, sql);
                    assertThat(String.join("\n", fullIndexWalk)).contains("Index Scan using idx_parking_spots_location");
                    assertThat(ids(db, sql)).containsExactlyElementsOf(found);
                    long live = buffers(plan);
                    long full = buffers(fullIndexWalk);
                    assertThat(live)
                            .as("buffers on the live index (%d) against the full index (%d)", live, full)
                            .isLessThan(full / 10);
                } finally {
                    db.rollback();
                }
            }
        }
    }

    /** The number of spots nearby asks for live spots too; so few are found by their status and end as cheaply. */
    @Test
    void theCountOfSpotsNearbyReadsNoneOfTheExpiredOnes() throws Exception {
        for (boolean suspiciousListed : List.of(true, false)) {
            try (Connection db = connect()) {
                String sql = withValues(repositorySql("countNearbyVisible"), suspiciousListed);
                // The first statement of a session also reads the catalog for PostGIS: 100 to 200 pages, by its version.
                // After that the count reads 8 pages. Reading the expired spots would take about 6,000.
                explain(db, sql);
                List<String> plan = explain(db, sql);
                assertThat(String.join("\n", plan)).as("plan, suspiciousListed=%s", suspiciousListed)
                        .containsPattern(LIVE_INDEX + "|idx_parking_spots_status_expires").doesNotContain("Seq Scan");
                assertThat(buffers(plan)).as("buffers of the count").isLessThan(50);
            }
        }
    }

    @Test
    void aGenericPreparedPlanAlsoWalksTheLiveIndex() throws Exception {
        String sql = repositorySql("findNearby")
                .replace(":lng", "$1").replace(":lat", "$2").replace(":radiusMeters", "$3")
                .replace(":resultLimit", "$4").replace(":suspiciousListed", "$5");
        try (Connection db = connect(); Statement st = db.createStatement()) {
            nearestFirstWalksOnly(db);
            st.execute("SET plan_cache_mode = force_generic_plan");
            st.execute("PREPARE nearby(double precision, double precision, double precision, int, boolean) AS "
                    + sql);
            List<String> plan = new ArrayList<>();
            try (ResultSet rs = st.executeQuery("EXPLAIN EXECUTE nearby(%s, %s, %d, %d, true)"
                    .formatted(LNG, LAT, RADIUS_METERS, PAGE))) {
                while (rs.next()) {
                    plan.add(rs.getString(1));
                }
            }
            assertThat(String.join("\n", plan)).contains("Index Scan using " + LIVE_INDEX);
        }
    }

    @Test
    void theUnconstrainedPlanReturnsTheSameSpotsWithAndWithoutTheLiveIndex() throws Exception {
        for (boolean suspiciousListed : List.of(true, false)) {
            String sql = nearbySql(suspiciousListed);
            try (Connection db = connect()) {
                List<String> plan = explain(db, sql);
                List<String> found = ids(db, sql);
                db.setAutoCommit(false);
                try (Statement st = db.createStatement()) {
                    st.execute("DROP INDEX " + LIVE_INDEX);
                    List<String> without = explain(db, sql);
                    assertThat(ids(db, sql)).containsExactlyElementsOf(found);
                    System.out.printf("nearby plan, suspiciousListed=%s, with the live index (%d buffers):%n%s%n"
                                    + "without it (%d buffers):%n%s%n",
                            suspiciousListed, buffers(plan), String.join("\n", plan),
                            buffers(without), String.join("\n", without));
                } finally {
                    db.rollback();
                }
            }
        }
    }

    /** Leaves the planner only nearest-first index walks, so the test shows which index it walks. */
    private static void nearestFirstWalksOnly(Connection db) throws Exception {
        try (Statement st = db.createStatement()) {
            st.execute("SET enable_seqscan = off");
            st.execute("SET enable_bitmapscan = off");
            st.execute("SET enable_sort = off");
        }
    }

    private static String repositorySql(String method) {
        return Arrays.stream(ParkingSpotJpaRepository.class.getMethods())
                .filter(candidate -> candidate.getName().equals(method)).findFirst().orElseThrow()
                .getAnnotation(Query.class)
                .value();
    }

    private static String nearbySql(boolean suspiciousListed) {
        return withValues(repositorySql("findNearby"), suspiciousListed);
    }

    private static String withValues(String sql, boolean suspiciousListed) {
        return sql
                .replace(":lng", Double.toString(LNG))
                .replace(":lat", Double.toString(LAT))
                .replace(":radiusMeters", Integer.toString(RADIUS_METERS))
                .replace(":resultLimit", Integer.toString(PAGE))
                .replace(":suspiciousListed", Boolean.toString(suspiciousListed));
    }

    private static List<String> explain(Connection db, String sql) throws Exception {
        List<String> plan = new ArrayList<>();
        try (Statement st = db.createStatement();
             ResultSet rs = st.executeQuery("EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) " + sql)) {
            while (rs.next()) {
                plan.add(rs.getString(1));
            }
        }
        return plan;
    }

    private static List<String> ids(Connection db, String sql) throws Exception {
        List<String> ids = new ArrayList<>();
        try (Statement st = db.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            while (rs.next()) {
                ids.add(rs.getString("id"));
            }
        }
        return ids;
    }

    /** Shared buffers (hit and read) of the plan's top node, which include its children's. */
    private static long buffers(List<String> plan) {
        for (String line : plan) {
            Matcher matcher = BUFFERS.matcher(line);
            if (matcher.find()) {
                long hit = matcher.group(1) == null ? 0 : Long.parseLong(matcher.group(1));
                long read = matcher.group(2) == null ? 0 : Long.parseLong(matcher.group(2));
                return hit + read;
            }
        }
        throw new AssertionError("no buffer counts in plan:\n" + String.join("\n", plan));
    }

    private static Connection connect() throws Exception {
        return DriverManager.getConnection(POSTGIS.getJdbcUrl(), POSTGIS.getUsername(), POSTGIS.getPassword());
    }
}
