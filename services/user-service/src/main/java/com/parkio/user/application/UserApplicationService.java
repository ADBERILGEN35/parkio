package com.parkio.user.application;

import com.parkio.user.application.command.CreateProfileCommand;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.command.UpdatePreferencesCommand;
import com.parkio.user.application.command.UpdateProfileCommand;
import com.parkio.user.application.command.UpdateSmartReturnSettingsCommand;
import com.parkio.user.application.command.UpsertVehicleCommand;
import com.parkio.user.application.event.PointsDeductedEvent;
import com.parkio.user.application.event.PointsEarnedEvent;
import com.parkio.user.application.event.TrustScoreUpdatedEvent;
import com.parkio.user.application.event.UserLevelChangedEvent;
import com.parkio.user.application.event.UserRegisteredEvent;
import com.parkio.user.application.event.UserRegistrationRestartedEvent;
import com.parkio.user.application.event.UserRestoredEvent;
import com.parkio.user.application.event.UserSuspendedEvent;
import com.parkio.user.application.port.InboxEventRepository;
import com.parkio.user.application.port.UserOwnerFence;
import com.parkio.user.application.port.OutboxEventAppender;
import com.parkio.user.application.port.PendingUserStatusEventRepository;
import com.parkio.user.application.port.UserPreferenceRepository;
import com.parkio.user.application.port.UserProfileRepository;
import com.parkio.user.application.port.UserTrustProfileRepository;
import com.parkio.user.application.port.UserTrustScoreHistoryRepository;
import com.parkio.user.application.port.UserVehicleProfileRepository;
import com.parkio.user.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import com.parkio.user.application.result.AccountStatusView;
import com.parkio.user.application.result.PublicProfileView;
import com.parkio.user.application.result.SmartReturnCheckCandidate;
import com.parkio.user.application.result.SmartReturnPromptCandidate;
import com.parkio.user.domain.PendingUserStatusEvent;
import com.parkio.user.domain.PreferredLocale;
import com.parkio.user.domain.SmartReturnTodayStatus;
import com.parkio.user.domain.TrustBand;
import com.parkio.user.domain.UserPreference;
import com.parkio.user.domain.UserProfile;
import com.parkio.user.domain.UserStatus;
import com.parkio.user.domain.UserTrustProfile;
import com.parkio.user.domain.UserTrustScoreHistory;
import com.parkio.user.domain.UserVehicleProfile;
import com.parkio.user.domain.event.NotificationsSwitchChangedEvent;
import com.parkio.user.domain.event.PreferredLocaleChangedEvent;
import com.parkio.user.domain.event.UserProfileCreatedEvent;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * User-profile use cases: profile creation (incl. from a UserRegistered event),
 * reading/updating the caller's profile, preferences, vehicle and stats, and the
 * privacy-safe public profile. Depends only on domain types and ports; framework
 * concerns (JPA, Kafka) sit behind the ports in infrastructure.
 *
 * <p>auth-service owns credentials/roles/tokens; this service owns none of those
 * (ai-context/03). Trust/gamification fields are projections, not computed here.
 */
@Service
@Transactional
public class UserApplicationService {

    private static final Logger log = LoggerFactory.getLogger(UserApplicationService.class);
    private static final long SMART_RETURN_CLAIM_TTL_SECONDS = 300;
    /** Default zone of the Smart Return day, as notification-service's scheduler zone (#717). */
    static final String DEFAULT_SMART_RETURN_ZONE = "Europe/Istanbul";

    private final UserProfileRepository profiles;
    private final UserPreferenceRepository preferences;
    private final UserVehicleProfileRepository vehicles;
    private final UserTrustProfileRepository trustProfiles;
    private final UserTrustScoreHistoryRepository trustHistory;
    private final OutboxEventAppender outbox;
    private final InboxEventRepository inbox;
    private final PendingUserStatusEventRepository pendingStatusEvents;
    private final Clock clock;
    private final SmartReturnMetrics smartReturnMetrics;
    private final SavedPlaceApplicationService savedPlaces;
    private final ErasedUserTombstoneJpaRepository erasureTombstones;
    private final UserOwnerFence ownerFence;
    private final ZoneId smartReturnZone;

