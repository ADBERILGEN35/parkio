package com.parkio.notification.infrastructure.persistence;

import com.parkio.notification.application.port.NotificationLocks;
import java.util.UUID;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * {@link NotificationLocks} as transaction-scoped PostgreSQL advisory locks, one lock class per kind of thing, keyed
 * on the thing's id. Two ids with the same hash share a lock: they wait for each other, which costs time and
 * nothing else. The H2 unit-test database has no advisory locks and skips them.
 */
@Component
public class NotificationLocksAdapter implements NotificationLocks {

    /** "NTD1"; the owner fence uses "NTF1" and the device token handover "NTK1". */
    static final int DECISION_LOCK_CLASS = 0x4E544431;

    /** "NTS1": a user's account status. */
    static final int ACCOUNT_STATUS_LOCK_CLASS = 0x4E545331;

    private final JdbcTemplate jdbc;
    private final boolean postgresql;

    public NotificationLocksAdapter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.postgresql = Boolean.TRUE.equals(jdbc.execute((ConnectionCallback<Boolean>)
                connection -> "PostgreSQL".equals(connection.getMetaData().getDatabaseProductName())));
    }

    @Override
    public void lockDecision(UUID decisionId) {
        lock(DECISION_LOCK_CLASS, decisionId);
    }

    @Override
    public void lockAccountStatus(UUID userId) {
        lock(ACCOUNT_STATUS_LOCK_CLASS, userId);
    }

    private void lock(int lockClass, UUID id) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException(
                    "Notification locks are transaction-scoped; call them inside a transaction");
        }
        if (postgresql) {
            jdbc.queryForList("SELECT pg_advisory_xact_lock(?, ?)", lockClass, id.hashCode());
        }
    }
}
