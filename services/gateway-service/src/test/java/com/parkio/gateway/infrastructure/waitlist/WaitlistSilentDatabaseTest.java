package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Duration;
import java.util.Collections;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.flyway.autoconfigure.FlywayAutoConfiguration;
import org.springframework.boot.jdbc.autoconfigure.DataSourceAutoConfiguration;
import org.springframework.boot.jdbc.autoconfigure.JdbcTemplateAutoConfiguration;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/**
 * The pool as application.yml sets it up, and a database that takes the connections and stays silent, as when its disk
 * hangs.
 */
class WaitlistSilentDatabaseTest {

    private final ServerSocket silent = new ServerSocket(0, 50, InetAddress.getLoopbackAddress());
    private final ExecutorService questions = Executors.newFixedThreadPool(20);

    private final ApplicationContextRunner gateway = new ApplicationContextRunner()
            .withInitializer(new ConfigDataApplicationContextInitializer())
            .withConfiguration(AutoConfigurations.of(DataSourceAutoConfiguration.class, FlywayAutoConfiguration.class,
                    JdbcTemplateAutoConfiguration.class))
            .withUserConfiguration(WaitlistAvailabilityTest.Waitlist.class)
            .withBean(MeterRegistry.class, SimpleMeterRegistry::new)
            .withBean(Clock.class, Clock::systemUTC)
            .withPropertyValues("spring.profiles.active=test",
                    "spring.datasource.driver-class-name=org.postgresql.Driver",
                    "spring.datasource.url=jdbc:postgresql://127.0.0.1:" + silent.getLocalPort()
                            + "/parkio_gateway?sslmode=disable");

    WaitlistSilentDatabaseTest() throws IOException {
    }

    @AfterEach
    void close() throws IOException {
        questions.shutdownNow();
        silent.close();
    }

    /** Every question for the complete health asks for a connection and holds a thread, and anybody can ask. */
    @Test
    void neitherTheStartNorManyHealthQuestionsWaitForEachOther() {
        assertTimeoutPreemptively(Duration.ofSeconds(25), () -> gateway.run(context -> {
            assertThat(context.getBean(WaitlistAvailability.class).isAvailable()).isFalse();
            DataSource database = context.getBean(DataSource.class);
            Callable<Throwable> question = () -> catchThrowable(database::getConnection);
            for (Future<Throwable> answer : questions.invokeAll(Collections.nCopies(20, question))) {
                assertThat(answer.get()).isInstanceOf(SQLException.class);
            }
        }));
    }

    /** The old connection may stay silent for ever, although the database answers new ones again. */
    @Test
    void thePoolLeavesASilentConnectionForANewOne() throws IOException {
        silent.setSoTimeout(10_000);
        gateway.withPropertyValues("spring.datasource.hikari.data-source-properties.socketTimeout=1").run(context -> {
            try (Socket first = silent.accept(); Socket second = silent.accept()) {
                assertThat(second.getPort()).isNotEqualTo(first.getPort());
            }
        });
    }
}