    public UserApplicationService(UserProfileRepository profiles,
                                  UserPreferenceRepository preferences,
                                  UserVehicleProfileRepository vehicles,
                                  UserTrustProfileRepository trustProfiles,
                                  UserTrustScoreHistoryRepository trustHistory,
                                  OutboxEventAppender outbox,
                                  InboxEventRepository inbox,
                                  PendingUserStatusEventRepository pendingStatusEvents,
                                  Clock clock,
                                  SmartReturnMetrics smartReturnMetrics) {
        this(profiles, preferences, vehicles, trustProfiles, trustHistory, outbox, inbox,
                pendingStatusEvents, clock, smartReturnMetrics, null, null, null, DEFAULT_SMART_RETURN_ZONE);
    }

    @Autowired
    public UserApplicationService(UserProfileRepository profiles,
                                  UserPreferenceRepository preferences,
                                  UserVehicleProfileRepository vehicles,
                                  UserTrustProfileRepository trustProfiles,
                                  UserTrustScoreHistoryRepository trustHistory,
                                  OutboxEventAppender outbox,
                                  InboxEventRepository inbox,
                                  PendingUserStatusEventRepository pendingStatusEvents,
                                  Clock clock,
                                  SmartReturnMetrics smartReturnMetrics,
                                  SavedPlaceApplicationService savedPlaces,
                                  ErasedUserTombstoneJpaRepository erasureTombstones,
                                  UserOwnerFence ownerFence,
                                  @Value("${parkio.smart-return.zone:" + DEFAULT_SMART_RETURN_ZONE + "}")
                                  String smartReturnZone) {
        this.profiles = profiles;
        this.preferences = preferences;
        this.vehicles = vehicles;
        this.trustProfiles = trustProfiles;
        this.trustHistory = trustHistory;
        this.outbox = outbox;
        this.inbox = inbox;
        this.pendingStatusEvents = pendingStatusEvents;
        this.clock = clock;
        this.smartReturnMetrics = smartReturnMetrics;
        this.savedPlaces = savedPlaces;
        this.erasureTombstones = erasureTombstones;
        this.ownerFence = ownerFence;
        this.smartReturnZone = ZoneId.of(smartReturnZone);
    }

    /**
     * Creates a user profile plus its default preferences and trust projection,
     * recording an initial trust-history entry and an outbox event — all in one
     * transaction. If moderation status events arrived before the profile existed,
     * the latest pending one (by {@code occurredAt}) is applied so e.g. a profile
     * provisioned after a suspension starts {@code SUSPENDED}, not {@code ACTIVE}.
     */
    public UserProfile createProfile(CreateProfileCommand command) {
        return createProfile(command, PreferredLocale.DEFAULT);
    }

    private UserProfile createProfile(CreateProfileCommand command, PreferredLocale locale) {
        if (!admitWrite(command.authUserId())) {
            throw new UserException(UserErrorCode.PROFILE_NOT_FOUND);
        }
        if (profiles.existsByAuthUserId(command.authUserId())) {
            throw new UserException(UserErrorCode.PROFILE_ALREADY_EXISTS);
        }

        Instant now = clock.instant();
        UserProfile profile = UserProfile.create(
                command.authUserId(), command.email(), command.displayName(),
                command.phoneNumber(), command.city(), now);
        applyLatestPendingStatusEvent(profile);
        profile = profiles.save(profile);

        preferences.save(UserPreference.createDefault(profile.id(), locale));
        UserTrustProfile trust = trustProfiles.save(UserTrustProfile.createDefault(profile.id()));
        trustHistory.save(UserTrustScoreHistory.record(
                profile.id(), null, trust.trustScore(), UserTrustScoreHistory.REASON_INITIAL, now));

        outbox.append(UserProfileCreatedEvent.of(profile.id(), profile.authUserId(), now));
        return profile;
    }

