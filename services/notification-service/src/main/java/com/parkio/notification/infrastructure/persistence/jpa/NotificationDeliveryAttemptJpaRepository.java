package com.parkio.notification.infrastructure.persistence.jpa;

import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.domain.NotificationChannel;
import com.parkio.notification.infrastructure.persistence.entity.NotificationDeliveryAttemptEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface NotificationDeliveryAttemptJpaRepository
        extends JpaRepository<NotificationDeliveryAttemptEntity, UUID> {

    /**
     * Claims a batch of due PENDING attempts for this worker instance, oldest due first.
     * {@code FOR UPDATE SKIP LOCKED} lets multiple notification-service replicas drain
     * the queue without ever picking the same row. Must run inside a transaction that
     * stays open while the batch is processed.
     */
    @Query(value = """
            SELECT * FROM notification_delivery_attempts
            WHERE status = 'PENDING' AND next_attempt_at <= :now
            ORDER BY next_attempt_at, id
            LIMIT :limit
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<NotificationDeliveryAttemptEntity> claimDueForUpdate(@Param("now") Instant now, @Param("limit") int limit);

    /** One statement for a whole stale backlog; rows a worker is sending stay with that worker. */
    @Modifying
    @Query(value = """
            UPDATE notification_delivery_attempts
            SET status = 'SKIPPED', failure_reason = :reason, attempted_at = :now, next_attempt_at = NULL,
                updated_at = :now, version = version + 1
            WHERE id IN (
                SELECT id FROM notification_delivery_attempts
                WHERE status = 'PENDING' AND created_at < :cutoff
                FOR UPDATE SKIP LOCKED)
            """, nativeQuery = true)
    int expirePendingCreatedBefore(@Param("cutoff") Instant cutoff, @Param("reason") String reason,
                                   @Param("now") Instant now);

    boolean existsByNotificationIdAndChannel(UUID notificationId, NotificationChannel channel);

    /** Per-status backlog size for the {@code parkio.notification.delivery.*.count} gauges. */
    long countByStatus(DeliveryStatus status);

    /**
     * The sizes of the statuses other than PENDING, in one scan: those rows dominate the table and have no index
     * of their own, so the gauges read them together and seldom.
     */
    @Query("SELECT a.status, COUNT(a) FROM NotificationDeliveryAttemptEntity a WHERE a.status <> :excluded"
            + " GROUP BY a.status")
    List<Object[]> countByStatusExcept(@Param("excluded") DeliveryStatus excluded);
}
