package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.infrastructure.persistence.jpa.PasswordResetTokenJpaRepository;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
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
 * D-P22 (S1) on the real schema: the statement behind {@code recordUnchangedPasswordAnswer} counts at most three
 * answers per link, uses the link up with the third, counts rows an older image wrote (no count) from zero, and
 * lets only one of two concurrent submits take the last answer.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ResetLinkUnchangedAnswersPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_reset_answers_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static DriverManagerDataSource dataSource;
    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateSchema() {
        dataSource = new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(),
                POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void theThirdAnswerUsesTheLinkUpAndAnOlderImagesRowCountsFromZero() throws Exception {
        String link = insertLinkAsAnOlderImageWould();
        assertThat(jdbc.queryForObject("SELECT unchanged_password_answers FROM password_reset_tokens"
                + " WHERE token_hash = ?", Integer.class, link)).isZero();

        try (Connection connection = dataSource.getConnection()) {
            assertThat(record(connection, link)).isEqualTo(1);
            assertThat(record(connection, link)).isEqualTo(1);
            assertThat(consumed(link)).isFalse();
            assertThat(record(connection, link)).isEqualTo(1);
            assertThat(consumed(link)).isTrue();
            assertThat(record(connection, link)).isZero();
        }
        assertThat(jdbc.queryForObject("SELECT unchanged_password_answers FROM password_reset_tokens"
                + " WHERE token_hash = ?", Integer.class, link)).isEqualTo(3);
    }

    @Test
    void ofTwoConcurrentSubmitsOnlyOneGetsTheLastAnswer() throws Exception {
        String link = insertLinkAsAnOlderImageWould();
        try (Connection connection = dataSource.getConnection()) {
            record(connection, link);
            record(connection, link);
        }

        try (Connection first = dataSource.getConnection(); Connection second = dataSource.getConnection()) {
            first.setAutoCommit(false);
            second.setAutoCommit(false);
            int firstCount = record(first, link);
            // The second submit waits on the row lock the first one holds ...
            CompletableFuture<Integer> secondCount = CompletableFuture.supplyAsync(() -> {
                try {
                    int counted = record(second, link);
                    second.commit();
                    return counted;
                } catch (Exception ex) {
                    throw new IllegalStateException(ex);
                }
            });
            Thread.sleep(300);
            assertThat(secondCount).isNotDone();
            first.commit();
            // ... and once that commits it finds the link used up.
            assertThat(List.of(firstCount, secondCount.get(10, TimeUnit.SECONDS))).containsExactly(1, 0);
        }
        assertThat(consumed(link)).isTrue();
    }

    private static int record(Connection connection, String tokenHash) throws Exception {
        String sql = PasswordResetTokenJpaRepository.RECORD_UNCHANGED_PASSWORD_ANSWER
                .replace(":maxAnswers", "?")
                .replace(":tokenHash", "?")
                .replace(":now", "?");
        // Parameter order as the placeholders appear: maxAnswers, now, tokenHash, now, maxAnswers.
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            statement.setInt(1, 3);
            statement.setTimestamp(2, Timestamp.from(NOW));
            statement.setString(3, tokenHash);
            statement.setTimestamp(4, Timestamp.from(NOW));
            statement.setInt(5, 3);
            return statement.executeUpdate();
        }
    }

    private boolean consumed(String tokenHash) {
        return jdbc.queryForObject("SELECT consumed_at IS NOT NULL FROM password_reset_tokens WHERE token_hash = ?",
                Boolean.class, tokenHash);
    }

    /** The columns an older image writes: no answer count. */
    private String insertLinkAsAnOlderImageWould() {
        UUID user = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status, email_verified)"
                + " VALUES (?, ?, 'synthetic-hash', 'ACTIVE', true)", user, "answers-" + user + "@example.test");
        String tokenHash = "reset-hash-" + UUID.randomUUID();
        jdbc.update("INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at)"
                        + " VALUES (?, ?, ?, ?, ?)",
                UUID.randomUUID(), user, tokenHash, Timestamp.from(NOW.plus(Duration.ofMinutes(30))),
                Timestamp.from(NOW.minus(Duration.ofMinutes(5))));
        return tokenHash;
    }
}
