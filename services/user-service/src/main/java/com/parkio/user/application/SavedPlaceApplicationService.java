package com.parkio.user.application;

import com.parkio.user.application.port.SavedPlaceRepository;
import com.parkio.user.application.port.UserPreferenceRepository;
import com.parkio.user.domain.UserPreference;
import com.parkio.user.domain.UserProfile;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import com.parkio.user.domain.place.PlaceDestinationSource;
import com.parkio.user.domain.place.PlaceIdentity;
import com.parkio.user.domain.place.SavedPlace;
import com.parkio.user.domain.place.SavedPlaceKind;
import java.time.Clock;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Saved Places CRUD plus Smart Return HOME dual-write orchestration.
 *
 * <p>Legacy Smart Return home columns remain the fallback for dual-read.
 * Dual-write is intentional and one-directional per call site to avoid loops:
 * SavedPlace HOME writes mirror legacy; Smart Return settings writes upsert HOME.
 *
 * <p>Erasure fence (#597): methods keyed by the caller's {@code authUserId} resolve the profile
 * through {@link FencedProfileLookup}. Methods keyed by a profile id take no fence of their own:
 * <ul>
 *   <li>{@link #mirrorLegacyHomeToSavedPlace} writes, and runs only inside
 *       {@link UserApplicationService#updateMySmartReturnSettings}, which has already taken the
 *       fence.</li>
 *   <li>{@link #resolveHome} and {@link #findHome} only read saved places. The Smart Return
 *       settings read and update call {@code resolveHome} after taking the fence;
 *       {@link UserApplicationService#claimDueSmartReturnChecks} calls it without the fence.</li>
 *   <li>{@link #backfillLegacyHomes} relies on the {@code REFERENCES user_profiles} foreign
 *       key.</li>
 * </ul>
 */
@Service
@Transactional
public class SavedPlaceApplicationService {

    private static final Logger log = LoggerFactory.getLogger(SavedPlaceApplicationService.class);

    private final SavedPlaceRepository savedPlaces;
    private final FencedProfileLookup profiles;
    private final UserPreferenceRepository preferences;
    private final Clock clock;

    public SavedPlaceApplicationService(
            SavedPlaceRepository savedPlaces,
            FencedProfileLookup profiles,
            UserPreferenceRepository preferences,
            Clock clock) {
        this.savedPlaces = savedPlaces;
        this.profiles = profiles;
        this.preferences = preferences;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<SavedPlace> list(UUID authUserId) {
        UUID profileId = requireProfile(authUserId).id();
        return savedPlaces.findAllByUserProfileId(profileId).stream()
                .sorted(savedPlaceOrder())
                .toList();
    }

    @Transactional(readOnly = true)
    public Optional<SavedPlace> findHome(UUID userProfileId) {
        return savedPlaces.findByUserProfileIdAndKind(userProfileId, SavedPlaceKind.HOME);
    }

    public SavedPlace upsertHome(
            UUID authUserId,
            double latitude,
            double longitude,
            String label,
            PlaceDestinationSource source,
            PlaceIdentity placeIdentity,
            String subtitle) {
        return upsertSemantic(authUserId, SavedPlaceKind.HOME, latitude, longitude, label, source,
                placeIdentity, subtitle, true);
    }

    public SavedPlace upsertWork(
            UUID authUserId,
            double latitude,
            double longitude,
            String label,
            PlaceDestinationSource source,
            PlaceIdentity placeIdentity,
            String subtitle) {
        return upsertSemantic(authUserId, SavedPlaceKind.WORK, latitude, longitude, label, source,
                placeIdentity, subtitle, false);
    }

    public SavedPlace createCustom(
            UUID authUserId,
            String label,
            double latitude,
            double longitude,
            PlaceDestinationSource source,
            PlaceIdentity placeIdentity,
            String subtitle) {
        UUID profileId = profiles.requireProfileForListChange(authUserId).id();
        if (savedPlaces.countByUserProfileIdAndKind(profileId, SavedPlaceKind.CUSTOM)
                >= SavedPlace.MAX_CUSTOM_PLACES_PER_USER) {
            throw new UserException(UserErrorCode.SAVED_PLACE_LIMIT_EXCEEDED);
        }
        Instant now = clock.instant();
        SavedPlace created = SavedPlace.create(
                profileId,
                SavedPlaceKind.CUSTOM,
                label,
                latitude,
                longitude,
                source == null ? PlaceDestinationSource.MAP_PIN : source,
                placeIdentity,
                subtitle,
                now);
        // A custom place has a fresh id and no other unique key, so there is no concurrent insert to recover from.
        return savedPlaces.save(created);
    }

    public SavedPlace updateCustom(
            UUID authUserId,
            UUID placeId,
            String label,
            double latitude,
            double longitude,
            PlaceDestinationSource source,
            PlaceIdentity placeIdentity,
            String subtitle) {
        UUID profileId = requireProfile(authUserId).id();
        SavedPlace existing = savedPlaces.findByIdAndUserProfileId(placeId, profileId)
                .orElseThrow(() -> new UserException(UserErrorCode.SAVED_PLACE_NOT_FOUND));
        if (existing.kind() != SavedPlaceKind.CUSTOM) {
            throw new UserException(UserErrorCode.SAVED_PLACE_CONFLICT);
        }
        existing.replaceLocation(
                label,
                latitude,
                longitude,
                source == null ? existing.source() : source,
                placeIdentity,
                subtitle,
                clock.instant());
        return savedPlaces.save(existing);
    }

    public void delete(UUID authUserId, UUID placeId) {
        UUID profileId = requireProfile(authUserId).id();
        SavedPlace existing = savedPlaces.findByIdAndUserProfileId(placeId, profileId)
                .orElseThrow(() -> new UserException(UserErrorCode.SAVED_PLACE_NOT_FOUND));
        savedPlaces.deleteByIdAndUserProfileId(placeId, profileId);
        if (existing.kind() == SavedPlaceKind.HOME) {
            clearLegacyHome(profileId);
        }
    }

    public void clearHome(UUID authUserId) {
        UUID profileId = requireProfile(authUserId).id();
        savedPlaces.findByUserProfileIdAndKind(profileId, SavedPlaceKind.HOME)
                .ifPresent(home -> savedPlaces.deleteByIdAndUserProfileId(home.id(), profileId));
        clearLegacyHome(profileId);
    }

    /**
     * Deletes the HOME place only, for the Smart Return "remove home" setting, which clears the legacy columns
     * itself. Takes no fence: that caller has already joined it through its own {@code requireProfile}.
     */
    public void deleteHomeOf(UUID userProfileId) {
        savedPlaces.findByUserProfileIdAndKind(userProfileId, SavedPlaceKind.HOME)
                .ifPresent(home -> savedPlaces.deleteByIdAndUserProfileId(home.id(), userProfileId));
    }

    /**
     * Called from Smart Return settings update when home coordinates are written.
     * Upserts SavedPlace(HOME) without re-entering Smart Return write paths. It takes no fence:
     * that caller has already joined it through its own {@code requireProfile}.
     */
    public void mirrorLegacyHomeToSavedPlace(
            UUID userProfileId,
            double latitude,
            double longitude,
            String homeLabel) {
        Instant now = clock.instant();
        Optional<SavedPlace> existing =
                savedPlaces.findByUserProfileIdAndKind(userProfileId, SavedPlaceKind.HOME);
        if (existing.isPresent()) {
            SavedPlace home = existing.get();
            // A moved pin is no longer the search result it came from: keep its identity and subtitle only
            // while the coordinates stay the same.
            boolean moved = home.latitude() != latitude || home.longitude() != longitude;
            home.replaceLocation(
                    homeLabel,
                    latitude,
                    longitude,
                    PlaceDestinationSource.SYSTEM,
                    moved ? null : home.placeIdentity(),
                    moved ? null : home.subtitle(),
                    now);
            savedPlaces.save(home);
            return;
        }
        boolean inserted = savedPlaces.insertIfAbsent(SavedPlace.create(
                userProfileId,
                SavedPlaceKind.HOME,
                homeLabel,
                latitude,
                longitude,
                PlaceDestinationSource.SYSTEM,
                null,
                null,
                now));
        if (!inserted) {
            // A concurrent write made the HOME place first: this newer write replaces its location.
            SavedPlace home = savedPlaces.findByUserProfileIdAndKind(userProfileId, SavedPlaceKind.HOME)
                    .orElseThrow(() -> new UserException(UserErrorCode.SAVED_PLACE_CONFLICT));
            home.replaceLocation(
                    homeLabel, latitude, longitude, PlaceDestinationSource.SYSTEM, null, null, now);
            savedPlaces.save(home);
        }
    }

    /**
     * Dual-read home coordinates for Smart Return consumers.
     * Priority: SavedPlace(HOME) → legacy user_preferences home columns.
     */
    @Transactional(readOnly = true)
    public Optional<ResolvedHome> resolveHome(UUID userProfileId, UserPreference preference) {
        Optional<SavedPlace> savedHome =
                savedPlaces.findByUserProfileIdAndKind(userProfileId, SavedPlaceKind.HOME);
        if (savedHome.isPresent()) {
            SavedPlace home = savedHome.get();
            return Optional.of(new ResolvedHome(
                    home.latitude(),
                    home.longitude(),
                    home.labelOptional().orElse(preference.homeLabel())));
        }
        if (preference.hasHomeLocation()) {
            return Optional.of(new ResolvedHome(
                    preference.homeLatitude(),
                    preference.homeLongitude(),
                    preference.homeLabel()));
        }
        return Optional.empty();
    }

    /**
     * One-off startup backfill (disabled by default), keyed by profile id with no caller
     * identity, so it takes no erasure fence and relies on the {@code REFERENCES user_profiles}
     * foreign key instead. A row it writes cannot outlive the profile: racing an erasure fails
     * either this insert or that erasure attempt, which Kafka redelivers.
     */
    public int backfillLegacyHomes(int batchSize) {
        int migrated = 0;
        int skipped = 0;
        List<SavedPlaceRepository.LegacyHomeCandidate> batch =
                savedPlaces.findLegacyHomesMissingSavedPlace(batchSize);
        Instant now = clock.instant();
        for (SavedPlaceRepository.LegacyHomeCandidate candidate : batch) {
            SavedPlace home;
            try {
                home = SavedPlace.create(
                        candidate.userProfileId(),
                        SavedPlaceKind.HOME,
                        candidate.homeLabel(),
                        candidate.latitude(),
                        candidate.longitude(),
                        PlaceDestinationSource.SYSTEM,
                        null,
                        null,
                        now);
            } catch (IllegalArgumentException ex) {
                skipped++;
                continue;
            }
            // A HOME place written meanwhile (Smart Return settings, PUT /places/saved/home) wins; skip this one.
            if (savedPlaces.insertIfAbsent(home)) {
                migrated++;
            } else {
                skipped++;
            }
        }
        log.info("saved-places home backfill batch complete migrated={} skipped={}", migrated, skipped);
        return migrated;
    }

    private SavedPlace upsertSemantic(
            UUID authUserId,
            SavedPlaceKind kind,
            double latitude,
            double longitude,
            String label,
            PlaceDestinationSource source,
            PlaceIdentity placeIdentity,
            String subtitle,
            boolean mirrorLegacy) {
        UUID profileId = requireProfile(authUserId).id();
        Instant now = clock.instant();
        PlaceDestinationSource resolvedSource =
                source == null ? PlaceDestinationSource.MAP_PIN : source;
        Optional<SavedPlace> existing = savedPlaces.findByUserProfileIdAndKind(profileId, kind);
        SavedPlace saved;
        if (existing.isPresent()) {
            SavedPlace place = existing.get();
            place.replaceLocation(label, latitude, longitude, resolvedSource, placeIdentity, subtitle, now);
            saved = savedPlaces.save(place);
        } else {
            boolean inserted = savedPlaces.insertIfAbsent(SavedPlace.create(
                    profileId, kind, label, latitude, longitude, resolvedSource, placeIdentity, subtitle, now));
            SavedPlace stored = savedPlaces.findByUserProfileIdAndKind(profileId, kind)
                    .orElseThrow(() -> new UserException(UserErrorCode.SAVED_PLACE_CONFLICT));
            if (inserted) {
                saved = stored;
            } else {
                // A concurrent write made the place first: this request's location replaces it.
                stored.replaceLocation(label, latitude, longitude, resolvedSource, placeIdentity, subtitle, now);
                saved = savedPlaces.save(stored);
            }
        }
        if (mirrorLegacy) {
            mirrorSavedHomeToLegacy(profileId, saved);
        }
        return saved;
    }

    private void mirrorSavedHomeToLegacy(UUID profileId, SavedPlace home) {
        UserPreference preference = preferences.findByUserProfileId(profileId)
                .orElseThrow(() -> new UserException(UserErrorCode.PROFILE_NOT_FOUND));
        // The place's own label: the English default word is not the user's label.
        preference.mirrorHomeLocation(home.latitude(), home.longitude(), home.labelOptional().orElse(null));
        preferences.save(preference);
    }

    private void clearLegacyHome(UUID profileId) {
        preferences.findByUserProfileId(profileId).ifPresent(preference -> {
            preference.clearHomeLocation();
            preferences.save(preference);
        });
    }

    private UserProfile requireProfile(UUID authUserId) {
        return profiles.requireProfile(authUserId);
    }

    private static Comparator<SavedPlace> savedPlaceOrder() {
        return Comparator
                .comparing((SavedPlace p) -> switch (p.kind()) {
                    case HOME -> 0;
                    case WORK -> 1;
                    case CUSTOM -> 2;
                })
                .thenComparing(SavedPlace::updatedAt, Comparator.reverseOrder());
    }

    public record ResolvedHome(double latitude, double longitude, String label) {
    }
}
