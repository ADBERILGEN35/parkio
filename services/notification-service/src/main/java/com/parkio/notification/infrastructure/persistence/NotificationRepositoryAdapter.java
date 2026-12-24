package com.parkio.notification.infrastructure.persistence;

import com.parkio.notification.application.NotificationCursor;
import com.parkio.notification.application.port.NotificationRepository;
import com.parkio.notification.domain.Notification;
import com.parkio.notification.domain.NotificationType;
import com.parkio.notification.infrastructure.persistence.jpa.NotificationJpaRepository;
import com.parkio.notification.infrastructure.persistence.mapper.NotificationPersistenceMapper;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link NotificationRepository} port to Spring Data JPA. */
@Component
public class NotificationRepositoryAdapter implements NotificationRepository {

    private final NotificationJpaRepository jpa;

    public NotificationRepositoryAdapter(NotificationJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public Notification save(Notification notification) {
        return NotificationPersistenceMapper.toDomain(jpa.save(NotificationPersistenceMapper.toEntity(notification)));
    }

    @Override
    public Optional<Notification> findById(UUID id) {
        return jpa.findById(id).map(NotificationPersistenceMapper::toDomain);
    }

    @Override
    public Optional<Notification> findByIdForUpdate(UUID id) {
        return jpa.findByIdForUpdate(id).map(NotificationPersistenceMapper::toDomain);
    }

    @Override
    public List<Notification> findRecentByUserId(UUID userId, int limit) {
        return jpa.findByUserIdOrderByCreatedAtDescIdDesc(userId, PageRequest.of(0, limit)).stream()
                .map(NotificationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<Notification> findByUserIdBefore(UUID userId, NotificationCursor before, int limit) {
        return jpa.findByUserIdBefore(userId, before.createdAt(), before.id(), PageRequest.of(0, limit)).stream()
                .map(NotificationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public long countUnreadByUserId(UUID userId) {
        return jpa.countUnreadByUserId(userId);
    }

    @Override
    public int markAllReadByUserId(UUID userId, Instant readAt) {
        return jpa.markAllReadByUserId(userId, readAt);
    }

    @Override
    public Optional<Notification> findLastAccountStatusNoticeUntil(UUID userId, Instant at) {
        return jpa.findAccountStatusNoticesUntil(userId, at, PageRequest.of(0, 1)).stream()
                .findFirst()
                .map(NotificationPersistenceMapper::toDomain);
    }

    @Override
    public Optional<Notification> findFirstAccountStatusNoticeAfter(UUID userId, Instant at) {
        return jpa.findAccountStatusNoticesAfter(userId, at, PageRequest.of(0, 1)).stream()
                .findFirst()
                .map(NotificationPersistenceMapper::toDomain);
    }

    @Override
    public boolean rewriteContent(UUID id, UUID userId, NotificationType type, String title, String body,
                                  Map<String, String> metadata, Instant happenedAt) {
        return jpa.rewriteContent(id, userId, type, title, body,
                NotificationPersistenceMapper.writeMetadata(metadata), happenedAt) > 0;
    }
}
