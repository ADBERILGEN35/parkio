package com.parkio.user.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.user.application.command.CreateProfileCommand;
import com.parkio.user.application.command.SmartReturnReturnTimeCommand;
import com.parkio.user.application.command.UpdatePreferencesCommand;
import com.parkio.user.application.command.UpdateProfileCommand;
import com.parkio.user.application.command.UpdateSmartReturnSettingsCommand;
import com.parkio.user.application.command.UpsertVehicleCommand;
import com.parkio.user.application.event.UserRegisteredEvent;
import com.parkio.user.application.event.UserRegistrationRestartedEvent;
import com.parkio.user.application.event.UserRestoredEvent;
import com.parkio.user.application.event.UserSuspendedEvent;
import com.parkio.user.application.port.InboxEventRepository;
import com.parkio.user.application.port.OutboxEventAppender;
import com.parkio.user.application.port.PendingUserStatusEventRepository;
import com.parkio.user.application.port.UserPreferenceRepository;
import com.parkio.user.application.port.UserProfileRepository;
import com.parkio.user.application.port.UserTrustProfileRepository;
import com.parkio.user.application.port.UserTrustScoreHistoryRepository;
import com.parkio.user.application.port.UserVehicleProfileRepository;
import com.parkio.user.application.result.AccountStatusView;
import com.parkio.user.application.result.PublicProfileView;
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
import com.parkio.user.domain.VehicleType;
import com.parkio.user.domain.event.NotificationsSwitchChangedEvent;
import com.parkio.user.domain.event.PreferredLocaleChangedEvent;
import com.parkio.user.domain.event.UserProfileCreatedEvent;
import com.parkio.user.domain.exception.InvalidFieldException;
import com.parkio.user.domain.exception.UserErrorCode;
import com.parkio.user.domain.exception.UserException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * Behavioural unit tests for {@link UserApplicationService} using in-memory fake
 * ports — no Spring context, no database.
 */
class UserApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-06T12:00:00Z");

    private FakeUserProfileRepository profiles;
    private FakeUserPreferenceRepository preferences;
    private FakeUserVehicleProfileRepository vehicles;
    private FakeUserTrustProfileRepository trustProfiles;
    private FakeUserTrustScoreHistoryRepository trustHistory;
    private FakeOutboxEventAppender outbox;
    private FakeInboxEventRepository inbox;
    private FakePendingUserStatusEventRepository pendingStatusEvents;
    private SimpleMeterRegistry meterRegistry;
    private UserApplicationService service;

    @BeforeEach
    void setUp() {
        profiles = new FakeUserProfileRepository();
        preferences = new FakeUserPreferenceRepository();
        vehicles = new FakeUserVehicleProfileRepository();
        trustProfiles = new FakeUserTrustProfileRepository();
        trustHistory = new FakeUserTrustScoreHistoryRepository();
        outbox = new FakeOutboxEventAppender();
        inbox = new FakeInboxEventRepository();
        pendingStatusEvents = new FakePendingUserStatusEventRepository();
        meterRegistry = new SimpleMeterRegistry();
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        service = new UserApplicationService(profiles, preferences, vehicles, trustProfiles,
                trustHistory, outbox, inbox, pendingStatusEvents, clock, new SmartReturnMetrics(meterRegistry));
    }

    private CreateProfileCommand command(UUID authUserId) {
        return new CreateProfileCommand(authUserId, "owner@example.com", "Jane Driver", "+905551112233", "Istanbul");
    }

    @Test
    void createProfileInitialisesDefaultsAndOutboxEvent() {
        UUID authUserId = UUID.randomUUID();

        UserProfile profile = service.createProfile(command(authUserId));

        assertThat(profile.authUserId()).isEqualTo(authUserId);
        assertThat(profile.displayName()).isEqualTo("Jane Driver");
        assertThat(profile.status()).isEqualTo(UserStatus.ACTIVE);

        UserPreference pref = preferences.findByUserProfileId(profile.id()).orElseThrow();
        assertThat(pref.preferredRadiusMeters()).isEqualTo(UserPreference.DEFAULT_RADIUS_METERS);
        assertThat(pref.notificationsEnabled()).isTrue();

        UserTrustProfile trust = trustProfiles.findByUserProfileId(profile.id()).orElseThrow();
        assertThat(trust.trustScore()).isEqualTo(100);
        assertThat(trust.trustBand()).isEqualTo(TrustBand.HIGH_TRUST);
        assertThat(trust.totalPoints()).isZero();
        assertThat(trust.currentLevel()).isEqualTo(1);

        assertThat(trustHistory.entries).singleElement().satisfies(h -> {
            assertThat(h.previousScore()).isNull();
            assertThat(h.newScore()).isEqualTo(100);
            assertThat(h.reason()).isEqualTo(UserTrustScoreHistory.REASON_INITIAL);
        });

        assertThat(outbox.events).singleElement()
                .extracting(UserProfileCreatedEvent::authUserId).isEqualTo(authUserId);
    }

    @Test
    void createProfileRejectsDuplicate() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        assertThatThrownBy(() -> service.createProfile(command(authUserId)))
                .isInstanceOf(UserException.class)
                .extracting(e -> ((UserException) e).errorCode())
                .isEqualTo(UserErrorCode.PROFILE_ALREADY_EXISTS);
    }

    @Test
    void handleUserRegisteredCreatesDefaultProfileIdempotently() {
        UUID authUserId = UUID.randomUUID();
        UserRegisteredEvent event = new UserRegisteredEvent(UUID.randomUUID(), authUserId, "john.doe@example.com", NOW);

        service.handleUserRegistered(event);
        service.handleUserRegistered(event); // redelivery must be a no-op

        assertThat(profiles.byId).hasSize(1);
        UserProfile profile = profiles.findByAuthUserId(authUserId).orElseThrow();
        assertThat(profile.displayName()).doesNotContainIgnoringCase("john").doesNotContainIgnoringCase("doe");
        assertThat(profile.status()).isEqualTo(UserStatus.ACTIVE);
        assertThat(inbox.claimed).contains(event.eventId());
    }

    /**
     * D-D3 amendment (e), test 8: a restarted registration sets the profile's name and language; a replay of the
     * same event changes nothing (a name changed since stays); a null name gives the default name.
     */
    @Test
    void aRestartedRegistrationSetsTheNameAndLanguageOnceAndANullNameGivesTheDefault() {
        UUID authUserId = UUID.fromString("3c4d5e6f-0000-4000-8000-000000000006");
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "restart@example.com", NOW, "tr", "First Name"));
        UserRegistrationRestartedEvent named = new UserRegistrationRestartedEvent(
                UUID.randomUUID(), authUserId, "  Second Name  ", "en", NOW.plusSeconds(60));

        service.handleUserRegistrationRestarted(named);

        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Second Name");
        assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.EN);
        assertThat(service.getMyProfile(authUserId).email()).isEqualTo("restart@example.com");

        service.updateMyProfile(authUserId, new UpdateProfileCommand("Changed Later", null, null));
        service.handleUserRegistrationRestarted(named); // replay
        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Changed Later");

        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), authUserId, null, "tr", NOW.plusSeconds(120)));
        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Sürücü 3C4D");
        assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.TR);
        assertThat(profiles.byId).hasSize(1);
    }

    /**
     * Review of #994: a restart that arrives after the user changed the name or the language, and happened before
     * that change, leaves both as the user set them. The edits are made at the service clock (NOW).
     */
    @Test
    void aLateRestartNeverOverwritesANameOrLanguageTheUserSetAfterIt() {
        UUID named = UUID.fromString("5e6f7081-0000-4000-8000-000000000008");
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), named, "late-name@example.com", NOW.minusSeconds(600), "tr", "First Name"));
        service.updateMyProfile(named, new UpdateProfileCommand("Chosen Name", null, null));

        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), named, "Older Name", "en", NOW.minusSeconds(60)));

        assertThat(service.getMyProfile(named).displayName()).isEqualTo("Chosen Name");
        assertThat(service.getMyPreferences(named).preferredLocale()).isEqualTo(PreferredLocale.TR);

        UUID localised = UUID.fromString("6f708192-0000-4000-8000-000000000009");
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), localised, "late-locale@example.com", NOW.minusSeconds(600), "tr", "First Name"));
        service.updateMyPreferences(localised, new UpdatePreferencesCommand(null, null, PreferredLocale.EN));

        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), localised, null, "tr", NOW.minusSeconds(60)));

        assertThat(service.getMyPreferences(localised).preferredLocale()).isEqualTo(PreferredLocale.EN);
        assertThat(service.getMyProfile(localised).displayName()).isEqualTo("First Name");
    }

    /**
     * #994 review N3: restarts arriving out of order. X's same-password restart R1 carries a typed name; the
     * owner's clear R2, later, carries none. When R1 arrives after R2 it is older than what the profile shows and
     * changes nothing: the owner's profile keeps the default name and R2's language.
     */
    @Test
    void aRestartOlderThanTheLastAppliedOneChangesNothing() {
        UUID authUserId = UUID.fromString("92a3b4c5-0000-4000-8000-00000000000c");
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "reorder@example.com", NOW.minusSeconds(600), "tr", null));
        UserRegistrationRestartedEvent strangersNamed = new UserRegistrationRestartedEvent(
                UUID.randomUUID(), authUserId, "Evil Name", "en", NOW.minusSeconds(120));
        UserRegistrationRestartedEvent ownersClear = new UserRegistrationRestartedEvent(
                UUID.randomUUID(), authUserId, null, "tr", NOW.minusSeconds(60));

        service.handleUserRegistrationRestarted(ownersClear);
        service.handleUserRegistrationRestarted(strangersNamed);

        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Sürücü 92A3");
        assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.TR);

        UUID created = UUID.fromString("a3b4c5d6-0000-4000-8000-00000000000d");
        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), created, null, "en", NOW.minusSeconds(60)));
        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), created, "Evil Name", "tr", NOW.minusSeconds(120)));
        assertThat(service.getMyProfile(created).displayName()).isEqualTo("Driver A3B4");
        assertThat(service.getMyPreferences(created).preferredLocale()).isEqualTo(PreferredLocale.EN);
    }

    /**
     * #994 review S2: X's named restart and the owner's clear overlapped; auth applied X's first and the owner's
     * last, and now stamps each after the row lock, so the clear carries the later occurredAt even though its
     * request started first. In relay order and in commit order alike the owner's state wins.
     */
    @Test
    void theClearAuthAppliedLastWinsInEitherDeliveryOrder() {
        for (UUID authUserId : List.of(UUID.fromString("92a3b4c5-0000-4000-8000-0000000000c3"),
                UUID.fromString("92a3b4c5-0000-4000-8000-0000000000c4"))) {
            service.handleUserRegistered(new UserRegisteredEvent(
                    UUID.randomUUID(), authUserId, authUserId + "@example.com", NOW.minusSeconds(600), "tr", null));
            UserRegistrationRestartedEvent strangersNamed = new UserRegistrationRestartedEvent(
                    UUID.randomUUID(), authUserId, "Evil Name", "en", NOW.minusSeconds(60));
            UserRegistrationRestartedEvent ownersClear = new UserRegistrationRestartedEvent(
                    UUID.randomUUID(), authUserId, null, "tr", NOW.minusSeconds(60).plusMillis(10));
            boolean relayOrder = authUserId.toString().endsWith("c3");
            service.handleUserRegistrationRestarted(relayOrder ? strangersNamed : ownersClear);
            service.handleUserRegistrationRestarted(relayOrder ? ownersClear : strangersNamed);

            assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Sürücü 92A3");
            assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.TR);
        }
    }

    /**
     * #994 review N1: whichever of UserRegistered and UserRegistrationRestarted arrives first, the profile ends
     * with the address of the first and the name and language of the restart.
     */
    @Test
    void theProfileEndsTheSameWhicheverRegistrationEventArrivesFirst() {
        UUID registeredFirst = UUID.fromString("708192a3-0000-4000-8000-00000000000a");
        UUID restartedFirst = UUID.fromString("8192a3b4-0000-4000-8000-00000000000b");

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), registeredFirst, "order-a@example.com", NOW, "tr", "First Name"));
        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), registeredFirst, "Second Name", "en", NOW.plusSeconds(60)));
        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), restartedFirst, "Second Name", "en", NOW.plusSeconds(60)));
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), restartedFirst, "order-b@example.com", NOW, "tr", "First Name"));

        for (UUID authUserId : List.of(registeredFirst, restartedFirst)) {
            assertThat(service.getMyProfile(authUserId).displayName()).as("%s", authUserId).isEqualTo("Second Name");
            assertThat(service.getMyPreferences(authUserId).preferredLocale()).as("%s", authUserId)
                    .isEqualTo(PreferredLocale.EN);
        }
        assertThat(service.getMyProfile(registeredFirst).email()).isEqualTo("order-a@example.com");
        assertThat(service.getMyProfile(restartedFirst).email()).isEqualTo("order-b@example.com");
    }

    /** D-D3 amendment (e): a restart whose UserRegistered never arrived creates the profile, without an address. */
    @Test
    void aRestartedRegistrationWithoutAProfileCreatesIt() {
        UUID authUserId = UUID.fromString("4d5e6f70-0000-4000-8000-000000000007");

        service.handleUserRegistrationRestarted(new UserRegistrationRestartedEvent(
                UUID.randomUUID(), authUserId, "\u0000Bad", "en", NOW));

        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Driver 4D5E");
        assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.EN);
        assertThat(service.getMyProfile(authUserId).email()).isNull();
    }

    @Test
    void theDefaultNameOfANewAccountIsNeutralAndNotTakenFromTheEmail() {
        UUID authUserId = UUID.fromString("a1b2c3d4-0000-4000-8000-000000000001");

        service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), authUserId, "ayse.yilmaz@example.com", NOW));

        UserProfile profile = profiles.findByAuthUserId(authUserId).orElseThrow();
        assertThat(profile.displayName()).isEqualTo("Sürücü A1B2");
        assertThat(profile.email()).isEqualTo("ayse.yilmaz@example.com");
    }

    @Test
    void anEnglishRegistrationGetsEnglishPreferencesAndAnEnglishDefaultName() {
        UUID authUserId = UUID.fromString("0f9e8d7c-0000-4000-8000-000000000002");

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "rider@example.com", NOW, "en"));

        assertThat(service.getMyPreferences(authUserId).preferredLocale()).isEqualTo(PreferredLocale.EN);
        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Driver 0F9E");
    }

    @Test
    void aValidNameTypedAtRegistrationBecomesTheProfileName() {
        UUID authUserId = UUID.randomUUID();

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "rider@example.com", NOW, "tr", "  Synthetic Rider  "));

        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Synthetic Rider");
    }

    @Test
    void aMissingOrInvalidRegistrationNameKeepsTheDefaultNameAndNeverFailsTheEvent() {
        UUID oneLetter = UUID.fromString("0f9e8d7c-0000-4000-8000-000000000003");
        UUID blank = UUID.fromString("1a2b3c4d-0000-4000-8000-000000000004");
        UUID tooLong = UUID.fromString("2b3c4d5e-0000-4000-8000-000000000005");

        service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), oneLetter, "a@example.com", NOW,
                "en", "A"));
        service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), blank, "b@example.com", NOW,
                "tr", "   "));
        service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), tooLong, "c@example.com", NOW,
                "tr", "n".repeat(51)));

        assertThat(service.getMyProfile(oneLetter).displayName()).isEqualTo("Driver 0F9E");
        assertThat(service.getMyProfile(blank).displayName()).isEqualTo("Sürücü 1A2B");
        assertThat(service.getMyProfile(tooLong).displayName()).isEqualTo("Sürücü 2B3C");
    }

    @Test
    void aRegistrationNameWithAControlCharacterCountsAsAbsentAndTheProfileIsStillCreated() {
        List<String> names = List.of("\u0000Ali Veli", "Ali Veli\u0007", "\u001fAli Veli", "Ali \u007fVeli",
                "Ali Veli\u0085", "Ali\u0000Veli");
        for (String name : names) {
            UUID authUserId = UUID.randomUUID();
            service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), authUserId,
                    "control@example.com", NOW, "en", name));

            // The profile exists and carries the default name, as if no name had been sent.
            assertThat(service.getMyProfile(authUserId).displayName()).as(name)
                    .isEqualTo(UserApplicationService.defaultDisplayName(authUserId, PreferredLocale.EN));
        }
    }

    @Test
    void aRedeliveredRegistrationDoesNotOverwriteANameTheUserChangedLater() {
        UUID authUserId = UUID.randomUUID();
        UserRegisteredEvent registered = new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "rider@example.com", NOW, "tr", "Typed Name");
        service.handleUserRegistered(registered);
        service.updateMyProfile(authUserId, new UpdateProfileCommand("Changed Later", null, null));

        service.handleUserRegistered(registered);
        // A copy with a new event id (a producer replay) finds the profile too.
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "rider@example.com", NOW, "tr", "Typed Name"));

        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Changed Later");
    }

    @Test
    void aRegistrationWithoutAKnownLocaleKeepsTheDefault() {
        UUID withoutLocale = UUID.randomUUID();
        UUID unknownLocale = UUID.randomUUID();

        service.handleUserRegistered(new UserRegisteredEvent(UUID.randomUUID(), withoutLocale, "a@example.com", NOW));
        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), unknownLocale, "b@example.com", NOW, "de"));

        assertThat(service.getMyPreferences(withoutLocale).preferredLocale()).isEqualTo(PreferredLocale.TR);
        assertThat(service.getMyPreferences(unknownLocale).preferredLocale()).isEqualTo(PreferredLocale.TR);
    }

    @Test
    void handleUserRegisteredSkipsWhenEventAlreadyInInbox() {
        UUID authUserId = UUID.randomUUID();
        UserRegisteredEvent event = new UserRegisteredEvent(UUID.randomUUID(), authUserId, "jane@example.com", NOW);
        inbox.tryClaim(event.eventId(), UserRegisteredEvent.TYPE, NOW); // already processed

        service.handleUserRegistered(event);

        assertThat(profiles.byId).isEmpty(); // dedup via inbox: no profile created
    }

    @Test
    void handleUserSuspendedThenRestoredFlipsStatusIdempotently() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));

        UserSuspendedEvent suspend = new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW);
        service.handleUserSuspended(suspend);
        service.handleUserSuspended(suspend); // redelivery — inbox no-op

        assertThat(profiles.byId.get(profile.id()).status()).isEqualTo(UserStatus.SUSPENDED);

        UserRestoredEvent restore = new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW);
        service.handleUserRestored(restore);

        assertThat(profiles.byId.get(profile.id()).status()).isEqualTo(UserStatus.ACTIVE);
    }

    @Test
    void suspendBeforeRegistrationIsParkedAndAppliedDuringProvisioning() {
        UUID authUserId = UUID.randomUUID();
        UserSuspendedEvent suspend = new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(60));

        service.handleUserSuspended(suspend); // profile does not exist yet

        assertThat(profiles.byId).isEmpty();
        assertThat(pendingStatusEvents.byId).hasSize(1); // parked, not lost
        assertThat(inbox.claimed).contains(suspend.eventId());

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "late@example.com", NOW));

        UserProfile profile = profiles.findByAuthUserId(authUserId).orElseThrow();
        assertThat(profile.status()).isEqualTo(UserStatus.SUSPENDED);
        assertThat(profile.lastStatusEventAt()).isEqualTo(NOW.minusSeconds(60));
        assertThat(pendingStatusEvents.byId).isEmpty(); // consumed
        assertThat(service.getAccountStatus(authUserId).status()).isEqualTo(UserStatus.SUSPENDED);
    }

    @Test
    void restoreBeforeRegistrationIsParkedAndAppliedDuringProvisioning() {
        UUID authUserId = UUID.randomUUID();
        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(120)));
        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(60)));

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "late@example.com", NOW));

        // The latest pending event by occurredAt (the restore) wins.
        UserProfile profile = profiles.findByAuthUserId(authUserId).orElseThrow();
        assertThat(profile.status()).isEqualTo(UserStatus.ACTIVE);
        assertThat(profile.lastStatusEventAt()).isEqualTo(NOW.minusSeconds(60));
        assertThat(pendingStatusEvents.byId).isEmpty();
    }

    @Test
    void latestPendingSuspensionWinsOverOlderRestoreDuringProvisioning() {
        UUID authUserId = UUID.randomUUID();
        // Out-of-order arrival: the newer suspension is consumed first.
        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(60)));
        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(120)));

        service.handleUserRegistered(new UserRegisteredEvent(
                UUID.randomUUID(), authUserId, "late@example.com", NOW));

        assertThat(profiles.findByAuthUserId(authUserId).orElseThrow().status())
                .isEqualTo(UserStatus.SUSPENDED);
    }

    @Test
    void staleRestoreDoesNotOverrideNewerSuspension() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));

        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW));
        // An older restore delivered late (out of order) must not lift the suspension.
        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(300)));

        assertThat(profiles.byId.get(profile.id()).status()).isEqualTo(UserStatus.SUSPENDED);
        assertThat(profiles.byId.get(profile.id()).lastStatusEventAt()).isEqualTo(NOW);
    }

    @Test
    void staleSuspendDoesNotOverrideNewerRestore() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));

        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW));
        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(300)));

        assertThat(profiles.byId.get(profile.id()).status()).isEqualTo(UserStatus.ACTIVE);
    }

    @Test
    void duplicateStatusEventIsIdempotent() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));
        UserSuspendedEvent suspend = new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW.minusSeconds(120));

        service.handleUserSuspended(suspend);
        service.handleUserRestored(new UserRestoredEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW));
        service.handleUserSuspended(suspend); // redelivery of the old suspend: inbox no-op

        assertThat(profiles.byId.get(profile.id()).status()).isEqualTo(UserStatus.ACTIVE);
    }

    @Test
    void getAccountStatusReturnsIdAndStatusForActiveUser() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        AccountStatusView view = service.getAccountStatus(authUserId);

        assertThat(view.userId()).isEqualTo(authUserId);
        assertThat(view.status()).isEqualTo(UserStatus.ACTIVE);
    }

    @Test
    void getAccountStatusReflectsSuspension() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), authUserId, UUID.randomUUID(), NOW));

        assertThat(service.getAccountStatus(authUserId).status()).isEqualTo(UserStatus.SUSPENDED);
    }

    @Test
    void getAccountStatusThrowsNotFoundWhenProfileMissing() {
        assertThatThrownBy(() -> service.getAccountStatus(UUID.randomUUID()))
                .isInstanceOf(UserException.class)
                .extracting(e -> ((UserException) e).errorCode())
                .isEqualTo(UserErrorCode.PROFILE_NOT_FOUND);
    }

    @Test
    void getMyProfileThrowsWhenMissing() {
        assertThatThrownBy(() -> service.getMyProfile(UUID.randomUUID()))
                .isInstanceOf(UserException.class)
                .extracting(e -> ((UserException) e).errorCode())
                .isEqualTo(UserErrorCode.PROFILE_NOT_FOUND);
    }

    @Test
    void updateMyProfileChangesProvidedFieldsOnly() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserProfile updated = service.updateMyProfile(authUserId,
                new UpdateProfileCommand("New Name", null, "Ankara"));

        assertThat(updated.displayName()).isEqualTo("New Name");
        assertThat(updated.city()).isEqualTo("Ankara");
        assertThat(updated.phoneNumber()).isEqualTo("+905551112233"); // unchanged
    }

    @Test
    void aPhoneNumberIsStoredNormalisedAndAMalformedOneIsAFieldError() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserProfile updated = service.updateMyProfile(authUserId,
                new UpdateProfileCommand(null, "0 (532) 111-22-33", null));
        assertThat(updated.phoneNumber()).isEqualTo("05321112233");

        assertThatThrownBy(() -> service.updateMyProfile(authUserId,
                new UpdateProfileCommand("Other Name", "telefon yok", null)))
                .isInstanceOfSatisfying(InvalidFieldException.class,
                        ex -> assertThat(ex.field()).isEqualTo("phoneNumber"));
        assertThat(service.getMyProfile(authUserId).displayName()).isEqualTo("Jane Driver");
    }

    @Test
    void aPhoneNumberStoredBeforeTheRuleDoesNotBlockSavingTheOtherFields() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        UserProfile stored = service.getMyProfile(authUserId);
        profiles.save(new UserProfile(stored.id(), stored.authUserId(), stored.email(), stored.displayName(),
                "telefon yok", stored.city(), stored.status(), stored.lastStatusEventAt(), stored.createdAt(),
                stored.version()));

        UserProfile updated = service.updateMyProfile(authUserId,
                new UpdateProfileCommand("New Name", " telefon yok ", null));

        assertThat(updated.displayName()).isEqualTo("New Name");
        assertThat(updated.phoneNumber()).isEqualTo("telefon yok");
    }

    @Test
    void updateMyPreferencesAppliesLocale() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserPreference updated = service.updateMyPreferences(authUserId,
                new UpdatePreferencesCommand(null, null, PreferredLocale.EN));

        assertThat(updated.preferredLocale()).isEqualTo(PreferredLocale.EN);
    }

    @Test
    void newProfilesDefaultToTurkishLocale() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserPreference prefs = service.getMyPreferences(authUserId);
        assertThat(prefs.preferredLocale()).isEqualTo(PreferredLocale.TR);
    }

    @Test
    void updateMyPreferencesAppliesChanges() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserPreference updated = service.updateMyPreferences(authUserId,
                new UpdatePreferencesCommand(2500, false, PreferredLocale.EN));

        assertThat(updated.preferredRadiusMeters()).isEqualTo(2500);
        assertThat(updated.notificationsEnabled()).isFalse();
        assertThat(updated.preferredLocale()).isEqualTo(PreferredLocale.EN);
    }

    /**
     * #666: notification-service gates every push on the switch, so each change is queued in the
     * outbox with the preference write. A change only: a repeat or a change of another field sends nothing.
     */
    @Test
    void eachNotificationsSwitchChangeIsQueuedForNotificationService() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(2500, null, null));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, false, null));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, false, PreferredLocale.EN));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, true, null));

        assertThat(outbox.switchEvents).extracting(NotificationsSwitchChangedEvent::notificationsEnabled)
                .containsExactly(false, true);
        assertThat(outbox.switchEvents).allSatisfy(event -> {
            assertThat(event.authUserId()).isEqualTo(authUserId);
            assertThat(event.occurredAt()).isEqualTo(NOW);
            assertThat(event.eventId()).isNotNull();
        });
    }

    /** The account language outside this service follows the app language: one event per change, none otherwise. */
    @Test
    void eachLanguageChangeIsQueuedForTheAccount() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, null, PreferredLocale.TR));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, null, PreferredLocale.EN));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(2500, false, null));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, null, PreferredLocale.EN));
        service.updateMyPreferences(authUserId, new UpdatePreferencesCommand(null, null, PreferredLocale.TR));

        assertThat(outbox.localeEvents).extracting(PreferredLocaleChangedEvent::preferredLocale)
                .containsExactly("en", "tr");
        assertThat(outbox.localeEvents).allSatisfy(event -> {
            assertThat(event.authUserId()).isEqualTo(authUserId);
            assertThat(event.occurredAt()).isEqualTo(NOW);
        });
    }

    @Test
    void updateMyPreferencesRejectsRadiusOutOfRange() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        assertThatThrownBy(() -> service.updateMyPreferences(authUserId,
                new UpdatePreferencesCommand(UserPreference.MAX_RADIUS_METERS + 1, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void smartReturnSettingsRequireHomeBeforeEnable() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        assertThatThrownBy(() -> service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, null, null, null, LocalTime.of(18, 30), 15)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Home location");
    }

    @Test
    void clearHomeRemovesTheStoredHomeAndKeepsTheOtherSettings() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 30));

        UserPreference cleared = service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, null, null, null, null, null, true));

        assertThat(cleared.smartReturnEnabled()).isFalse();
        assertThat(cleared.homeLatitude()).isNull();
        assertThat(cleared.homeLongitude()).isNull();
        assertThat(cleared.homeLabel()).isNull();
        assertThat(cleared.reminderLeadMinutes()).isEqualTo(30);
        assertThat(cleared.defaultReturnTime()).isEqualTo(LocalTime.of(18, 30));
        assertThat(service.getMySmartReturn(authUserId).hasHomeLocation()).isFalse();
    }

    @Test
    void clearHomeEndsTodaysPlanSoACheckInFlightRecordsNothingAndNoCheckFollows() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));
        Instant claimedAt = service.claimDueSmartReturnChecks(NOW, 10).get(0).claimedAt();

        UserPreference cleared = service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, null, null, null, null, null, true));
        service.completeSmartReturnCheck(authUserId, claimedAt, true, NOW.plusSeconds(5));

        assertThat(cleared.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(cleared.todayExpectedReturnAt()).isNull();
        UserPreference after = service.getMySmartReturn(authUserId);
        assertThat(after.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(after.todayNotificationSentAt()).isNull();
        assertThat(after.todayReturnCheckCompletedAt()).isNull();
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10)).isEmpty();
    }

    @Test
    void turningSmartReturnOffStillKeepsTheHome() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 30));

        UserPreference off = service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, null, null, null, null, null));

        assertThat(off.smartReturnEnabled()).isFalse();
        assertThat(off.homeLatitude()).isEqualTo(38.4237);
        assertThat(off.homeLabel()).isEqualTo("Konak");
    }

    @Test
    void clearHomeCannotBeCombinedWithEnablingOrANewHome() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 30));

        assertThatThrownBy(() -> service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, null, null, null, null, null, true)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, 38.5, 27.2, null, null, null, true)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(service.getMySmartReturn(authUserId).homeLatitude()).isEqualTo(38.4237);
    }

    @Test
    void clearHomeAlsoRemovesTheMirroredSavedHome() {
        SavedPlaceApplicationService savedPlaces = org.mockito.Mockito.mock(SavedPlaceApplicationService.class);
        UserApplicationService withSavedPlaces = new UserApplicationService(profiles, preferences, vehicles,
                trustProfiles, trustHistory, outbox, inbox, pendingStatusEvents, Clock.fixed(NOW, ZoneOffset.UTC),
                new SmartReturnMetrics(meterRegistry), savedPlaces, null, null, "Europe/Istanbul");
        UUID authUserId = UUID.randomUUID();
        UUID profileId = withSavedPlaces.createProfile(command(authUserId)).id();

        withSavedPlaces.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, null, null, null, null, null, true));

        org.mockito.Mockito.verify(savedPlaces).deleteHomeOf(profileId);
    }

    @Test
    void smartReturnTodayFlowStoresOnlyCurrentPlanState() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));

        UserPreference leftByCar = service.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(NOW.plusSeconds(3600)));

        assertThat(leftByCar.smartReturnTodayStatus()).isEqualTo(com.parkio.user.domain.SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(leftByCar.todayExpectedReturnAt()).isEqualTo(NOW.plusSeconds(3600));

        UserPreference cancelled = service.cancelSmartReturnToday(authUserId);
        assertThat(cancelled.smartReturnTodayStatus()).isEqualTo(com.parkio.user.domain.SmartReturnTodayStatus.CANCELLED);
        assertThat(cancelled.todayExpectedReturnAt()).isNull();
        assertThat(meterRegistry.counter("parkio.smart_return.morning_prompt_answers_total",
                "answer", "left_by_car").count()).isEqualTo(1.0);
        assertThat(meterRegistry.counter("parkio.smart_return.morning_prompt_answers_total",
                "answer", "cancelled").count()).isEqualTo(1.0);
    }

    @Test
    void smartReturnPromptClaimMarksPromptDateAndPreventsDuplicatePrompt() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        LocalDate promptDate = LocalDate.of(2026, 6, 6);

        assertThat(service.claimDueSmartReturnPrompts(promptDate, null, 10))
                .singleElement()
                .satisfies(c -> assertThat(c.userId()).isEqualTo(authUserId));
        assertThat(service.claimDueSmartReturnPrompts(promptDate, null, 10)).isEmpty();
    }

    @Test
    void smartReturnPromptClaimRequiresHomeLocationAndNotifications() {
        UUID noHomeUser = UUID.randomUUID();
        service.createProfile(command(noHomeUser));

        UUID notificationsOffUser = UUID.randomUUID();
        service.createProfile(command(notificationsOffUser));
        service.updateMySmartReturnSettings(notificationsOffUser,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.updateMyPreferences(notificationsOffUser, new UpdatePreferencesCommand(null, false, null));

        assertThat(service.claimDueSmartReturnPrompts(LocalDate.of(2026, 6, 6), null, 10)).isEmpty();
    }

    @Test
    void smartReturnReturnCheckClaimMarksInProgressWithoutCompleting() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        assertThat(service.claimDueSmartReturnChecks(NOW, 10))
                .singleElement()
                .satisfies(c -> {
                    assertThat(c.userId()).isEqualTo(authUserId);
                    assertThat(c.homeLatitude()).isEqualTo(38.4237);
                    assertThat(c.homeLongitude()).isEqualTo(27.1428);
                    assertThat(c.claimRetried()).isFalse();
                    assertThat(c.claimedAt()).isEqualTo(NOW);
                });
        assertThat(service.claimDueSmartReturnChecks(NOW, 10)).isEmpty();
        UserPreference claimed = service.getMySmartReturn(authUserId);
        assertThat(claimed.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS);
        assertThat(claimed.todayReturnCheckClaimedAt()).isEqualTo(NOW);
        assertThat(claimed.todayReturnCheckClaimExpiresAt()).isEqualTo(NOW.plusSeconds(300));
        assertThat(claimed.todayReturnCheckCompletedAt()).isNull();
    }

    @Test
    void smartReturnReturnCheckBecomesDueAtExpectedReturnMinusLeadMinutes() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        Instant expectedReturnAt = NOW.plusSeconds(3600);
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(expectedReturnAt));

        assertThat(service.claimDueSmartReturnChecks(expectedReturnAt.minusSeconds(901), 10)).isEmpty();
        assertThat(service.claimDueSmartReturnChecks(expectedReturnAt.minusSeconds(900), 10))
                .singleElement()
                .satisfies(c -> assertThat(c.expectedReturnAt()).isEqualTo(expectedReturnAt));
    }

    @Test
    void smartReturnExpiredClaimRetriesAfterCrashBeforeParkingSearch() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        assertThat(service.claimDueSmartReturnChecks(NOW, 10)).hasSize(1);
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(299), 10)).isEmpty();
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10))
                .singleElement()
                .satisfies(c -> assertThat(c.claimRetried()).isTrue());
    }

    @Test
    void smartReturnDuplicateSchedulerExecutionDoesNotDoubleClaimBeforeExpiry() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        assertThat(service.claimDueSmartReturnChecks(NOW, 10)).hasSize(1);
        assertThat(service.claimDueSmartReturnChecks(NOW, 10)).isEmpty();
    }

    @Test
    void smartReturnNotificationCompletionSendsOnceAndPreventsRetry() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        service.claimDueSmartReturnChecks(NOW, 10);
        service.completeSmartReturnCheck(authUserId, NOW, true, NOW.plusSeconds(5));

        UserPreference completed = service.getMySmartReturn(authUserId);
        assertThat(completed.todayNotificationSentAt()).isEqualTo(NOW.plusSeconds(5));
        assertThat(completed.todayReturnCheckCompletedAt()).isEqualTo(NOW.plusSeconds(5));
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10)).isEmpty();
    }

    @Test
    void smartReturnNoSpotsCompletionPreventsRetryWithoutNotificationTimestamp() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        service.claimDueSmartReturnChecks(NOW, 10);
        service.completeSmartReturnCheck(authUserId, NOW, false, NOW.plusSeconds(5));

        UserPreference completed = service.getMySmartReturn(authUserId);
        assertThat(completed.todayNotificationSentAt()).isNull();
        assertThat(completed.todayReturnCheckCompletedAt()).isEqualTo(NOW.plusSeconds(5));
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10)).isEmpty();
    }

    @Test
    void smartReturnCompletionAfterAnEditIsIgnoredSoTheEditedPlanGetsItsOwnCheck() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));
        Instant claimedAt = service.claimDueSmartReturnChecks(NOW, 10).get(0).claimedAt();

        // While the check runs, the user moves the return an hour later. Then the check completes.
        Instant movedTo = NOW.plusSeconds(3600);
        service.updateSmartReturnTime(authUserId, new SmartReturnReturnTimeCommand(movedTo));
        service.completeSmartReturnCheck(authUserId, claimedAt, true, NOW.plusSeconds(5));

        UserPreference edited = service.getMySmartReturn(authUserId);
        assertThat(edited.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(edited.todayExpectedReturnAt()).isEqualTo(movedTo);
        assertThat(edited.todayReturnCheckCompletedAt()).isNull();
        assertThat(edited.todayNotificationSentAt()).isNull();
        assertThat(service.claimDueSmartReturnChecks(movedTo.minusSeconds(900), 10))
                .singleElement()
                .satisfies(c -> {
                    assertThat(c.expectedReturnAt()).isEqualTo(movedTo);
                    assertThat(c.claimRetried()).isFalse();
                });
    }

    @Test
    void smartReturnCompletionWithoutItsClaimAppliesAsBefore() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));
        service.claimDueSmartReturnChecks(NOW, 10);

        // From a notification-service that does not send the claim back.
        service.completeSmartReturnCheck(authUserId, null, true, NOW.plusSeconds(5));

        UserPreference completed = service.getMySmartReturn(authUserId);
        assertThat(completed.todayReturnCheckCompletedAt()).isEqualTo(NOW.plusSeconds(5));
        assertThat(completed.todayNotificationSentAt()).isEqualTo(NOW.plusSeconds(5));
        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10)).isEmpty();
    }

    @Test
    void aCompletionForAProfileThatIsGoneIsIgnoredSoTheRestOfTheBatchGoesOn() {
        UUID erasedUser = UUID.randomUUID();

        service.completeSmartReturnCheck(erasedUser, NOW, true, NOW.plusSeconds(5));

        assertThat(profiles.byId).isEmpty();
    }

    @Test
    void smartReturnCancellationPreventsRetryOfInProgressClaim() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));

        service.claimDueSmartReturnChecks(NOW, 10);
        service.cancelSmartReturnToday(authUserId);

        assertThat(service.claimDueSmartReturnChecks(NOW.plusSeconds(301), 10)).isEmpty();
    }

    @Test
    void smartReturnDisabledFeaturePreventsScheduling() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428,
                        "Konak", LocalTime.of(18, 30), 15));
        service.markSmartReturnLeftByCar(authUserId, new SmartReturnReturnTimeCommand(NOW.plusSeconds(60)));
        service.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(false, null, null, null, null, null));

        assertThat(service.claimDueSmartReturnPrompts(LocalDate.of(2026, 6, 6), null, 10)).isEmpty();
        assertThat(service.claimDueSmartReturnChecks(NOW, 10)).isEmpty();
    }

    @Test
    void vehicleProfileIsEmptyUntilSetThenUpserted() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        assertThat(service.getMyVehicle(authUserId)).isEmpty();

        service.upsertMyVehicle(authUserId, new UpsertVehicleCommand(VehicleType.SEDAN, "34 abc 34"));
        UserVehicleProfile stored = service.getMyVehicle(authUserId).orElseThrow();
        assertThat(stored.vehicleType()).isEqualTo(VehicleType.SEDAN);
        assertThat(stored.plate()).isEqualTo("34ABC34"); // normalised: upper-case, no spaces

        service.upsertMyVehicle(authUserId, new UpsertVehicleCommand(VehicleType.SUV, null));
        UserVehicleProfile replaced = service.getMyVehicle(authUserId).orElseThrow();
        assertThat(replaced.vehicleType()).isEqualTo(VehicleType.SUV);
        assertThat(replaced.plate()).isNull();
    }

    @Test
    void getMyStatsReturnsProjection() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        UserTrustProfile stats = service.getMyStats(authUserId);

        assertThat(stats.trustScore()).isEqualTo(100);
        assertThat(stats.trustBand()).isEqualTo(TrustBand.HIGH_TRUST);
        assertThat(stats.currentLevel()).isEqualTo(1);
    }

    @Test
    void publicProfileIsLookedUpByAuthUserIdAndExposesItAsUserId() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));
        service.upsertMyVehicle(authUserId, new UpsertVehicleCommand(VehicleType.SEDAN, "34 ABC 34"));

        PublicProfileView view = service.getPublicProfile(authUserId);

        // userId in the public contract is the platform-wide authUserId, not the
        // internal user_profiles.id.
        assertThat(view.userId()).isEqualTo(authUserId);
        assertThat(view.userId()).isNotEqualTo(profile.id());
        assertThat(view.displayName()).isEqualTo("Jane Driver");
        assertThat(view.city()).isEqualTo("Istanbul");
        assertThat(view.trustBand()).isEqualTo(TrustBand.HIGH_TRUST);
        assertThat(view.currentLevel()).isEqualTo(1);

        // Privacy guard: the public view must not carry email / phone / plate or the
        // account's moderation status.
        List<String> componentNames = new ArrayList<>();
        for (RecordComponent rc : PublicProfileView.class.getRecordComponents()) {
            componentNames.add(rc.getName().toLowerCase());
        }
        assertThat(componentNames)
                .noneMatch(n -> n.contains("email") || n.contains("phone") || n.contains("plate")
                        || n.contains("status"));
    }

    @Test
    void getPublicProfileByInternalProfileIdIsTreatedAsNotFound() {
        UUID authUserId = UUID.randomUUID();
        UserProfile profile = service.createProfile(command(authUserId));

        // The internal profile id is not a valid public identifier.
        assertThatThrownBy(() -> service.getPublicProfile(profile.id()))
                .isInstanceOf(UserException.class)
                .extracting(e -> ((UserException) e).errorCode())
                .isEqualTo(UserErrorCode.PROFILE_NOT_FOUND);
    }

    @Test
    void getPublicProfileThrowsWhenMissing() {
        assertThatThrownBy(() -> service.getPublicProfile(UUID.randomUUID()))
                .isInstanceOf(UserException.class)
                .extracting(e -> ((UserException) e).errorCode())
                .isEqualTo(UserErrorCode.PROFILE_NOT_FOUND);
    }

    @Test
    void handlePointsEarnedProjectsTotalPointsIntoStats() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        UUID eventId = UUID.randomUUID();

        service.handlePointsEarned(new com.parkio.user.application.event.PointsEarnedEvent(
                eventId, authUserId, 25, "PARKING_CREATED", 125, UUID.randomUUID(), NOW, 1L));

        UserTrustProfile stats = service.getMyStats(authUserId);
        assertThat(stats.totalPoints()).isEqualTo(125);
    }

    @Test
    void handlePointsEarnedIsIdempotent() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        var event = new com.parkio.user.application.event.PointsEarnedEvent(
                UUID.randomUUID(), authUserId, 25, "PARKING_CREATED", 125, UUID.randomUUID(), NOW, 1L);

        service.handlePointsEarned(event);
        service.handlePointsEarned(event);

        assertThat(service.getMyStats(authUserId).totalPoints()).isEqualTo(125);
    }

    @Test
    void handleUserLevelChangedProjectsLevelAndPoints() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handleUserLevelChanged(new com.parkio.user.application.event.UserLevelChangedEvent(
                UUID.randomUUID(), authUserId, 1, 3, 320, NOW, 1L));

        UserTrustProfile stats = service.getMyStats(authUserId);
        assertThat(stats.currentLevel()).isEqualTo(3);
        assertThat(stats.totalPoints()).isEqualTo(320);
    }

    @Test
    void anOlderPointsSnapshotDoesNotOverwriteANewerOne() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handlePointsEarned(points(authUserId, 20, 2L));
        service.handlePointsEarned(points(authUserId, 10, 1L));

        assertThat(service.getMyStats(authUserId).totalPoints()).isEqualTo(20);
    }

    @Test
    void aNewerDeductionLowersThePoints() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handlePointsEarned(points(authUserId, 20, 1L));
        service.handlePointsDeducted(new com.parkio.user.application.event.PointsDeductedEvent(
                UUID.randomUUID(), authUserId, 5, "FAKE_PHOTO", 15, UUID.randomUUID(), NOW, 2L));

        assertThat(service.getMyStats(authUserId).totalPoints()).isEqualTo(15);
    }

    @Test
    void anOlderLevelChangeSetsTheLevelButKeepsTheNewerTotal() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handlePointsEarned(points(authUserId, 120, 3L));
        service.handleUserLevelChanged(new com.parkio.user.application.event.UserLevelChangedEvent(
                UUID.randomUUID(), authUserId, 1, 2, 110, NOW, 2L));

        UserTrustProfile stats = service.getMyStats(authUserId);
        assertThat(stats.currentLevel()).isEqualTo(2);
        assertThat(stats.totalPoints()).isEqualTo(120);
    }

    @Test
    void anOlderTrustScoreIsRecordedInHistoryButNotProjected() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handleTrustScoreUpdated(new com.parkio.user.application.event.TrustScoreUpdatedEvent(
                UUID.randomUUID(), authUserId, 90, 80, "SPOT_REJECTED_OWNER", UUID.randomUUID(), NOW, 5L));
        service.handleTrustScoreUpdated(new com.parkio.user.application.event.TrustScoreUpdatedEvent(
                UUID.randomUUID(), authUserId, 100, 90, "SPOT_REJECTED_OWNER", UUID.randomUUID(), NOW, 4L));

        assertThat(service.getMyStats(authUserId).trustScore()).isEqualTo(80);
        // Both events are in the history, after the row written when the profile was created.
        assertThat(trustHistory.entries()).extracting(UserTrustScoreHistory::newScore).contains(80, 90);
    }

    @Test
    void aVersionlessEventAppliesOnlyBeforeAnyVersionedSnapshot() {
        UUID legacyOnly = UUID.randomUUID();
        service.createProfile(command(legacyOnly));
        service.handlePointsEarned(points(legacyOnly, 7, null));
        assertThat(service.getMyStats(legacyOnly).totalPoints()).isEqualTo(7);

        UUID versioned = UUID.randomUUID();
        service.createProfile(command(versioned));
        service.handlePointsEarned(points(versioned, 30, 1L));
        service.handlePointsEarned(points(versioned, 5, null));
        assertThat(service.getMyStats(versioned).totalPoints()).isEqualTo(30);
    }

    @Test
    void aVersionlessLevelChangeDoesNotUndoAVersionedPointsSnapshot() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));
        service.handleUserLevelChanged(new com.parkio.user.application.event.UserLevelChangedEvent(
                UUID.randomUUID(), authUserId, 2, 3, 300, NOW, null));

        service.handlePointsEarned(points(authUserId, 310, 9L));
        // A pre-U12 level change redriven from the DLT after the versioned points snapshot.
        service.handleUserLevelChanged(new com.parkio.user.application.event.UserLevelChangedEvent(
                UUID.randomUUID(), authUserId, 1, 2, 110, NOW, null));

        UserTrustProfile stats = service.getMyStats(authUserId);
        assertThat(stats.currentLevel()).isEqualTo(3);
        assertThat(stats.totalPoints()).isEqualTo(310);
    }

    private static com.parkio.user.application.event.PointsEarnedEvent points(UUID authUserId, long total,
                                                                             Long version) {
        return new com.parkio.user.application.event.PointsEarnedEvent(
                UUID.randomUUID(), authUserId, 5, "PARKING_CREATED", total, UUID.randomUUID(), NOW, version);
    }

    @Test
    void handleTrustScoreUpdatedProjectsScoreAndRecordsHistory() {
        UUID authUserId = UUID.randomUUID();
        service.createProfile(command(authUserId));

        service.handleTrustScoreUpdated(new com.parkio.user.application.event.TrustScoreUpdatedEvent(
                UUID.randomUUID(), authUserId, 100, 60, "MODERATION_PENALTY", UUID.randomUUID(), NOW, 1L));

        UserTrustProfile stats = service.getMyStats(authUserId);
        assertThat(stats.trustScore()).isEqualTo(60);
        assertThat(stats.trustBand()).isEqualTo(TrustBand.MEDIUM_TRUST);
        assertThat(trustHistory.entries()).anySatisfy(h -> {
            assertThat(h.previousScore()).isEqualTo(100);
            assertThat(h.newScore()).isEqualTo(60);
            assertThat(h.reason()).isEqualTo("MODERATION_PENALTY");
        });
    }

    // --- Fakes -----------------------------------------------------------

    // --- #717: a "today" answer or plan belongs to one local day (Smart Return zone Europe/Istanbul, UTC+3) ---

    /** 2026-11-29 23:59:59 in Istanbul. */
    private static final Instant LAST_SECOND_OF_DAY_29 = Instant.parse("2026-11-29T20:59:59Z");
    /** 2026-11-30 00:00:00 in Istanbul. */
    private static final Instant START_OF_DAY_30 = Instant.parse("2026-11-29T21:00:00Z");

    @Test
    void theCheckClaimReadsPlansFromTheStartOfTheLocalDay() {
        UserApplicationService users = serviceAt(new MutableClock(START_OF_DAY_30));

        users.claimDueSmartReturnChecks(LAST_SECOND_OF_DAY_29, 10);
        assertThat(preferences.lastClaimDayStart).isEqualTo(Instant.parse("2026-11-28T21:00:00Z"));

        users.claimDueSmartReturnChecks(START_OF_DAY_30, 10);
        assertThat(preferences.lastClaimDayStart).isEqualTo(START_OF_DAY_30);
    }

    private UserApplicationService serviceAt(MutableClock clock) {
        return new UserApplicationService(profiles, preferences, vehicles, trustProfiles,
                trustHistory, outbox, inbox, pendingStatusEvents, clock, new SmartReturnMetrics(meterRegistry));
    }

    private UUID smartReturnUser(UserApplicationService users) {
        UUID authUserId = UUID.randomUUID();
        users.createProfile(command(authUserId));
        users.updateMySmartReturnSettings(authUserId,
                new UpdateSmartReturnSettingsCommand(true, 38.4237, 27.1428, "Konak", LocalTime.of(18, 30), 15));
        return authUserId;
    }

    @Test
    void anAnswerFromAnEarlierLocalDayCountsAsNotAnsweredToday() {
        MutableClock clock = new MutableClock(Instant.parse("2026-11-29T15:00:00Z"));
        UserApplicationService users = serviceAt(clock);
        UUID authUserId = smartReturnUser(users);
        users.markSmartReturnNotByCar(authUserId);

        clock.set(Instant.parse("2026-11-30T05:00:00Z"));
        UserPreference nextMorning = users.getMySmartReturn(authUserId);

        assertThat(nextMorning.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(nextMorning.todayExpectedReturnAt()).isNull();
    }

    @Test
    void theTodayStateRollsOverAtLocalMidnight() {
        MutableClock clock = new MutableClock(Instant.parse("2026-11-29T20:00:00Z"));
        UserApplicationService users = serviceAt(clock);
        UUID authUserId = smartReturnUser(users);
        users.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-29T20:50:00Z")));

        clock.set(LAST_SECOND_OF_DAY_29);
        assertThat(users.getMySmartReturn(authUserId).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);

        clock.set(START_OF_DAY_30);
        UserPreference afterMidnight = users.getMySmartReturn(authUserId);
        assertThat(afterMidnight.smartReturnTodayStatus()).isEqualTo(SmartReturnTodayStatus.UNKNOWN);
        assertThat(afterMidnight.todayExpectedReturnAt()).isNull();
    }

    @Test
    void yesterdaysPlanIsNeverReturnChecked() {
        MutableClock clock = new MutableClock(Instant.parse("2026-11-29T13:00:00Z"));
        UserApplicationService users = serviceAt(clock);
        UUID authUserId = smartReturnUser(users);
        // Planned for 18:30 local on the 29th; the scheduler did not run that evening.
        users.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-29T15:30:00Z")));

        clock.set(Instant.parse("2026-11-30T05:00:00Z"));

        assertThat(users.claimDueSmartReturnChecks(clock.instant(), 10)).isEmpty();
    }

    @Test
    void theNextDayAsksAgainAndChecksTheNewPlan() {
        MutableClock clock = new MutableClock(Instant.parse("2026-11-29T13:00:00Z"));
        UserApplicationService users = serviceAt(clock);
        UUID authUserId = smartReturnUser(users);
        users.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-29T15:30:00Z")));
        clock.set(Instant.parse("2026-11-29T15:15:00Z"));
        assertThat(users.claimDueSmartReturnChecks(clock.instant(), 10)).hasSize(1);
        users.completeSmartReturnCheck(authUserId, Instant.parse("2026-11-29T15:15:00Z"), false,
                Instant.parse("2026-11-29T15:16:00Z"));

        clock.set(Instant.parse("2026-11-30T05:00:00Z"));
        assertThat(users.getMySmartReturn(authUserId).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.UNKNOWN);

        users.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-30T15:30:00Z")));
        clock.set(Instant.parse("2026-11-30T15:15:00Z"));
        assertThat(users.claimDueSmartReturnChecks(clock.instant(), 10))
                .singleElement()
                .satisfies(c -> assertThat(c.expectedReturnAt()).isEqualTo(Instant.parse("2026-11-30T15:30:00Z")));
    }

    @Test
    void aPlanForJustAfterMidnightBelongsToTheDayOfTheReturn() {
        MutableClock clock = new MutableClock(Instant.parse("2026-11-29T20:50:00Z"));
        UserApplicationService users = serviceAt(clock);
        UUID authUserId = smartReturnUser(users);
        // 23:50 local on the 29th, returning at 00:30 on the 30th.
        users.markSmartReturnLeftByCar(authUserId,
                new SmartReturnReturnTimeCommand(Instant.parse("2026-11-29T21:30:00Z")));

        clock.set(Instant.parse("2026-11-29T20:55:00Z"));
        assertThat(users.getMySmartReturn(authUserId).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);

        clock.set(Instant.parse("2026-11-29T21:15:00Z"));
        assertThat(users.getMySmartReturn(authUserId).smartReturnTodayStatus())
                .isEqualTo(SmartReturnTodayStatus.LEFT_BY_CAR);
        assertThat(users.claimDueSmartReturnChecks(clock.instant(), 10)).hasSize(1);
    }

    private static final class MutableClock extends Clock {
        private Instant instant;

        MutableClock(Instant instant) {
            this.instant = instant;
        }

        void set(Instant instant) {
            this.instant = instant;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return Clock.fixed(instant, zone);
        }

        @Override
        public Instant instant() {
            return instant;
        }
    }

    private static final class FakeUserProfileRepository implements UserProfileRepository {
        private final Map<UUID, UserProfile> byId = new HashMap<>();

        @Override
        public UserProfile save(UserProfile profile) {
            byId.put(profile.id(), profile);
            return profile;
        }

        @Override
        public Optional<UserProfile> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<UserProfile> findByAuthUserId(UUID authUserId) {
            return byId.values().stream().filter(p -> p.authUserId().equals(authUserId)).findFirst();
        }

        @Override
        public boolean existsByAuthUserId(UUID authUserId) {
            return byId.values().stream().anyMatch(p -> p.authUserId().equals(authUserId));
        }
    }

    private static final class FakeUserPreferenceRepository implements UserPreferenceRepository {
        private final Map<UUID, UserPreference> byProfile = new HashMap<>();
        private Instant lastClaimDayStart;

        @Override
        public UserPreference save(UserPreference preference) {
            byProfile.put(preference.userProfileId(), preference);
            return preference;
        }

        @Override
        public Optional<UserPreference> findByUserProfileId(UUID userProfileId) {
            return Optional.ofNullable(byProfile.get(userProfileId));
        }

        /** Going on behind a user is the database's order of ids: {@code SmartReturnDuePromptsPostgresIT} covers it. */
        @Override
        public List<UserPreference> claimDueSmartReturnPrompts(java.time.LocalDate promptDate, UUID afterProfileId,
                                                               int limit) {
            if (afterProfileId != null) {
                throw new UnsupportedOperationException();
            }
            return byProfile.values().stream()
                    .filter(p -> p.smartReturnEnabled() && p.notificationsEnabled() && p.hasHomeLocation())
                    .filter(p -> p.lastSmartReturnPromptDate() == null
                            || !p.lastSmartReturnPromptDate().equals(promptDate))
                    .filter(p -> !p.answersFor(promptDate))
                    .limit(limit)
                    .toList();
        }

        @Override
        public List<UserPreference> claimDueSmartReturnChecks(Instant now, LocalDate today, Instant dayStart,
                                                              int limit) {
            lastClaimDayStart = dayStart;
            return byProfile.values().stream()
                    .filter(p -> p.smartReturnEnabled() && p.notificationsEnabled() && p.hasHomeLocation())
                    .filter(p -> p.smartReturnTodayDate() != null && !p.smartReturnTodayDate().isBefore(today))
                    .filter(p -> p.todayExpectedReturnAt() != null && !p.todayExpectedReturnAt().isBefore(dayStart))
                    .filter(p -> p.smartReturnTodayStatus() == SmartReturnTodayStatus.LEFT_BY_CAR
                            || (p.smartReturnTodayStatus() == SmartReturnTodayStatus.RETURN_CHECK_IN_PROGRESS
                            && p.todayReturnCheckClaimExpiresAt() != null
                            && !p.todayReturnCheckClaimExpiresAt().isAfter(now)))
                    .filter(p -> p.todayExpectedReturnAt() != null)
                    .filter(p -> p.todayReturnCheckCompletedAt() == null)
                    .filter(p -> !p.todayExpectedReturnAt()
                            .minusSeconds((long) p.reminderLeadMinutes() * 60)
                            .isAfter(now))
                    .limit(limit)
                    .toList();
        }
    }

    private static final class FakeUserVehicleProfileRepository implements UserVehicleProfileRepository {
        private final Map<UUID, UserVehicleProfile> byProfile = new HashMap<>();

        @Override
        public UserVehicleProfile save(UserVehicleProfile vehicle) {
            byProfile.put(vehicle.userProfileId(), vehicle);
            return vehicle;
        }

        @Override
        public Optional<UserVehicleProfile> findByUserProfileId(UUID userProfileId) {
            return Optional.ofNullable(byProfile.get(userProfileId));
        }
    }

    private static final class FakeUserTrustProfileRepository implements UserTrustProfileRepository {
        private final Map<UUID, UserTrustProfile> byProfile = new HashMap<>();
        private final Map<String, Long> versions = new HashMap<>();

        @Override
        public UserTrustProfile save(UserTrustProfile trustProfile) {
            byProfile.put(trustProfile.userProfileId(), trustProfile);
            return trustProfile;
        }

        @Override
        public Optional<UserTrustProfile> findByUserProfileId(UUID userProfileId) {
            return Optional.ofNullable(byProfile.get(userProfileId));
        }

        @Override
        public boolean projectTotalPoints(UUID userProfileId, long totalPoints, Long aggregateVersion) {
            return apply(userProfileId, "points", aggregateVersion, t -> new UserTrustProfile(t.id(), t.userProfileId(),
                    t.trustScore(), t.trustBand(), totalPoints, t.currentLevel(), t.version()));
        }

        @Override
        public boolean projectLevel(UUID userProfileId, int currentLevel, Long aggregateVersion) {
            return apply(userProfileId, "level", aggregateVersion, t -> new UserTrustProfile(t.id(), t.userProfileId(),
                    t.trustScore(), t.trustBand(), t.totalPoints(), currentLevel, t.version()));
        }

        @Override
        public boolean projectTrustScore(UUID userProfileId, int trustScore, TrustBand trustBand,
                                         Long aggregateVersion) {
            return apply(userProfileId, "trust", aggregateVersion, t -> new UserTrustProfile(t.id(), t.userProfileId(),
                    trustScore, trustBand, t.totalPoints(), t.currentLevel(), t.version()));
        }

        /** The guarded UPDATEs: a newer version applies; a version-less value only before any versioned one. */
        private boolean apply(UUID userProfileId, String value, Long version,
                              java.util.function.UnaryOperator<UserTrustProfile> change) {
            UserTrustProfile current = byProfile.get(userProfileId);
            Long projected = versions.get(userProfileId + ":" + value);
            // Level shares the points aggregate's version: a version-less level is older than any
            // versioned points snapshot.
            boolean legacyAllowed = projected == null
                    && !("level".equals(value) && versions.containsKey(userProfileId + ":points"));
            boolean newer = version == null ? legacyAllowed : projected == null || projected < version;
            if (current == null || !newer) {
                return false;
            }
            byProfile.put(userProfileId, change.apply(current));
            if (version != null) {
                versions.put(userProfileId + ":" + value, version);
            }
            return true;
        }
    }

    private static final class FakeUserTrustScoreHistoryRepository implements UserTrustScoreHistoryRepository {
        private final List<UserTrustScoreHistory> entries = new ArrayList<>();

        @Override
        public UserTrustScoreHistory save(UserTrustScoreHistory history) {
            entries.add(history);
            return history;
        }

        List<UserTrustScoreHistory> entries() {
            return List.copyOf(entries);
        }
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<UserProfileCreatedEvent> events = new ArrayList<>();
        private final List<NotificationsSwitchChangedEvent> switchEvents = new ArrayList<>();
        private final List<PreferredLocaleChangedEvent> localeEvents = new ArrayList<>();

        @Override
        public void append(UserProfileCreatedEvent event) {
            events.add(event);
        }

        @Override
        public void append(NotificationsSwitchChangedEvent event) {
            switchEvents.add(event);
        }

        @Override
        public void append(PreferredLocaleChangedEvent event) {
            localeEvents.add(event);
        }
    }

    private static final class FakeInboxEventRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class FakePendingUserStatusEventRepository
            implements PendingUserStatusEventRepository {
        private final Map<UUID, PendingUserStatusEvent> byId = new HashMap<>();

        @Override
        public void save(PendingUserStatusEvent event) {
            byId.put(event.id(), event);
        }

        @Override
        public List<PendingUserStatusEvent> findByAuthUserId(UUID authUserId) {
            return byId.values().stream()
                    .filter(e -> e.authUserId().equals(authUserId))
                    .toList();
        }

        @Override
        public void deleteByAuthUserId(UUID authUserId) {
            byId.values().removeIf(e -> e.authUserId().equals(authUserId));
        }
    }
}