    /**
     * Idempotent handler for the auth-service {@code UserRegistered} event: creates a
     * default profile if none exists yet. Deduplicated by {@code eventId} via the inbox
     * (ai-context/06) so at-least-once Kafka redelivery is safe; the {@code
     * existsByAuthUserId} guard additionally tolerates a missing/duplicate inbox row.
     * Runs in the surrounding transaction so the profile and the inbox record commit
     * together. Invoked by the Kafka consumer in {@code infrastructure.messaging}.
     *
     * <p>The profile takes the name typed at registration when the event carries one that is valid by the
     * profile's own name rule. Otherwise (an older auth-service, or a name the rule refuses) it starts with a
     * neutral name in the registration language: never one taken from the e-mail address, which other
     * signed-in users can read on the public profile. A bad name never fails the event. A redelivered event
     * finds the profile and changes nothing, so a name the user changed later stays.
     */
    public void handleUserRegistered(UserRegisteredEvent event) {
        if (!claimEvent(event.eventId(), UserRegisteredEvent.TYPE)) {
            return; // already processed; skip redelivery
        }
        if (!admitWrite(event.userId())) {
            return;
        }
        Optional<UserProfile> existing = profiles.findByAuthUserId(event.userId());
        if (existing.isEmpty()) {
            PreferredLocale locale = PreferredLocale.parseOrDefault(event.locale());
            String displayName = UserProfile.isValidDisplayName(event.displayName())
                    ? event.displayName().strip()
                    : defaultDisplayName(event.userId(), locale);
            createProfile(new CreateProfileCommand(event.userId(), event.email(), displayName, null, null), locale);
            return;
        }
        // #994 review N1: a UserRegistrationRestarted came first and created the profile without an address. Its
        // name and language stay (they are the later registration's); only the address is filled in.
        UserProfile profile = existing.get();
        if (profile.fillMissingEmail(event.email())) {
            profiles.save(profile);
        }
    }

    /**
     * D-D3 amendment (e): auth-service started an unverified account's registration again. The profile takes the
     * name of that registration (stripped) when it is valid by the profile's name rule, otherwise the default
     * name, and the registration language. Missing profile (its {@code UserRegistered} never arrived): created
     * as {@link #handleUserRegistered} would, without an address. Inbox-deduplicated, so a replay changes nothing.
     * A late event (the user set the name or the language after it happened, or a later restart was applied
     * first) changes nothing either.
     * No {@code PreferredLocaleChanged} goes back: auth-service already holds this language.
     */
    public void handleUserRegistrationRestarted(UserRegistrationRestartedEvent event) {
        if (!claimEvent(event.eventId(), UserRegistrationRestartedEvent.TYPE)) {
            return;
        }
        if (!admitWrite(event.userId())) {
            return;
        }
        PreferredLocale locale = PreferredLocale.parseOrDefault(event.locale());
        String displayName = UserProfile.isValidDisplayName(event.displayName())
                ? event.displayName().strip()
                : defaultDisplayName(event.userId(), locale);
        Optional<UserProfile> existing = profiles.findByAuthUserId(event.userId());
        if (existing.isEmpty()) {
            UserProfile created = createProfile(
                    new CreateProfileCommand(event.userId(), null, displayName, null, null), locale);
            created.recordRegistrationRestart(event.occurredAt());
            profiles.save(created);
            return;
        }
        UserProfile profile = existing.get();
        if (profile.restartIsOutdated(event.occurredAt())) {
            // A late or reordered event: the user's own edit, or a later restart, already set the profile.
            log.info("Restarted registration older than the profile's name and language skipped; userId={}",
                    event.userId());
            return;
        }
        profile.update(displayName, null, null);
        profile.recordRegistrationRestart(event.occurredAt());
        profiles.save(profile);
        UserPreference preference = requirePreferences(profile.id());
        preference.update(null, null, locale);
        preferences.save(preference);
    }

    /**
     * Idempotent handler for moderation's {@code UserSuspended}: flips the profile's
     * account status to {@code SUSPENDED}. Auth credentials are not touched here
     * (ai-context/03). If the profile does not exist yet (the event raced ahead of
     * {@code UserRegistered} provisioning), the event is parked in
     * {@code pending_user_status_events} — never dropped — and applied when the
     * profile is created. Stale (out-of-order) events are ignored via
     * {@code occurredAt >= lastStatusEventAt}. Inbox-deduplicated; the pending row
     * and the inbox record commit in the same transaction.
     */
    public void handleUserSuspended(UserSuspendedEvent event) {
        if (!claimEvent(event.eventId(), UserSuspendedEvent.TYPE)) {
            return;
        }
        applyOrParkStatusEvent(event.eventId(), event.userId(), UserStatus.SUSPENDED,
                event.occurredAt(), event.caseId());
    }

