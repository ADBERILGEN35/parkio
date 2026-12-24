package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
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
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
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
    private static final String OPEN = "The waitlist is available now";

    private final HikariDataSource pool = new HikariDataSource();
    private final Database database = new Database(pool);
    private final Clock clock = mock();
    private Instant now = Instant.parse("2026-12-24T12:00:00Z");

    private final ApplicationContextRunner gateway = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(FlywayAutoConfiguration.class, JdbcTemplateAutoConfiguration.class))
            .withUserConfiguration(Waitlist.class)
            .withBean(DataSource.class, () -> database)
            .withBean(Clock.class, () -> clock)
            .withBean(MeterRegistry.class, SimpleMeterRegistry::new)
            .withPropertyValues("parkio.waitlist.hash-secret=" + KEY);

    @Configuration
    @EnableConfigurationProperties(WaitlistProperties.class)
    @Import({WaitlistAvailability.class, WaitlistKeyRetirementGuard.class, WaitlistHasher.class})
    static class Waitlist {
    }

    @BeforeEach
    void theClockGoes() {
        when(clock.instant()).thenAnswer(call -> now);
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
        WaitlistAvailability waitlist =
                new WaitlistAvailability(provider(guard), database, clock, new SimpleMeterRegistry());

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

    /** The first line about it is gone once the container's log has rolled over. */
    @Test
    void aReasonThatLastsIsLoggedAgainAfterThreeHours(CapturedOutput output) {
        database.away = "refused";
        gateway.run(context -> {
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            now = now.plus(Duration.ofHours(3)).minusSeconds(1);
            waitlist.tryAgain();
            assertThat(timesLogged(output)).as("not yet").isEqualTo(1);

            now = now.plusSeconds(1);
            waitlist.tryAgain();
            waitlist.tryAgain();
            assertThat(timesLogged(output)).as("once more").isEqualTo(2);
        });
    }

    /** What the pool says of a silent database: how long it has waited, or the driver's last failure. */
    @Test
    void reasonsThatTakeTurnsAreNotLoggedAtEveryTry(CapturedOutput output) {
        gateway.run(context -> {
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            for (String reason : List.of("request timed out after 2001ms", "Read timed out",
                    "request timed out after 2014ms", "Read timed out")) {
                database.away = reason;
                waitlist.tryAgain();
            }
        });
        assertThat(timesLogged(output)).isEqualTo(2);
    }

    /** Requests go on trying it meanwhile, so that the first one after its return is served. */
    @Test
    void aDatabaseThatIsLostLaterIsShownUntilItAnswersAgain(CapturedOutput output) {
        gateway.run(context -> {
            WaitlistAvailability waitlist = context.getBean(WaitlistAvailability.class);
            MeterRegistry meters = context.getBean(MeterRegistry.class);
            waitlist.tryAgain();
            assertThat(gauge(meters)).isEqualTo(1);
            assertThat(output).doesNotContain(CLOSED, OPEN);

            database.away = "refused";
            waitlist.tryAgain();
            assertThat(gauge(meters)).as("lost").isZero();
            assertThat(timesLogged(output)).as("lost").isEqualTo(1);
            assertThat(waitlist.isAvailable()).as("for the next request").isTrue();

            database.away = null;
            waitlist.tryAgain();
            waitlist.tryAgain();
            assertThat(gauge(meters)).as("back").isEqualTo(1);
            assertThat(output).containsOnlyOnce(OPEN);

            database.away = "refused";
            waitlist.tryAgain();
            assertThat(gauge(meters)).as("lost again").isZero();
            assertThat(timesLogged(output)).as("lost again").isEqualTo(2);
        });
    }

    /** Prometheus reads it every 15 seconds, and a silent database would keep every question waiting. */
    @Test
    void theGaugeAsksTheDatabaseNothing() {
        gateway.run(context -> {
            int asked = database.asked;
            assertThat(gauge(context.getBean(MeterRegistry.class))).isEqualTo(1);
            assertThat(database.asked).isEqualTo(asked);
        });
    }

    @Test
    void nobodyInTheQueueIsMailedWhileItIsClosed() {
        WaitlistApplicationService service = mock();
        WaitlistInterestRepository interests = mock();

        new WaitlistConfirmationQueueJob(
                new WaitlistAvailability(provider(mock()), database, clock, new SimpleMeterRegistry()),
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
        private int asked;

        private Database(HikariDataSource pool) {
            super(pool);
            pool.setJdbcUrl("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE");
        }

        @Override
        public Connection getConnection() throws SQLException {
            asked++;
            if (away != null) {
                throw new SQLException(away);
            }
            return super.getConnection();
        }
    }
}
