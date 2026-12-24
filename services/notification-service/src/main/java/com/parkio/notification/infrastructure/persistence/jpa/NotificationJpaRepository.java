package com.parkio.notification.infrastructure.persistence.jpa;

import com.parkio.notification.domain.NotificationType;
import com.parkio.notification.infrastructure.persistence.entity.NotificationEntity;
import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface NotificationJpaRepository extends JpaRepository<NotificationEntity, UUID> {

    List<NotificationEntity> findByUserIdOrderByCreatedAtDescIdDesc(UUID userId, Pageable pageable);

    /**
     * The user's notifications after the given position, in the order of the query above. The first condition on
     * {@code createdAt} follows from the second; it is what lets PostgreSQL start at that position in
     * {@code idx_notifications_user (user_id, created_at DESC)} instead of reading all newer entries first.
     */
    @Query("select n from NotificationEntity n where n.userId = :userId and n.createdAt <= :createdAt"
            + " and (n.createdAt < :createdAt or n.id < :id)"
            + " order by n.createdAt desc, n.id desc")
    List<NotificationEntity> findByUserIdBefore(@Param("userId") UUID userId, @Param("createdAt") Instant createdAt,
                                                @Param("id") UUID id, Pageable pageable);

    /** The notification, with its row locked until the transaction ends ({@code SELECT ... FOR UPDATE}). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select n from NotificationEntity n where n.id = :id")
    Optional<NotificationEntity> findByIdForUpdate(@Param("id") UUID id);

    /**
     * The user's notifications with any status but READ, the rule of the apps' {@code isUnreadNotification}.
     * {@code count(*)}, not {@code count(n)}, which Hibernate sends as {@code count(id)}: id is not in
     * {@code idx_notifications_user_status} (V19), so counting it would read every one of the user's rows from
     * the table instead of the index alone.
     */
    @Query("select count(*) from NotificationEntity n where n.userId = :userId"
            + " and n.status <> com.parkio.notification.domain.NotificationStatus.READ")
    long countUnreadByUserId(@Param("userId") UUID userId);

    /**
     * Marks every unread notification of the user READ in one UPDATE, as {@code Notification.markRead} marks one:
     * status READ and the read time. It also adds one to {@code version}, so a single mark-read that loaded one of
     * these rows before is refused as stale instead of writing over it. Rows already READ keep their read time and
     * version, so a second call changes nothing. The managed entities are cleared afterwards: they would be stale.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update NotificationEntity n set n.status = com.parkio.notification.domain.NotificationStatus.READ,"
            + " n.readAt = :readAt, n.version = n.version + 1"
            + " where n.userId = :userId and n.status <> com.parkio.notification.domain.NotificationStatus.READ")
    int markAllReadByUserId(@Param("userId") UUID userId, @Param("readAt") Instant readAt);

    /**
     * A notification about the account's status: a suspension or a restoration, or an appeal's notice that restored
     * the account. The metadata is the JSON text {@code NotificationPersistenceMapper} writes (no spaces), as the
     * retention job reads it too.
     */
    String TELLS_ACCOUNT_STATUS = "(n.metadata like '%\"messageKey\":\"accountSuspended\"%'"
            + " or n.metadata like '%\"messageKey\":\"accountRestored\"%'"
            + " or n.metadata like '%\"accountRestored\":\"true\"%')";

    /** The user's notifications about the account's status up to and including {@code at}, newest first. */
    @Query("select n from NotificationEntity n where n.userId = :userId and n.createdAt <= :at"
            + " and " + TELLS_ACCOUNT_STATUS + " order by n.createdAt desc, n.id desc")
    List<NotificationEntity> findAccountStatusNoticesUntil(@Param("userId") UUID userId, @Param("at") Instant at,
                                                           Pageable pageable);

    /** The user's notifications about the account's status after {@code at}, oldest first. */
    @Query("select n from NotificationEntity n where n.userId = :userId and n.createdAt > :at"
            + " and " + TELLS_ACCOUNT_STATUS + " order by n.createdAt asc, n.id asc")
    List<NotificationEntity> findAccountStatusNoticesAfter(@Param("userId") UUID userId, @Param("at") Instant at,
                                                           Pageable pageable);

    /** Rewrites what a notification says and moves it back to {@code happenedAt} when that is earlier. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update NotificationEntity n set n.type = :type, n.title = :title, n.body = :body,"
            + " n.metadata = :metadata, n.createdAt = least(n.createdAt, :happenedAt), n.version = n.version + 1"
            + " where n.id = :id and n.userId = :userId")
    int rewriteContent(@Param("id") UUID id, @Param("userId") UUID userId,
                       @Param("type") NotificationType type,
                       @Param("title") String title, @Param("body") String body,
                       @Param("metadata") String metadata, @Param("happenedAt") Instant happenedAt);
}