    /**
     * Idempotent handler for moderation's {@code UserRestored}: flips the profile's
     * account status back to {@code ACTIVE}. Same never-lose / ordering semantics as
     * {@link #handleUserSuspended}.
     */
    public void handleUserRestored(UserRestoredEvent event) {
        if (!claimEvent(event.eventId(), UserRestoredEvent.TYPE)) {
            return;
        }
        applyOrParkStatusEvent(event.eventId(), event.userId(), UserStatus.ACTIVE,
                event.occurredAt(), event.caseId());
    }

    /**
     * Idempotent handler for gamification's {@code PointsEarned}: projects the
     * absolute {@code totalPoints} snapshot into the trust projection so
     * {@code /me/stats} and the public profile reflect real gamification state.
     * Inbox-deduplicated. The snapshot applies only if its {@code aggregateVersion} is newer
     * than the projected one, so a late, reordered or redriven event never regresses it (U12).
     * A missing profile (event raced ahead of provisioning) is logged and skipped; the next
     * versioned snapshot after provisioning brings the projection up to date.
     */
    public void handlePointsEarned(PointsEarnedEvent event) {
        if (!claimEvent(event.eventId(), PointsEarnedEvent.TYPE)) {
            return;
        }
        profileIdFor(event.userId(), event.eventId()).ifPresent(profileId ->
                trustProfiles.projectTotalPoints(profileId, event.totalPoints(), event.aggregateVersion()));
    }

    /**
     * Idempotent handler for gamification's {@code PointsDeducted}; see {@link #handlePointsEarned}.
     * A deduction is a newer snapshot like any other, so it lowers the projection.
     */
    public void handlePointsDeducted(PointsDeductedEvent event) {
        if (!claimEvent(event.eventId(), PointsDeductedEvent.TYPE)) {
            return;
        }
        profileIdFor(event.userId(), event.eventId()).ifPresent(profileId ->
                trustProfiles.projectTotalPoints(profileId, event.totalPoints(), event.aggregateVersion()));
    }

    /**
     * Idempotent handler for gamification's {@code UserLevelChanged}: projects the
     * new level and its points snapshot. Level and points follow separate versions: an older
     * level change that arrives after a newer points event still sets the level, but not the
     * older total.
     */
    public void handleUserLevelChanged(UserLevelChangedEvent event) {
        if (!claimEvent(event.eventId(), UserLevelChangedEvent.TYPE)) {
            return;
        }
        profileIdFor(event.userId(), event.eventId()).ifPresent(profileId -> {
            trustProfiles.projectLevel(profileId, event.newLevel(), event.aggregateVersion());
            trustProfiles.projectTotalPoints(profileId, event.totalPoints(), event.aggregateVersion());
        });
    }

    /**
     * Idempotent handler for gamification's {@code TrustScoreUpdated}: projects the
     * absolute score (band derived from it) when its version is newer than the projected one,
     * and appends an audit row to {@code user_trust_score_history} with the gamification rule
     * key as reason. The history records every event, including one that arrives late.
     */
    public void handleTrustScoreUpdated(TrustScoreUpdatedEvent event) {
        if (!claimEvent(event.eventId(), TrustScoreUpdatedEvent.TYPE)) {
            return;
        }
        profileIdFor(event.userId(), event.eventId()).ifPresent(profileId -> {
            trustProfiles.projectTrustScore(profileId, event.newScore(), TrustBand.forScore(event.newScore()),
                    event.aggregateVersion());
            trustHistory.save(UserTrustScoreHistory.record(
                    profileId, event.previousScore(), event.newScore(),
                    event.reason(), event.occurredAt()));
        });
    }

    private boolean claimEvent(UUID eventId, String eventType) {
        return inbox.tryClaim(eventId, eventType, clock.instant());
    }

