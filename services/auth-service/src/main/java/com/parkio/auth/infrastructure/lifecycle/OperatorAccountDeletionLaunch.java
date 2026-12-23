package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.LoginThrottleKeys;
import com.parkio.auth.application.ThrottledLoginFailureTracker;
import com.parkio.auth.application.admin.AdminAuditRecorder;
import com.parkio.auth.application.admin.OperatorAccountDeletionService;
import com.parkio.auth.infrastructure.metrics.AdminMetrics;
import com.parkio.auth.infrastructure.metrics.ErasureMetrics;
import com.parkio.auth.infrastructure.persistence.AdminAuditEventRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.AuthUserRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.InboxEventRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.OutboxEventAppenderAdapter;
import com.parkio.auth.infrastructure.persistence.PasswordResetRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.RefreshTokenRepositoryAdapter;
import com.parkio.auth.infrastructure.persistence.RoleRepositoryAdapter;
import com.parkio.auth.infrastructure.security.BCryptPasswordHasher;
import com.parkio.auth.infrastructure.security.LoginThrottleProperties;
import com.parkio.auth.infrastructure.security.RedisLoginThrottleStore;
import java.time.Clock;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Properties;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.autoconfigure.AutoConfigurationPackage;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.server.WebServerFactory;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.MapPropertySource;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.scheduling.config.TaskManagementConfigUtils;

/**
 * The one-shot deletion of an account whose owner asked for it by e-mail
 * (docs/operations/account-deletion-by-email.md), started by {@code main} when the {@value #PROFILE} profile is
 * active. Like {@link UserSuspendedReemissionLaunch} it never starts the service: its context holds the database,
 * the login throttle's store and the beans of a deletion, and the run is refused if a web server, a Kafka
 * listener or a scheduler exists anyway. The running service publishes the event it appends and, with durable
 * recording on, stores the request's record. The process exits with {@link #EXIT_DONE}, {@link #EXIT_FAILED} or
 * {@link #EXIT_REFUSED}.
 */
public final class OperatorAccountDeletionLaunch {

    public static final String PROFILE = "account-deletion";
    public static final int EXIT_DONE = 0;
    public static final int EXIT_FAILED = 1;
    public static final int EXIT_REFUSED = 2;

    /** Set over any configuration: the command never migrates, listens or serves. */
    private static final Map<String, Object> FIXED = Map.of(
            "spring.main.web-application-type", "none",
            "spring.flyway.enabled", "false",
            "spring.kafka.listener.auto-startup", "false",
            "spring.main.banner-mode", "off");

    private OperatorAccountDeletionLaunch() {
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
        OperatorAccountDeletionCommand.Report report = execute(Map.of());
        return report == null ? EXIT_REFUSED : report.exitCode();
    }

    /** {@code overrides} come on top of the fixed settings (tests). Null when the command did not run. */
    static OperatorAccountDeletionCommand.Report execute(Map<String, Object> overrides) {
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
            System.err.println("Account deletion could not start: " + ex.getClass().getSimpleName());
            return null;
        }
        try (context) {
            if (servesSomething(context)) {
                System.err.println("Account deletion refused: the command context has a web server, a Kafka"
                        + " listener or a scheduler");
                return null;
            }
            return context.getBean(OperatorAccountDeletionCommand.class).run();
        }
    }

    static boolean servesSomething(ConfigurableApplicationContext context) {
        return context instanceof WebServerApplicationContext
                || context.getBeanNamesForType(WebServerFactory.class, true, false).length > 0
                || context.getBeanProvider(KafkaListenerEndpointRegistry.class).stream()
                        .anyMatch(registry -> !registry.getListenerContainers().isEmpty())
                || context.containsBean(TaskManagementConfigUtils.SCHEDULED_ANNOTATION_PROCESSOR_BEAN_NAME);
    }

    /**
     * The command's context: the persistence package for its JPA repositories and entities, and only the beans of
     * a deletion. Not a component, so an ordinary start never picks it up.
     */
    @EnableAutoConfiguration
    @AutoConfigurationPackage(basePackages = "com.parkio.auth.infrastructure.persistence")
    @EnableConfigurationProperties(LoginThrottleProperties.class)
    @Import({OperatorAccountDeletionCommand.class, OperatorAccountDeletionService.class,
            AccountErasureApplicationService.class, AdminAuditRecorder.class, AdminMetrics.class,
            ErasureMetrics.class, AuthUserRepositoryAdapter.class, RoleRepositoryAdapter.class,
            RefreshTokenRepositoryAdapter.class, PasswordResetRepositoryAdapter.class,
            AdminAuditEventRepositoryAdapter.class, OutboxEventAppenderAdapter.class,
            InboxEventRepositoryAdapter.class, BCryptPasswordHasher.class, ThrottledLoginFailureTracker.class,
            RedisLoginThrottleStore.class})
    static class CommandContext {

        @Bean
        Clock clock() {
            return Clock.systemUTC();
        }

        @Bean
        LoginThrottleKeys loginThrottleKeys(LoginThrottleProperties properties) {
            return LoginThrottleKeys.of(properties.getHmacKey(), properties.getHmacKeyPrevious());
        }
    }
}
