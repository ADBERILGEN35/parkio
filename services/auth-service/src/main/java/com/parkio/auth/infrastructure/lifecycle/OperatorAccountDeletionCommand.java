package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.AccountErasureApplicationService.OperatorDeletion;
import com.parkio.auth.application.admin.OperatorAccountDeletionService;
import com.parkio.auth.domain.exception.AuthException;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;

/**
 * The work of the one-shot account deletion (docs/operations/account-deletion-by-email.md): one account, by its
 * id and its stored address. Not a component: it exists only in the command context that
 * {@link OperatorAccountDeletionLaunch} starts, never in a running service. Its log line holds the request's id, not
 * the account's id or address.
 */
public class OperatorAccountDeletionCommand {

    private static final Logger log = LoggerFactory.getLogger(OperatorAccountDeletionCommand.class);

    private final OperatorAccountDeletionService service;
    private final String accountId;
    private final String storedEmail;
    private final String dryRun;

    public OperatorAccountDeletionCommand(
            OperatorAccountDeletionService service,
            @Value("${parkio.auth.account-deletion.account-id:}") String accountId,
            @Value("${parkio.auth.account-deletion.email:}") String storedEmail,
            @Value("${parkio.auth.account-deletion.dry-run:true}") String dryRun) {
        this.service = service;
        this.accountId = accountId.trim();
        this.storedEmail = storedEmail;
        this.dryRun = dryRun;
    }

    /** Runs once and logs what happened. */
    public Report run() {
        Report report = delete();
        log.info("Account deletion {} outcome={} requestId={} status={} reason={}",
                "false".equals(dryRun) ? "EXECUTE" : "DRY_RUN", report.outcome(), report.requestId(), report.status(),
                report.reason());
        return report;
    }

    private Report delete() {
        // Spring would read "no", "off" and "0" as false. Only the exact word deletes.
        if (!"true".equals(dryRun) && !"false".equals(dryRun)) {
            return Report.of(Outcome.REFUSED, "DRY_RUN_INVALID");
        }
        UUID userId;
        try {
            userId = UUID.fromString(accountId);
        } catch (IllegalArgumentException notAnId) {
            return Report.of(Outcome.REFUSED, "ACCOUNT_ID_INVALID");
        }
        if (storedEmail.isBlank()) {
            return Report.of(Outcome.REFUSED, "ACCOUNT_EMAIL_MISSING");
        }
        try {
            OperatorDeletion deletion = service.delete(userId, storedEmail, "true".equals(dryRun));
            Outcome outcome = deletion.requestId() == null ? Outcome.WOULD_START
                    : deletion.started() ? Outcome.STARTED : Outcome.ALREADY_REQUESTED;
            // A deleted account has no address any more: the id alone chose this one.
            String reason = "COMPLETE".equals(deletion.status()) ? "ACCOUNT_EMAIL_NOT_COMPARED" : null;
            return new Report(outcome, deletion.requestId(), deletion.status(), reason);
        } catch (AuthException refused) {
            return Report.of(Outcome.REFUSED, refused.errorCode().name());
        } catch (RuntimeException ex) {
            // Rolled back; the next run finds out whether a deletion exists.
            return Report.of(Outcome.FAILED, ex.getClass().getSimpleName());
        }
    }

    enum Outcome { WOULD_START, STARTED, ALREADY_REQUESTED, REFUSED, FAILED }

    /** {@code requestId} and {@code status} are the deletion's, {@code reason} why there is none or what to check. */
    public record Report(Outcome outcome, UUID requestId, String status, String reason) {

        private static Report of(Outcome outcome, String reason) {
            return new Report(outcome, null, null, reason);
        }

        public int exitCode() {
            return switch (outcome) {
                case WOULD_START, STARTED, ALREADY_REQUESTED -> OperatorAccountDeletionLaunch.EXIT_DONE;
                case REFUSED -> OperatorAccountDeletionLaunch.EXIT_REFUSED;
                case FAILED -> OperatorAccountDeletionLaunch.EXIT_FAILED;
            };
        }
    }
}