    /**
     * Resolves the profile behind a gamification event's {@code userId}
     * (= platform-wide authUserId). Empty when the profile has not been provisioned
     * yet; snapshots are absolute and versioned, so a later event brings the projection up to date.
     */
    private Optional<UUID> profileIdFor(UUID authUserId, UUID eventId) {
        if (!admitWrite(authUserId)) {
            return Optional.empty();
        }
        Optional<UserProfile> profile = profiles.findByAuthUserId(authUserId);
        if (profile.isEmpty()) {
            log.warn("Skipping gamification event {} for not-yet-provisioned user {}", eventId, authUserId);
            return Optional.empty();
        }
        return Optional.of(profile.get().id());
    }

    /**
     * Applies a moderation status event to an existing profile (ordering-guarded), or
     * parks it as a pending event when no profile exists yet so it survives until
     * provisioning. Both paths run in the caller's transaction, so the inbox row is
     * only committed together with the applied/parked state.
     */
    private void applyOrParkStatusEvent(UUID eventId, UUID authUserId, UserStatus targetStatus,
                                        Instant occurredAt, UUID caseId) {
        if (!admitWrite(authUserId)) {
            return;
        }
        Optional<UserProfile> existing = profiles.findByAuthUserId(authUserId);
        if (existing.isPresent()) {
            UserProfile profile = existing.get();
            boolean applied = targetStatus == UserStatus.SUSPENDED
                    ? profile.suspend(occurredAt)
                    : profile.restore(occurredAt);
            if (applied) {
                profiles.save(profile);
            } else {
                log.info("Ignoring stale {} status event {} for user {} (occurredAt {} < lastStatusEventAt {})",
                        targetStatus, eventId, authUserId, occurredAt, profile.lastStatusEventAt());
            }
            return;
        }
        pendingStatusEvents.save(PendingUserStatusEvent.of(
                eventId, authUserId, targetStatus, occurredAt, caseId, clock.instant()));
        log.info("Parked pending {} status event {} for not-yet-provisioned user {}",
                targetStatus, eventId, authUserId);
    }

    /**
     * Applies the latest pending moderation status event (by {@code occurredAt}) to a
     * profile being provisioned, then clears the user's pending rows. No-op when none
     * are pending.
     */
    private void applyLatestPendingStatusEvent(UserProfile profile) {
        var pending = pendingStatusEvents.findByAuthUserId(profile.authUserId());
        if (pending.isEmpty()) {
            return;
        }
        PendingUserStatusEvent latest = pending.stream()
                .max(Comparator.comparing(PendingUserStatusEvent::occurredAt)
                        .thenComparing(PendingUserStatusEvent::recordedAt))
                .orElseThrow();
        boolean applied = latest.targetStatus() == UserStatus.SUSPENDED
                ? profile.suspend(latest.occurredAt())
                : profile.restore(latest.occurredAt());
        if (applied) {
            log.info("Applied pending {} status event {} to newly provisioned user {}",
                    latest.targetStatus(), latest.id(), profile.authUserId());
        }
        pendingStatusEvents.deleteByAuthUserId(profile.authUserId());
    }

    @Transactional(readOnly = true)
    public UserProfile getMyProfile(UUID authUserId) {
        return requireProfile(authUserId);
    }

    /**
     * Resolves the live account status for the gateway's per-request enforcement
     * check. Returns only id + status (no profile data). Throws
     * {@link UserErrorCode#PROFILE_NOT_FOUND} (→ 404) when no profile exists yet, so
     * the gateway treats an unprovisioned/unknown account as non-active (fail closed).
     */
    @Transactional(readOnly = true)
    public AccountStatusView getAccountStatus(UUID authUserId) {
        return AccountStatusView.of(requireProfile(authUserId));
    }

    public UserProfile updateMyProfile(UUID authUserId, UpdateProfileCommand command) {
        UserProfile profile = requireProfile(authUserId);
        String previousName = profile.displayName();
        profile.update(command.displayName(), command.phoneNumber(), command.city());
        if (!profile.displayName().equals(previousName)) {
            profile.recordUserEdit(clock.instant());
        }
        return profiles.save(profile);
    }

