package com.parkio.auth;

import com.parkio.auth.infrastructure.lifecycle.OperatorAccountDeletionLaunch;
import com.parkio.auth.infrastructure.lifecycle.UserSuspendedReemissionLaunch;
import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import java.util.Map;
import java.util.OptionalInt;
import java.util.Properties;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * Entry point for the Parkio auth-service.
 *
 * <p>Business logic is intentionally not implemented yet. The package layout
 * follows clean architecture: {@code domain}, {@code application},
 * {@code infrastructure}, {@code presentation} and {@code shared}.
 */
@SpringBootApplication
public class AuthServiceApplication {

    public static void main(String[] args) {
        OptionalInt recovery = recoveryExit(args, System.getenv(), System.getProperties());
        if (recovery.isPresent()) {
            System.exit(recovery.getAsInt());
        }
        // The one-shot re-emission of UserSuspended (ADMIN-PANEL.md): its own small context, never the service.
        if (UserSuspendedReemissionLaunch.applies(System.getenv(), System.getProperties())) {
            System.exit(UserSuspendedReemissionLaunch.run());
        }
        // The one-shot deletion of an account whose owner asked by e-mail (account-deletion-by-email.md).
        if (OperatorAccountDeletionLaunch.applies(System.getenv(), System.getProperties())) {
            System.exit(OperatorAccountDeletionLaunch.run());
        }
        OptionalInt refused = RecoveryReplayLaunch.startOrdinary(AuthServiceApplication.class, args);
        if (refused.isPresent()) {
            System.exit(refused.getAsInt());
        }
    }

    /**
     * The isolated restore's one-shot recovery-replay command, when {@code args} or the environment
     * ask for it: its exit code (no web server; it never starts the service). Empty for an
     * ordinary start.
     */
    static OptionalInt recoveryExit(String[] args, Map<String, String> env, Properties system) {
        if (!RecoveryReplayLaunch.applies(args, env, system)) {
            return OptionalInt.empty();
        }
        return OptionalInt.of(RecoveryReplayLaunch.run(AuthServiceApplication.class, args, env, system));
    }
}
