package com.parkio.notification.infrastructure.persistence.jpa;

import com.parkio.notification.infrastructure.persistence.entity.NotificationEntity;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface NotificationJpaRepository extends JpaRepository<NotificationEntity, UUID> {

    List<NotificationEntity> findByUserIdOrderByCreatedAtDesc(UUID userId, Pageable pageable);

    /**
     * The user's notifications with any status but READ, the rule of the apps' {@code isUnreadNotification}.
     * {@code count(*)}, not {@code count(n)}, which Hibernate sends as {@code count(id)}: id is not in
     * {@code idx_notifications_user_status} (V19), so counting it would read every one of the user's rows from
     * the table instead of the index alone.
     */
    @Query("select count(*) from NotificationEntity n where n.userId = :userId"
            + " and n.status <> com.parkio.notification.domain.NotificationStatus.READ")
    long countUnreadByUserId(@Param("userId") UUID userId);
}