    @Transactional(readOnly = true)
    public UserPreference getMyPreferences(UUID authUserId) {
        return requirePreferences(requireProfile(authUserId).id());
    }

    public UserPreference updateMyPreferences(UUID authUserId, UpdatePreferencesCommand command) {
        UserProfile profile = requireProfile(authUserId);
        UserPreference preference = requirePreferences(profile.id());
        boolean notificationsWereEnabled = preference.notificationsEnabled();
        PreferredLocale previousLocale = preference.preferredLocale();
        preference.update(command.preferredRadiusMeters(), command.notificationsEnabled(), command.preferredLocale());
        UserPreference saved = preferences.save(preference);
        if (saved.notificationsEnabled() != notificationsWereEnabled) {
            // notification-service gates every push on this switch (#666): tell it, in this transaction.
            outbox.append(NotificationsSwitchChangedEvent.of(authUserId, saved.notificationsEnabled(), clock.instant()));
        }
        if (saved.preferredLocale() != previousLocale) {
            profile.recordUserEdit(clock.instant());
            profiles.save(profile);
            // The account language outside this service (auth-service e-mails) follows the app language.
            outbox.append(PreferredLocaleChangedEvent.of(authUserId, saved.preferredLocale().code(), clock.instant()));
        }
        return saved;
    }

    @Transactional(readOnly = true)
    public UserPreference getMySmartReturn(UUID authUserId) {
        UserProfile profile = requireProfile(authUserId);
        UserPreference preference = requirePreferences(profile.id());
        return todayView(applyDualReadHome(profile.id(), preference));
    }

    /** The local day of the Smart Return zone that {@code clock} is in now (#717). */
    private LocalDate smartReturnToday() {
        return LocalDate.ofInstant(clock.instant(), smartReturnZone);
    }

    /**
     * What the user sees on today's local day: {@link UserPreference#rollOverToday}, which keeps today's
     * answer or plan only if the user has answered for today by {@link UserPreference#answersFor} (#717,
     * #770). The morning-prompt claim applies the same rule, so the apps ask on the days the push does.
     */
    private UserPreference todayView(UserPreference preference) {
        preference.rollOverToday(smartReturnToday());
        return preference;
    }

    public UserPreference updateMySmartReturnSettings(UUID authUserId, UpdateSmartReturnSettingsCommand command) {
        UserProfile profile = requireProfile(authUserId);
        UserPreference preference = requirePreferences(profile.id());
        if (command.clearHome()) {
            if (Boolean.TRUE.equals(command.enabled())) {
                throw new IllegalArgumentException("clearHome cannot be combined with enabled=true");
            }
            if (command.homeLatitude() != null || command.homeLongitude() != null || command.homeLabel() != null) {
                throw new IllegalArgumentException("clearHome cannot be combined with home values");
            }
        }
        boolean wasEnabled = preference.smartReturnEnabled();
        preference.updateSmartReturnSettings(command.enabled(), command.homeLatitude(), command.homeLongitude(),
                command.homeLabel(), command.defaultReturnTime(), command.reminderLeadMinutes());
        if (!wasEnabled && preference.smartReturnEnabled()) {
            smartReturnMetrics.recordEnabled();
        }
        if (command.clearHome()) {
            preference.clearHomeLocation();
            preference.clearTodayPlan();
            if (savedPlaces != null) {
                // The saved HOME place is read before the legacy columns, so it goes in the same transaction.
                savedPlaces.deleteHomeOf(profile.id());
            }
        }
        UserPreference saved = preferences.save(preference);
        if (savedPlaces != null && saved.hasHomeLocation()) {
            savedPlaces.mirrorLegacyHomeToSavedPlace(
                    profile.id(), saved.homeLatitude(), saved.homeLongitude(), saved.homeLabel());
        }
        return todayView(applyDualReadHome(profile.id(), saved));
    }

    public UserPreference markSmartReturnLeftByCar(UUID authUserId, SmartReturnReturnTimeCommand command) {
        UserPreference preference = requirePreferences(requireProfile(authUserId).id());
        preference.answerLeftByCar(command.expectedReturnAt(), clock.instant(), smartReturnZone);
        smartReturnMetrics.recordPromptAnswer("left_by_car");
        return todayView(preferences.save(preference));
    }

