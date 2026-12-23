package com.parkio.auth.application.admin;

import com.parkio.auth.application.port.AdminAuditEventRepository;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditEvent;
import com.parkio.auth.domain.admin.AdminAuditResult;
import com.parkio.auth.infrastructure.metrics.AdminMetrics;
import com.parkio.auth.infrastructure.web.CorrelationIdFilter;
import java.time.Clock;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.MDC;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Writes the rows of the administrative audit log about accounts. */
@Component
public class AdminAuditRecorder {

    static final int MAX_REASON_LENGTH = 512;
    private static final int MAX_CORRELATION_ID_LENGTH = 64;

    private final AdminAuditEventRepository auditEvents;
    private final AdminMetrics metrics;
    private final Clock clock;

    public AdminAuditRecorder(AdminAuditEventRepository auditEvents, AdminMetrics metrics, Clock clock) {
        this.auditEvents = auditEvents;
        this.metrics = metrics;
        this.clock = clock;
    }

    /**
     * In the caller's transaction: a row exists exactly when what it describes was committed. The resend of a
     * verification mail has none, so that no connection waits for the provider; it writes its row last.
     */
    public void record(AdminAuditAction action, AdminAuditResult result, UUID actorId, Set<String> actorRoles,
                       UUID targetId, String reason, AdminAuditDetails details) {
        // Cut to its columns: a long id from outside must not take the action down with the insert.
        String correlationId = cut(MDC.get(CorrelationIdFilter.MDC_KEY), MAX_CORRELATION_ID_LENGTH);
        auditEvents.save(new AdminAuditEvent(
                UUID.randomUUID(),
                clock.instant(),
                actorId,
                actorRoles.stream().sorted().collect(Collectors.joining(",")),
                action,
                AdminAuditTargets.AUTH_USER,
                targetId,
                result,
                reason,
                correlationId,
                correlationId,
                details.toJson()));
        metrics.recordAction(action, result);
    }

    /**
     * An action that was refused or failed. It has a transaction of its own: the action's rolled back. A reason
     * longer than the column is cut, since that can be why the action was refused.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void recordFailure(AdminAuditAction action, UUID actorId, Set<String> actorRoles, UUID targetId,
                              String reason, AdminAuditDetails details) {
        record(action, AdminAuditResult.FAILURE, actorId, actorRoles, targetId, cut(reason, MAX_REASON_LENGTH),
                details);
    }

    private static String cut(String value, int length) {
        return value != null && value.length() > length ? value.substring(0, length) : value;
    }
}
