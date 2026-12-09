package com.parkio.media.infrastructure.persistence;

import com.parkio.media.application.port.MediaFileRepository;
import com.parkio.media.domain.MediaFile;
import com.parkio.media.domain.MediaStatus;
import com.parkio.media.infrastructure.persistence.jpa.MediaFileJpaRepository;
import com.parkio.media.infrastructure.persistence.mapper.MediaPersistenceMapper;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** Adapts the {@link MediaFileRepository} port to Spring Data JPA. */
@Component
public class MediaFileRepositoryAdapter implements MediaFileRepository {

    /** Advisory-lock class of the per-file upload lock ("MED2"); the owner fence uses another. */
    static final int DUPLICATE_LOCK_CLASS = 0x4D454432;

    /** Advisory-lock class of the per-owner lock that makes the daily limit exact ("MED3"). */
    static final int UPLOAD_LIMIT_LOCK_CLASS = 0x4D454433;

    private final MediaFileJpaRepository jpa;
    private final JdbcTemplate jdbc;
    private final boolean postgresql;

    public MediaFileRepositoryAdapter(MediaFileJpaRepository jpa, JdbcTemplate jdbc) {
        this.jpa = jpa;
        this.jdbc = jdbc;
        this.postgresql = Boolean.TRUE.equals(jdbc.execute((ConnectionCallback<Boolean>)
                connection -> "PostgreSQL".equals(connection.getMetaData().getDatabaseProductName())));
    }

    @Override
    public MediaFile save(MediaFile media) {
        return MediaPersistenceMapper.toDomain(jpa.save(MediaPersistenceMapper.toEntity(media)));
    }

    @Override
    public Optional<MediaFile> findById(UUID id) {
        return jpa.findById(id).map(MediaPersistenceMapper::toDomain);
    }

    @Override
    public Optional<MediaFile> findLiveDuplicateForUpload(UUID ownerUserId, String checksum) {
        lockUntilTransactionEnds(DUPLICATE_LOCK_CLASS, 31 * ownerUserId.hashCode() + checksum.hashCode());
        return jpa.findFirstByOwnerUserIdAndChecksumAndStatusNot(ownerUserId, checksum, MediaStatus.DELETED)
                .map(MediaPersistenceMapper::toDomain);
    }

    @Override
    public Optional<Instant> findUploadFillingLimit(UUID ownerUserId, Instant since, int limit) {
        // Taken after the per-file lock and never held while waiting for it: the two cannot deadlock.
        lockUntilTransactionEnds(UPLOAD_LIMIT_LOCK_CLASS, ownerUserId.hashCode());
        return jpa.findUploadTimesSince(ownerUserId, since, PageRequest.of(limit - 1, 1)).stream().findFirst();
    }

    /** A hash collision only makes two unrelated uploads take turns. H2 has no advisory locks. */
    private void lockUntilTransactionEnds(int lockClass, int key) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("An upload lock is transaction-scoped; take it inside a transaction");
        }
        if (postgresql) {
            jdbc.queryForList("SELECT pg_advisory_xact_lock(?, ?)", lockClass, key);
        }
    }
}
