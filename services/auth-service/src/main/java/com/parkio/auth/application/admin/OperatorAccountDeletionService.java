package com.parkio.auth.application.admin;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.AccountErasureApplicationService.OperatorDeletion;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditResult;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The deletion of an account whose owner asked for it by e-mail, carried out by an operator with the one-shot
 * command (docs/operations/account-deletion-by-email.md). The audit row commits with the deletion. It names no
 * person: whoever may run a command on the host is not known here.
 */
@Service
public class OperatorAccountDeletionService {

    /** No account acted: the command runs on the host. */
    static final UUID NO_ACTOR = new UUID(0L, 0L);
    static final String ACTOR_ROLES = "HOST_COMMAND";
    static final String REASON = "Deletion requested by the account's owner by e-mail";

    private final AccountErasureApplicationService erasure;
    private final AdminAuditRecorder audit;

    public OperatorAccountDeletionService(AccountErasureApplicationService erasure, AdminAuditRecorder audit) {
        this.erasure = erasure;
        this.audit = audit;
    }

    /** A dry run makes every check of a real one and changes nothing. A second run finds the first one's request. */
    @Transactional
    public OperatorDeletion delete(UUID userId, String storedEmail, boolean dryRun) {
        OperatorDeletion deletion = erasure.requestDeletionByOperator(userId, storedEmail, dryRun);
        if (deletion.started()) {
            audit.record(AdminAuditAction.ADMIN_USER_DELETION_REQUESTED, AdminAuditResult.SUCCESS, NO_ACTOR,
                    Set.of(ACTOR_ROLES), userId, REASON, AdminAuditDetails.none());
        }
        return deletion;
    }
}
