package com.parkio.user.infrastructure.persistence;

import com.parkio.user.application.port.UserPreferenceRepository;
import com.parkio.user.domain.UserPreference;
import com.parkio.user.infrastructure.persistence.jpa.UserPreferenceJpaRepository;
import com.parkio.user.infrastructure.persistence.mapper.UserPersistenceMapper;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link UserPreferenceRepository} port to Spring Data JPA. */
@Component
public class UserPreferenceRepositoryAdapter implements UserPreferenceRepository {

    /** PostgreSQL compares ids byte by byte, so every id stands behind this one. */
    private static final UUID BEFORE_EVERY_ID = new UUID(0L, 0L);

    private final UserPreferenceJpaRepository jpa;

    public UserPreferenceRepositoryAdapter(UserPreferenceJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public UserPreference save(UserPreference preference) {
        return UserPersistenceMapper.toDomain(jpa.save(UserPersistenceMapper.toEntity(preference)));
    }

    @Override
    public Optional<UserPreference> findByUserProfileId(UUID userProfileId) {
        return jpa.findByUserProfileId(userProfileId).map(UserPersistenceMapper::toDomain);
    }

    @Override
    public List<UserPreference> claimDueSmartReturnPrompts(LocalDate promptDate, UUID afterProfileId, int limit) {
        UUID after = afterProfileId == null ? BEFORE_EVERY_ID : afterProfileId;
        return jpa.claimDueSmartReturnPrompts(promptDate, after, limit).stream()
                .map(UserPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<UserPreference> claimDueSmartReturnChecks(Instant now, LocalDate today, Instant dayStart,
                                                          int limit) {
        return jpa.claimDueSmartReturnChecks(now, today, dayStart, limit).stream()
                .map(UserPersistenceMapper::toDomain)
                .toList();
    }
}
