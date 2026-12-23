package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.ParkingMigrations;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** PC-3 / RC-2: V63 takes the ids of moderators erased earlier off the spots they rejected, V64 indexes the column. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ErasedModeratorRejectionsMigrationPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    private final JdbcTemplate jdbc = new JdbcTemplate(new DriverManagerDataSource(
            POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));

    @BeforeEach
    void emptyDatabase() {
        flyway("latest").clean();
    }

    @Test
    void onlyTheIdsOfErasedModeratorsAreCleared() {
        flyway("62").migrate();
        UUID erased = UUID.randomUUID();
        UUID active = UUID.randomUUID();
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, now())", erased);
        UUID theirs = rejectedSpot(erased);
        UUID other = rejectedSpot(active);
        UUID byNobody = rejectedSpot(null);
        Map<String, Object> before = spot(theirs);

        flyway("latest").migrate();

        assertThat(jdbc.queryForObject("SELECT version FROM flyway_schema_history WHERE success "
                + "ORDER BY installed_rank DESC LIMIT 1", String.class)).isEqualTo(ParkingMigrations.latestVersion());
        Map<String, Object> after = spot(theirs);
        assertThat(after.remove("rejected_by")).isNull();
        assertThat(after.remove("version")).isEqualTo(8L);
        before.remove("rejected_by");
        before.remove("version");
        assertThat(after).isEqualTo(before);
        assertThat(spot(other)).containsEntry("rejected_by", active).containsEntry("version", 7L);
        assertThat(spot(byNobody)).containsEntry("version", 7L);
    }

    /** Every erasure looks for the rejections of the person, nearly always without finding one. */
    @Test
    void anErasureFindsTheRejectionsThroughTheIndex() {
        flyway("latest").migrate();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, latitude, longitude, suitable_vehicle_types,
                    parking_context, legal_status, status, rejected_by, moderation_deadline_at)
                SELECT gen_random_uuid(), gen_random_uuid(), 38.42, 27.14, 'CAR', 'STREET', 'LEGAL', 'REJECTED',
                       CASE WHEN n % 20 = 0 THEN gen_random_uuid() END, now()
                FROM generate_series(1, 20000) AS n
                """);
        jdbc.execute("ANALYZE parking_spots");

        List<String> plan = jdbc.queryForList("EXPLAIN UPDATE parking_spots SET rejected_by = NULL, "
                + "version = version + 1 WHERE rejected_by = '" + UUID.randomUUID() + "'", String.class);

        assertThat(String.join("\n", plan)).contains("idx_parking_spots_rejected_by").doesNotContain("Seq Scan");
    }

    private UUID rejectedSpot(UUID moderator) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, suitable_vehicle_types,
                    parking_context, legal_status, status, moderation_deadline_at, version, rejection_reason_code,
                    rejection_reason_text, rejection_source, rejected_at, rejected_by)
                VALUES (?, ?, ?, 41.0, 29.0, 'CAR', 'STREET', 'LEGAL', 'REJECTED', now(), 7,
                    'MANUAL_MODERATOR_REJECTION', 'Blurred', 'MODERATOR', now(), ?)
                """, id, UUID.randomUUID(), UUID.randomUUID(), moderator);
        return id;
    }

    private Map<String, Object> spot(UUID id) {
        return jdbc.queryForMap("SELECT status, version, rejection_reason_code, rejection_reason_text, rejection_source, "
                + "rejected_at, rejected_by, updated_at FROM parking_spots WHERE id = ?", id);
    }

    private static Flyway flyway(String target) {
        return Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration").target(target).cleanDisabled(false).load();
    }
}
