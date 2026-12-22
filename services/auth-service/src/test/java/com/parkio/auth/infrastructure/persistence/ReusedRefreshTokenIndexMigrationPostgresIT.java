package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.flywaydb.core.api.output.MigrateResult;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * V36 on PostgreSQL: the security page's count of reused refresh tokens reads the small partial index instead of
 * the table; the second index on token_hash is gone while the unique one stays; an index an operator built before
 * the deploy is kept, and one that cannot serve is refused.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ReusedRefreshTokenIndexMigrationPostgresIT {

    private static final String REUSED_INDEX = "idx_refresh_tokens_reused";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    private static JdbcTemplate admin;

    @BeforeAll
    static void connect() {
        admin = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
    }

    @Test
    void theReuseCountReadsTheIndexAndTheHashKeepsItsUniqueOne() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV35("reused_tokens_populated"));
        database.update("""
                INSERT INTO auth_users (id, email, password_hash, status, created_at)
                VALUES ('11111111-1111-1111-1111-111111111111', 'index@example.test', 'synthetic', 'ACTIVE', now())""");
        database.update("""
                INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked, created_at, token_family_id,
                                            family_started_at, reused_detected)
                SELECT gen_random_uuid(), '11111111-1111-1111-1111-111111111111', 'synthetic-' || n,
                       now() + interval '30 days', false, now(), gen_random_uuid(), now(), n % 1000 = 0
                FROM generate_series(1, 20000) AS n""");

        MigrateResult result = migrateTo36(database);
        database.execute("VACUUM ANALYZE refresh_tokens");

        assertThat(result.success).isTrue();
        assertThat(result.migrationsExecuted).isEqualTo(1);
        // The statement of RefreshTokenJpaRepository.countByReusedDetectedTrue.
        String count = "SELECT count(id) FROM refresh_tokens WHERE reused_detected = true";
        assertThat(database.queryForObject(count, Long.class)).isEqualTo(20);
        assertThat(String.join("\n", database.queryForList("EXPLAIN " + count, String.class))).contains(REUSED_INDEX);
        assertThat(database.queryForList(
                "SELECT indexname FROM pg_indexes WHERE tablename = 'refresh_tokens' AND indexdef LIKE '%(token_hash)%'",
                String.class)).containsExactly("uq_refresh_tokens_token_hash");
    }

    /** The header's operator path: the same index built CONCURRENTLY before the deploy stays, not built again. */
    @Test
    void anIndexCreatedConcurrentlyBeforeTheDeployIsKept() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV35("reused_tokens_concurrently"));
        database.execute("CREATE INDEX CONCURRENTLY " + REUSED_INDEX + " ON refresh_tokens (id) WHERE reused_detected");
        List<Long> before = indexOid(database);

        assertThat(migrateTo36(database).success).isTrue();
        assertThat(indexOid(database)).isEqualTo(before);
    }

    @Test
    void anIndexDefinedOtherwiseStopsTheMigration() {
        JdbcTemplate database = new JdbcTemplate(databaseAtV35("reused_tokens_other_index"));
        database.execute("CREATE INDEX " + REUSED_INDEX + " ON refresh_tokens (id)");

        assertThatThrownBy(() -> migrateTo36(database))
                .isInstanceOf(FlywayException.class)
                .hasMessageContaining(REUSED_INDEX + " is not a valid btree index on refresh_tokens (id) WHERE reused_detected");
    }

    private static List<Long> indexOid(JdbcTemplate database) {
        return database.queryForList("SELECT to_regclass(?)::oid::bigint", Long.class, REUSED_INDEX);
    }

    /** A new database in the container, migrated to V35, the version before. */
    private static DriverManagerDataSource databaseAtV35(String name) {
        admin.execute("CREATE DATABASE " + name);
        DriverManagerDataSource database = new DriverManagerDataSource(
                "jdbc:postgresql://" + POSTGRES.getHost() + ":" + POSTGRES.getMappedPort(5432) + "/" + name,
                POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(database).locations("classpath:db/migration").target("35").load().migrate();
        return database;
    }

    /** V36 only, so the assertions stay true when later migrations arrive. */
    private static MigrateResult migrateTo36(JdbcTemplate database) {
        return Flyway.configure().dataSource(database.getDataSource()).locations("classpath:db/migration")
                .target("36").load().migrate();
    }
}
