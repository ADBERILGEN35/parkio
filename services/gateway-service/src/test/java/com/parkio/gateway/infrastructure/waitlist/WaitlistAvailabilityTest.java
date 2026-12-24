package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistApplicationService;
import com.parkio.gateway.application.waitlist.WaitlistHasher;
import com.parkio.gateway.application.waitlist.WaitlistInterestRepository;
import com.parkio.gateway.application.waitlist.WaitlistKeyRetirementGuard;
import com.parkio.gateway.application.waitlist.WaitlistProperties;
import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration;
import org.springframework.boot.jdbc.autoconfigure.JdbcTemplateAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DelegatingDataSource;

/** The waitlist opens when its database is migrated and holds digests of the current key. */
@ExtendWith(OutputCaptureExtension.class)
class WaitlistAvailabilityTest {

    private static final String KEY = "current-waitlist-hash-secret-0123456789";
    private static final String FORMER_KEY = "former-waitlist-hash-secret-0123456789";
    private static final String CLOSED = "The waitlist is not available";

    private final HikariDataSource pool = new HikariDataSource();
    private final Database database = new Database(pool);

    private final ApplicationContextRunner gateway = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(FlywayAutoConfiguration.class, JdbcTemplateAutoConfiguration.class))
            .withUserConfiguration(Waitlist.class)
            .withBean(DataSource.class, () -> database)
            .withBean(MeterRegistry.class, SimpleMeterRegistry::new)
            .withPropertyValues("parkio.waitlist.hash-secret=" + KEY);

    @Configuration
    @EnableConfigurationProperties(WaitlistProperties.class)
    @Import({WaitlistAvailability.class, WaitlistKeyRetirementGuard.class, WaitlistHasher.class})
    static class Waitlist {
    }

    @AfterEach
    void closePool() {
        pool.close();
    }

    @Test
    void aMigratedDatabaseOpensItAtTheStart() {
        gateway.run(context -> {
            assertThat(context.getBean(WaitlistAvailability.class).isAvailable()).isTrue();
            assertThat(gauge(context.getBean(MeterRegistry.class))).isEqualTo(1);
        });
    }

    @Test
    void itOpensWhenItsDatabaseComesLater() {
        database.away = "refused";
        gateway.run(context -> {
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            waitlist.tryAgain();
            assertThat(waitlist.isAvailable()).isFalse();
            assertThat(gauge(context.getBean(MeterRegistry.class))).isZero();

            database.away = null;
            waitlist.tryAgain();

            assertThat(waitlist.isAvailable()).isTrue();
            assertThat(gauge(context.getBean(MeterRegistry.class))).isEqualTo(1);
            assertThat(context.getBean(JdbcTemplate.class)
                    .queryForObject("SELECT COUNT(*) FROM waitlist_interest", Integer.class)).as("migrated").isZero();
        });
    }

    /** It takes the connection and stays silent, as when its disk hangs. Without the limit the driver waits for ever. */
    @Test
    void aDatabaseThatNeverAnswersDoesNotHoldTheStart() throws IOException {
        try (ServerSocket silent = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())) {
            pool.setJdbcUrl("jdbc:postgresql://127.0.0.1:" + silent.getLocalPort() + "/parkio_gateway");
            pool.addDataSourceProperty("socketTimeout", "1");

            assertTimeoutPreemptively(Duration.ofSeconds(30), () -> gateway.run(context ->
                    assertThat(context.getBean(WaitlistAvailability.class).isAvailable()).isFalse()));
        }
    }

    /** The guard alone would let the waitlist open on the tables of the release before. */
    @Test
    void aMigrationThatFailsKeepsItClosedUntilItGoesThrough(@TempDir Path nextRelease) throws IOException {
        Files.writeString(nextRelease.resolve("V999__next_release.sql"), "INSERT INTO not_there_yet VALUES (1);");
        gateway.withPropertyValues("spring.flyway.locations=classpath:db/migration,filesystem:" + nextRelease)
                .run(context -> {
                    WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
                    assertThat(waitlist.isAvailable()).isFalse();
                    waitlist.tryAgain();
                    assertThat(waitlist.isAvailable()).isFalse();

                    JdbcTemplate jdbc = context.getBean(JdbcTemplate.class);
                    jdbc.execute("CREATE TABLE not_there_yet (id INT)");
                    // H2 keeps the row of a failed migration, PostgreSQL rolls it back.
                    jdbc.update("DELETE FROM flyway_schema_history WHERE NOT success");
                    waitlist.tryAgain();
                    assertThat(waitlist.isAvailable()).isTrue();
                });
    }

    @Test
    void aKeyThatDoesNotFitRefusesTheStart() {
        signUpWithTheFormerKey();

        gateway.run(context -> assertThat(context).getFailure().isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("hash-secret-previous is required"));
    }

    @Test
    void aSettingThatIsMissingRefusesTheStartWithoutTheDatabaseToo() {
        database.away = "refused";

        gateway.withPropertyValues("parkio.waitlist.hash-secret-previous=" + FORMER_KEY)
                .run(context -> assertThat(context).getFailure()
                        .rootCause().isInstanceOf(IllegalStateException.class)
                        .hasMessageContaining("hash-token-secret is required"));
    }

    @Test
    void aKeyThatDoesNotFitKeepsItClosedWhenTheDatabaseComesLater(CapturedOutput output) {
        signUpWithTheFormerKey();
        database.away = "refused";

        gateway.run(context -> {
            assertThat(context).hasNotFailed();
            database.away = null;
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            waitlist.tryAgain();
            waitlist.tryAgain();
            assertThat(waitlist.isAvailable()).isFalse();
        });
        assertThat(output).containsOnlyOnce("IllegalStateException: parkio.waitlist.hash-secret-previous is required");
    }

    @Test
    void aDatabaseThatGoesAwayBeforeTheKeysAreCheckedDoesNotRefuseTheStart() {
        WaitlistKeyRetirementGuard guard = mock();
        doThrow(new CannotGetJdbcConnectionException("away")).doNothing().when(guard).assertEmailKeyRetirementSafe();
        WaitlistAvailability waitlist = new WaitlistAvailability(provider(guard), new SimpleMeterRegistry());

        waitlist.afterSingletonsInstantiated();
        assertThat(waitlist.isAvailable()).isFalse();
        waitlist.tryAgain();
        assertThat(waitlist.isAvailable()).isTrue();

        waitlist.tryAgain();
        verify(guard, times(2)).assertEmailKeyRetirementSafe();
    }

    @Test
    void everyReasonIsLoggedOnce(CapturedOutput output) {
        database.away = "refused";
        gateway.run(context -> {
            assertThat(timesLogged(output)).as("at the start").isEqualTo(1);
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            waitlist.tryAgain();
            assertThat(timesLogged(output)).as("the same reason").isEqualTo(1);

            database.away = "wrong password";
            waitlist.tryAgain();
            waitlist.tryAgain();
            assertThat(timesLogged(output)).as("another reason").isEqualTo(2);
        });
    }

    @Test
    void nobodyInTheQueueIsMailedWhileItIsClosed() {
        WaitlistApplicationService service = mock();
        WaitlistInterestRepository interests = mock();

        new WaitlistConfirmationQueueJob(
                new WaitlistAvailability(provider(mock()), new SimpleMeterRegistry()),
                service, interests, new SimpleMeterRegistry()).sendQueuedConfirmations();

        verifyNoInteractions(service, interests);
    }

    private void signUpWithTheFormerKey() {
        gateway.run(context -> {
            WaitlistProperties former = new WaitlistProperties();
            former.setHashSecret(FORMER_KEY);
            context.getBean(JdbcTemplate.class).update("""
                    INSERT INTO waitlist_interest (id, email, email_hash, consent_timestamp, source, ip_hash, created_at)
                    VALUES (?, 'someone@example.test', ?, CURRENT_TIMESTAMP, 'parkio.dev-landing', 'x', CURRENT_TIMESTAMP)
                    """, UUID.randomUUID(), new WaitlistHasher(former).hash("someone@example.test"));
        });
    }

    private static int timesLogged(CapturedOutput output) {
        return output.getOut().split(CLOSED, -1).length - 1;
    }

    private static double gauge(MeterRegistry meters) {
        return meters.get("parkio.waitlist.available").gauge().value();
    }

    private static ObjectProvider<WaitlistKeyRetirementGuard> provider(WaitlistKeyRetirementGuard guard) {
        ObjectProvider<WaitlistKeyRetirementGuard> provider = mock();
        when(provider.getObject()).thenReturn(guard);
        return provider;
    }

    /** An empty database of its own for each test, which can be away. */
    private static final class Database extends DelegatingDataSource {

        private String away;

        private Database(HikariDataSource pool) {
            super(pool);
            pool.setJdbcUrl("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE");
        }

        @Override
        public Connection getConnection() throws SQLException {
            if (away != null) {
                throw new SQLException(away);
            }
            return super.getConnection();
        }
    }
}