    public UserPreference markSmartReturnNotByCar(UUID authUserId) {
        UserPreference preference = requirePreferences(requireProfile(authUserId).id());
        preference.answerNotByCar(clock.instant(), smartReturnZone);
        smartReturnMetrics.recordPromptAnswer("not_by_car");
        return todayView(preferences.save(preference));
    }

    public UserPreference updateSmartReturnTime(UUID authUserId, SmartReturnReturnTimeCommand command) {
        UserPreference preference = requirePreferences(requireProfile(authUserId).id());
        preference.editReturnTime(command.expectedReturnAt(), clock.instant(), smartReturnZone);
        return todayView(preferences.save(preference));
    }

    public UserPreference cancelSmartReturnToday(UUID authUserId) {
        UserPreference preference = requirePreferences(requireProfile(authUserId).id());
        preference.cancelToday(clock.instant(), smartReturnZone);
        smartReturnMetrics.recordPromptAnswer("cancelled");
        return todayView(preferences.save(preference));
    }

    /**
     * Goes on behind {@code after}, the user a claim handed out last, instead of passing over everyone again who has
     * the prompt already. Without one, or when that user is gone by now, it begins at the front.
     */
    public List<SmartReturnPromptCandidate> claimDueSmartReturnPrompts(LocalDate promptDate, UUID after, int limit) {
        if (limit < 1 || limit > 500) {
            throw new IllegalArgumentException("limit must be between 1 and 500");
        }
        UUID afterProfileId = Optional.ofNullable(after)
                .flatMap(profiles::findByAuthUserId)
                .map(UserProfile::id)
                .orElse(null);
        return preferences.claimDueSmartReturnPrompts(promptDate, afterProfileId, limit).stream()
                .map(preference -> {
                    preference.markPromptSent(promptDate);
                    UserPreference saved = preferences.save(preference);
                    return new SmartReturnPromptCandidate(requireProfileById(saved.userProfileId()).authUserId());
                })
                .toList();
    }

    public List<SmartReturnCheckCandidate> claimDueSmartReturnChecks(Instant now, int limit) {
        if (limit < 1 || limit > 500) {
            throw new IllegalArgumentException("limit must be between 1 and 500");
        }
        // Never a plan of a local day before the one `now` is in: an earlier day's plan is never checked (#717).
        LocalDate today = LocalDate.ofInstant(now, smartReturnZone);
        Instant dayStart = today.atStartOfDay(smartReturnZone).toInstant();
        return preferences.claimDueSmartReturnChecks(now, today, dayStart, limit).stream()
                .map(preference -> {
                    boolean claimRetried =
                            preference.smartReturnTodayStatus() == SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS;
                    preference.claimReturnCheck(now, now.plusSeconds(SMART_RETURN_CLAIM_TTL_SECONDS));
                    UserPreference saved = preferences.save(preference);
                    UserProfile profile = requireProfileById(saved.userProfileId());
                    double homeLat = saved.homeLatitude();
                    double homeLng = saved.homeLongitude();
                    String homeLabel = saved.homeLabel();
                    if (savedPlaces != null) {
                        var resolved = savedPlaces.resolveHome(saved.userProfileId(), saved);
                        if (resolved.isPresent()) {
                            homeLat = resolved.get().latitude();
                            homeLng = resolved.get().longitude();
                            homeLabel = resolved.get().label();
                        }
                    }
                    return new SmartReturnCheckCandidate(profile.authUserId(), homeLat,
                            homeLng, homeLabel, saved.preferredRadiusMeters(),
                            saved.todayExpectedReturnAt(), claimRetried, saved.todayReturnCheckClaimedAt());
                })
                .toList();
    }

