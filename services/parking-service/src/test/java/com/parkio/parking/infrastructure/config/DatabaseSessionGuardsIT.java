package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.testsupport.PostgisTestImages;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Every pooled connection starts with the session guards of application.yml: a 30 s lock wait limit
 * and a 120 s limit on a session idle inside a transaction, no statement limit. The operator can change
 * either or switch it off with 0. The last two tests show what a guard does when it fires.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class DatabaseSessionGuardsIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @Test
    void everyConnectionStartsWithTheDefaultGuards() throws Exception {
        try (HikariDataSource pool = pool(Map.of())) {
            JdbcTemplate jdbc = new JdbcTemplate(pool);
            assertThat(jdbc.queryForObject("SHOW lock_timeout", String.class)).isEqualTo("30s");
            assertThat(jdbc.queryForObject("SHOW idle_in_transaction_session_timeout", String.class))
                    .isEqualTo("2min");
            assertThat(jdbc.queryForObject("SHOW statement_timeout", String.class)).isEqualTo("0");
        }
    }

    @Test
    void zeroSwitchesAGuardOff() throws Exception {
        try (HikariDataSource pool = pool(Map.of(
                "PARKIO_PARKING_DB_LOCK_TIMEOUT", "0",
                "PARKIO_PARKING_DB_IDLE_IN_TRANSACTION_TIMEOUT", "0"))) {
            JdbcTemplate jdbc = new JdbcTemplate(pool);
            assertThat(jdbc.queryForObject("SHOW lock_timeout", String.class)).isEqualTo("0");
            assertThat(jdbc.queryForObject("SHOW idle_in_transaction_session_timeout", String.class))
                    .isEqualTo("0");
        }
    }

    @Test
    void aLockWaitPastTheLimitFailsWithLockNotAvailable() throws Exception {
        try (HikariDataSource pool = pool(Map.of("PARKIO_PARKING_DB_LOCK_TIMEOUT", "500ms"));
             Connection holder = pool.getConnection();
             Connection waiter = pool.getConnection()) {
            try (Statement ddl = holder.createStatement()) {
                ddl.execute("CREATE TABLE IF NOT EXISTS guard_probe (id int PRIMARY KEY)");
                ddl.execute("INSERT INTO guard_probe VALUES (1) ON CONFLICT DO NOTHING");
            }
            holder.setAutoCommit(false);
            try (Statement lock = holder.createStatement()) {
                lock.execute("SELECT * FROM guard_probe WHERE id = 1 FOR UPDATE");
            }

            assertThatThrownBy(() -> {
                try (Statement wait = waiter.createStatement()) {
                    wait.execute("UPDATE guard_probe SET id = 1 WHERE id = 1");
                }
            }).isInstanceOfSatisfying(SQLException.class, failure -> {
                assertThat(failure.getSQLState()).isEqualTo("55P03");
                assertThat(failure.getMessage()).contains("lock timeout");
            });
            holder.rollback();
        }
    }

    @Test
    void aSessionIdleInATransactionPastTheLimitIsEndedAndRolledBack() throws Exception {
        try (HikariDataSource pool = pool(Map.of("PARKIO_PARKING_DB_IDLE_IN_TRANSACTION_TIMEOUT", "300ms"));
             Connection idle = pool.getConnection()) {
            idle.setAutoCommit(false);
            try (Statement first = idle.createStatement()) {
                first.execute("SELECT 1");
            }
            Thread.sleep(1_500);

            assertThatThrownBy(() -> {
                try (Statement next = idle.createStatement()) {
                    next.execute("SELECT 1");
                }
            }).isInstanceOf(SQLException.class);
            assertThat(idle.isValid(1)).isFalse();
        }
    }

    /** A pool configured as the service configures it: application.yml with {@code environment} on top. */
    private static HikariDataSource pool(Map<String, Object> environment) {
        StandardEnvironment env = new StandardEnvironment();
        MutablePropertySources sources = env.getPropertySources();
        sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
        sources.addFirst(new SystemEnvironmentPropertySource("environment", environment));
        MainApplicationYaml.propertySources().forEach(sources::addLast);
        HikariConfig config = new HikariConfig();
        config.setJdbcUrl(POSTGRES.getJdbcUrl());
        config.setUsername(POSTGRES.getUsername());
        config.setPassword(POSTGRES.getPassword());
        config.setMaximumPoolSize(2);
        config.setConnectionInitSql(env.getRequiredProperty("spring.datasource.hikari.connection-init-sql"));
        return new HikariDataSource(config);
    }
}
