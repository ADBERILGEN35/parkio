package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.testsupport.PostgisTestImages;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.MapPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Flyway runs on the service's pool, so its connections carry the idle-in-transaction guard. With
 * Flyway's default transactional advisory lock, the connection holding the lock sits idle in a
 * transaction while each migration runs on another one, and the guard ends it as soon as a migration
 * runs longer than the guard: the start fails, on every restart. application.yml takes a session lock
 * instead. The guard is shortened to 1 s here and the migration takes 3 s.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class FlywayLockIdleGuardIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    @Test
    void aMigrationLongerThanTheGuardCompletesWithTheApplicationSettings() throws Exception {
        String database = freshDatabase();

        runner(database, Map.of()).run(context -> assertThat(context).hasNotFailed());

        assertThat(appliedVersions(database)).isEqualTo("1:true,2:true");
    }

    @Test
    void flywaysDefaultTransactionalLockIsEndedByTheGuard() throws Exception {
        String database = freshDatabase();

        runner(database, Map.of("spring.flyway.postgresql.transactional-lock", "true"))
                .run(context -> {
                    assertThat(context).hasFailed();
                    assertThat(messages(context.getStartupFailure())).contains("idle-in-transaction");
                });
    }

    private static String messages(Throwable failure) {
        StringBuilder all = new StringBuilder();
        for (Throwable t = failure; t != null; t = t.getCause()) {
            all.append(t.getMessage()).append('\n');
        }
        return all.toString();
    }

    /** The service's Flyway settings from application.yml, on a pool with its init SQL and a 1 s guard. */
    private static ApplicationContextRunner runner(String database, Map<String, Object> overrides) {
        Map<String, Object> top = new HashMap<>(overrides);
        top.put("PARKIO_PARKING_DB_IDLE_IN_TRANSACTION_TIMEOUT", "1s");
        top.put("spring.flyway.locations", "classpath:db/flyway-guard-it");
        top.put("guard-it.url", jdbcUrl(database));
        return new ApplicationContextRunner()
                .withConfiguration(AutoConfigurations.of(FlywayAutoConfiguration.class))
                .withUserConfiguration(Pool.class)
                .withInitializer(context -> {
                    context.getEnvironment().getPropertySources().addFirst(new MapPropertySource("test", top));
                    MainApplicationYaml.propertySources()
                            .forEach(context.getEnvironment().getPropertySources()::addLast);
                });
    }

    @Configuration(proxyBeanMethods = false)
    static class Pool {

        @Bean(destroyMethod = "close")
        DataSource dataSource(Environment env) {
            HikariConfig config = new HikariConfig();
            config.setJdbcUrl(env.getRequiredProperty("guard-it.url"));
            config.setUsername(POSTGRES.getUsername());
            config.setPassword(POSTGRES.getPassword());
            config.setMaximumPoolSize(4);
            config.setConnectionInitSql(env.getRequiredProperty("spring.datasource.hikari.connection-init-sql"));
            return new HikariDataSource(config);
        }
    }

    private static String freshDatabase() throws Exception {
        String name = "flyway_guard_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        try (Connection admin = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement st = admin.createStatement()) {
            st.execute("CREATE DATABASE " + name);
        }
        return name;
    }

    private static String jdbcUrl(String database) {
        return "jdbc:postgresql://%s:%d/%s".formatted(POSTGRES.getHost(), POSTGRES.getMappedPort(5432), database);
    }

    private static String appliedVersions(String database) throws Exception {
        try (Connection db = DriverManager.getConnection(
                jdbcUrl(database), POSTGRES.getUsername(), POSTGRES.getPassword());
             Statement st = db.createStatement();
             ResultSet rs = st.executeQuery("""
                     SELECT string_agg(version || ':' || success, ',' ORDER BY installed_rank)
                     FROM flyway_schema_history WHERE version IS NOT NULL
                     """)) {
            rs.next();
            return rs.getString(1);
        }
    }
}