    /**
     * Completes the return check claimed at {@code claimedAt}, the instant its candidate carried. It applies
     * only while that claim is still the plan's current claim, by {@link UserPreference#completeReturnCheck}
     * (#787); otherwise nothing changes. Without {@code claimedAt}, from an older notification-service, it
     * applies as before. A profile erased since the claim has nothing left to complete, so that completion
     * is ignored too rather than failing the scheduler's batch.
     */
    public void completeSmartReturnCheck(UUID authUserId, Instant claimedAt, boolean notificationSent,
                                         Instant completedAt) {
        Optional<UserProfile> profile = admitWrite(authUserId)
                ? profiles.findByAuthUserId(authUserId)
                : Optional.empty();
        if (profile.isEmpty()) {
            log.info("Ignored a Smart Return check completion: the profile no longer exists");
            return;
        }
        UserPreference preference = requirePreferences(profile.get().id());
        if (!preference.completeReturnCheck(claimedAt, notificationSent, completedAt)) {
            log.info("Ignored a Smart Return check completion: its claim is no longer the plan's current claim");
            return;
        }
        preferences.save(preference);
    }

    /** The vehicle profile is optional; absence is a valid (empty) result. */
    @Transactional(readOnly = true)
    public Optional<UserVehicleProfile> getMyVehicle(UUID authUserId) {
        return vehicles.findByUserProfileId(requireProfile(authUserId).id());
    }

    public UserVehicleProfile upsertMyVehicle(UUID authUserId, UpsertVehicleCommand command) {
        UUID profileId = requireProfile(authUserId).id();
        UserVehicleProfile vehicle = vehicles.findByUserProfileId(profileId)
                .map(existing -> {
                    existing.replace(command.vehicleType(), command.plate());
                    return existing;
                })
                .orElseGet(() -> UserVehicleProfile.create(profileId, command.vehicleType(), command.plate()));
        return vehicles.save(vehicle);
    }

    @Transactional(readOnly = true)
    public UserTrustProfile getMyStats(UUID authUserId) {
        return requireTrustProfile(requireProfile(authUserId).id());
    }

    /**
     * Looks up another user's public profile by their platform-wide id, which is
     * the {@code authUserId} — never the internal {@code user_profiles.id}
     * (ai-context/03: services reference each other by the shared identity).
     */
    @Transactional(readOnly = true)
    public PublicProfileView getPublicProfile(UUID authUserId) {
        UserProfile profile = requireProfile(authUserId);
        return PublicProfileView.of(profile, requireTrustProfile(profile.id()));
    }

    private boolean admitWrite(UUID authUserId) {
        if (ownerFence != null) {
            return ownerFence.admitWrite(authUserId);
        }
        // Framework-free constructor is used only by unit tests.
        return erasureTombstones == null || !erasureTombstones.existsById(authUserId);
    }

    private UserProfile requireProfile(UUID authUserId) {
        if (!admitWrite(authUserId)) {
            throw new UserException(UserErrorCode.PROFILE_NOT_FOUND);
        }
        return profiles.findByAuthUserId(authUserId)
                .orElseThrow(() -> new UserException(UserErrorCode.PROFILE_NOT_FOUND));
    }

    private UserProfile requireProfileById(UUID profileId) {
        return profiles.findById(profileId)
                .orElseThrow(() -> new UserException(UserErrorCode.PROFILE_NOT_FOUND));
    }

    private UserPreference requirePreferences(UUID userProfileId) {
        return preferences.findByUserProfileId(userProfileId)
                .orElseThrow(() -> new UserException(UserErrorCode.PROFILE_NOT_FOUND));
    }

    private UserTrustProfile requireTrustProfile(UUID userProfileId) {
        return trustProfiles.findByUserProfileId(userProfileId)
                .orElseThrow(() -> new UserException(UserErrorCode.PROFILE_NOT_FOUND));
    }

    private UserPreference applyDualReadHome(UUID profileId, UserPreference preference) {
        if (savedPlaces == null) {
            return preference;
        }
        savedPlaces.resolveHome(profileId, preference).ifPresent(resolved ->
                preference.mirrorHomeLocation(resolved.latitude(), resolved.longitude(), resolved.label()));
        return preference;
    }

    /** "Sürücü" or "Driver" and the first 4 id characters, as the apps' anonymous leaderboard labels a user. */
    static String defaultDisplayName(UUID authUserId, PreferredLocale locale) {
        String shortId = authUserId.toString().replace("-", "").substring(0, 4).toUpperCase(Locale.ROOT);
        return (locale == PreferredLocale.EN ? "Driver " : "Sürücü ") + shortId;
    }
}
