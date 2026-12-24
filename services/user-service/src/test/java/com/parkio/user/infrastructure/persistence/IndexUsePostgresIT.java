package com.parkio.user.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.user.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import java.util.Arrays;
import java.util.List;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Query;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Which index answers which statement, on synthetic tables in which reading everything is the wrong plan. The
 * tables are filled at V28, so the migrations after it run on a used database, as they do on a deploy.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class IndexUsePostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateFilledTables() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        jdbc = new JdbcTemplate(dataSource);
        migrateTo(dataSource, "28");
        jdbc.execute("""
                INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, occurred_at,
                                           published, dead_lettered, acknowledged_deadletter, acknowledged_at, created_at)
                SELECT gen_random_uuid(), 'Synthetic', gen_random_uuid(), 'IndexUse', '{}', now() - n * interval '20 seconds',
                       n > 30, n <= 20, n <= 10, CASE WHEN n <= 10 THEN now() END, now() - n * interval '20 seconds'
                FROM generate_series(1, 20000) n""");
        jdbc.execute("""
                INSERT INTO user_profiles (id, auth_user_id, display_name, status)
                SELECT md5('profile' || n)::uuid, md5('user' || n)::uuid, 'Synthetic ' || n, 'ACTIVE'
                FROM generate_series(1, 5000) n""");
        jdbc.execute("""
                INSERT INTO saved_places (id, user_profile_id, kind, label, latitude, longitude, source,
                                          created_at, updated_at)
                SELECT gen_random_uuid(), md5('profile' || (1 + n % 5000))::uuid, 'CUSTOM', 'Synthetic ' || n, 38.42, 27.14,
                       'MAP_PIN', now(), now() - n * interval '1 minute'
                FROM generate_series(1, 20000) n""");
        jdbc.execute("ANALYZE");
        migrateTo(dataSource, "latest");
    }

    @Test
    void everyOutboxQueryOfTheRelayAndTheGaugesReadsAnIndex() {
        List<String> queries = Arrays.stream(OutboxEventJpaRepository.class.getDeclaredMethods())
                .map(method -> method.getAnnotation(Query.class))
                .filter(query -> query != null && query.value().contains("outbox_events"))
                .map(query -> query.value().replace(":limit", "100"))
                .toList();

        assertThat(queries).hasSize(5).allSatisfy(query ->
                assertThat(plan(query)).as(query).doesNotContain("Seq Scan"));
        // The backlog count, as Hibernate derives it from the method's name.
        assertThat(plan("SELECT count(id) FROM outbox_events WHERE NOT published AND NOT dead_lettered"))
                .contains("idx_outbox_events_relayable");
        assertThat(plan("SELECT COUNT(*) FROM outbox_events WHERE dead_lettered = true AND acknowledged_deadletter = true"))
                .contains("idx_outbox_events_acknowledged_deadletter_age");
    }

    @Test
    void theIndexesNoQueryNeedsAreGoneAndThePlacesOfAUserAreReadByAnother() {
        assertThat(jdbc.queryForList("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'", String.class))
                .contains("idx_saved_places_user_updated")
                .doesNotContain("idx_outbox_events_unpublished", "idx_saved_places_user_profile_id");
        // The list of a user's places, their number, and the deletion of an account.
        for (String statement : List.of(
                "SELECT * FROM saved_places WHERE user_profile_id = md5('profile7')::uuid ORDER BY kind, updated_at DESC",
                "SELECT count(*) FROM saved_places WHERE user_profile_id = md5('profile7')::uuid AND kind = 'CUSTOM'",
                "DELETE FROM saved_places WHERE user_profile_id = md5('profile7')::uuid")) {
            assertThat(plan(statement)).as(statement)
                    .contains("idx_saved_places_user_updated")
                    .doesNotContain("Seq Scan");
        }
    }

    private static String plan(String statement) {
        return String.join("\n", jdbc.queryForList("EXPLAIN " + statement, String.class));
    }

    private static void migrateTo(DriverManagerDataSource dataSource, String version) {
        Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").target(version).load().migrate();
    }
}
