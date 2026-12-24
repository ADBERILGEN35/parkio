package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.UserSuspendedReemissionService;
import com.parkio.auth.infrastructure.persistence.InboxEventRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.JdbcSuspendedAccounts;
import com.parkio.auth.infrastructure.persistence.OutboxEventAppenderAdapter;
import java.time.Clock;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Properties;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.AutoConfigurationPackage;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.web.server.WebServerFactory;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.MapPropertySource;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.scheduling.config.TaskManagementConfigUtils;

/**
 * The one-shot re-emission of {@code UserSuspended} (docs/operations/ADMIN-PANEL.md, "Re-sending
 * suspensions"), started by {@code main} when the {@value #PROFILE} profile is active
 * ({@code SPRING_PROFILES_ACTIVE} or {@code -Dspring.profiles.active}). It never starts the service: its
 * context holds the database, the outbox and inbox adapters and the command, and nothing else, so there is no
 * web server, no Kafka listener, no scheduler and no outbox relay (the running service publishes what it
 * appends). The run is refused if any of them exists anyway. It runs once and the process exits with
 * {@link #EXIT_DONE}, {@link #EXIT_FAILED}, {@link #EXIT_REFUSED} or {@link #EXIT_INCOMPLETE}.
 */
public final class UserSuspendedReemissionLaunch {

    public static final String PROFILE = "suspension-reemission";
    public static final int EXIT_DONE = 0;
    public static final int EXIT_FAILED = 1;
    public static final int EXIT_REFUSED = 2;
    public static final int EXIT_INCOMPLETE = 3;

    /** Set over any configuration: the command never migrates, listens or serves. */
    private static final Map<String, Object> FIXED = Map.of(
            "spring.main.web-application-type", "none",
            "spring.flyway.enabled", "false",
            "spring.kafka.listener.auto-startup", "false",
            "spring.main.banner-mode", "off");

    private UserSuspendedReemissionLaunch() {
    }

    /** Whether {@code main} must run the command instead of starting the service. */
    public static boolean applies(Map<String, String> env, Properties system) {
        return names(env.get("SPRING_PROFILES_ACTIVE")) || names(system.getProperty("spring.profiles.active"));
    }

    private static boolean names(String profiles) {
        return profiles != null && Arrays.stream(profiles.split(",")).map(String::trim).anyMatch(PROFILE::equals);
    }

    /** Runs the command once and returns the process exit code. */
    public static int run() {
        return execute(Map.of()).code();
    }

    /** {@code overrides} come on top of the fixed settings (tests point the datasource with them). */
    static Outcome execute(Map<String, Object> overrides) {
        Map<String, Object> forced = new LinkedHashMap<>(FIXED);
        forced.putAll(overrides);
        ConfigurableApplicationContext context;
        try {
            context = new SpringApplicationBuilder(CommandContext.class)
                    .web(WebApplicationType.NONE)
                    .profiles(PROFILE)
                    .initializers(ctx -> ctx.getEnvironment().getPropertySources()
                            .addFirst(new MapPropertySource(PROFILE, forced)))
                    .run();
        } catch (RuntimeException ex) {
            System.err.println("UserSuspended re-emission could not start: " + ex.getClass().getSimpleName());
            return new Outcome(EXIT_REFUSED, null, false, 0, false);
        }
        try (context) {
            return runIn(context);
        }
    }

    /** Runs the command, unless its context would be a second auth-service next to the running one. */
    static Outcome runIn(ConfigurableApplicationContext context) {
        boolean webServer = context instanceof WebServerApplicationContext
                || context.getBeanNamesForType(WebServerFactory.class, true, false).length > 0;
        int listeners = context.getBeanProvider(KafkaListenerEndpointRegistry.class)
                .stream().mapToInt(registry -> registry.getListenerContainers().size()).sum();
        boolean scheduling = context.containsBean(TaskManagementConfigUtils.SCHEDULED_ANNOTATION_PROCESSOR_BEAN_NAME);
        if (webServer || listeners > 0 || scheduling) {
            System.err.println("UserSuspended re-emission refused: the command context has a web server, a"
                    + " Kafka listener or a scheduler");
            return new Outcome(EXIT_REFUSED, null, webServer, listeners, scheduling);
        }
        UserSuspendedReemissionCommand.Report report = context.getBean(UserSuspendedReemissionCommand.class).run();
        return new Outcome(report.exitCode(), report, false, 0, false);
    }

    /** What one run did, and what its context held. */
    record Outcome(int code, UserSuspendedReemissionCommand.Report report, boolean webServer,
                   int listenerContainers, boolean scheduling) {
    }

    /**
     * The command's context: the persistence package for its JPA repositories and entities, and only the
     * beans the command uses. Not a component, so an ordinary start never picks it up.
     */
    @EnableAutoConfiguration
    @AutoConfigurationPackage(basePackages = "com.parkio.auth.infrastructure.persistence")
    @Import({UserSuspendedReemissionService.class, JdbcSuspendedAccounts.class, InboxEventRepositoryAdapter.class,
            OutboxEventAppenderAdapter.class, UserSuspendedReemissionCommand.class})
    static class CommandContext {

        @Bean
        Clock clock() {
            return Clock.systemUTC();
        }
    }
}
