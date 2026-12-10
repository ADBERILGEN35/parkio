package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.domain.RegistrationInvite;
import com.parkio.auth.domain.RegistrationMode;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.config.RegistrationProperties;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class RegistrationGateServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-06T12:00:00Z");
    private static final String PRIV001_EMAIL = "priv001a-abcdef@priv001a.parkio.invalid";

    private InMemoryRegistrationInviteRepository registrationInvites;
    private FakeRefreshTokenHasher refreshTokenHasher;
    private RegistrationProperties properties;
    private RegistrationGateService gate;

    @BeforeEach
    void setUp() {
        registrationInvites = new InMemoryRegistrationInviteRepository();
        refreshTokenHasher = new FakeRefreshTokenHasher();
        properties = new RegistrationProperties();
        properties.setInviteTtl(Duration.ofDays(7));
        gate = new RegistrationGateService(
                properties, registrationInvites, refreshTokenHasher, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void closedModeRejectsRegistration() {
        properties.setMode(RegistrationMode.CLOSED);

        assertThatThrownBy(() -> gate.assertRegistrationAllowed("user@example.com", null))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_CLOSED);
    }

    @Test
    void openModeAllowsRegistrationWithoutInvite() {
        properties.setMode(RegistrationMode.OPEN);

        assertThatCode(() -> gate.assertRegistrationAllowed("user@example.com", null))
                .doesNotThrowAnyException();
        assertThat(gate.holdInviteIfRequired("user@example.com", null)).isEmpty();
    }

    @Test
    void inviteModeRequiresToken() {
        properties.setMode(RegistrationMode.INVITE);

        assertThatThrownBy(() -> gate.assertRegistrationAllowed("user@example.com", null))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_REQUIRED);
    }

    /** D-D4: the gate holds the invite; reserving and spending it are the registration's and verification's. */
    @Test
    void inviteModeHoldsAValidTokenUntilItIsSpent() {
        properties.setMode(RegistrationMode.INVITE);
        String rawToken = "invite-abc";
        seedInvite(rawToken);

        gate.assertRegistrationAllowed("user@example.com", rawToken);
        var held = gate.holdInviteIfRequired("user@example.com", rawToken).orElseThrow();
        UUID account = UUID.randomUUID();
        registrationInvites.reserve(held.id(), account, NOW);

        assertThat(gate.holdInviteIfRequired("other@example.com", rawToken).orElseThrow().reservedByUserId())
                .isEqualTo(account);
        assertThat(registrationInvites.spendReservedFor(held.id(), account, NOW)).isTrue();
        assertThatThrownBy(() -> gate.holdInviteIfRequired("other@example.com", rawToken))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_INVALID);
    }

    @Test
    void inviteModeRejectsInvalidTokenOnConsume() {
        properties.setMode(RegistrationMode.INVITE);

        assertThatThrownBy(() -> gate.holdInviteIfRequired("user@example.com", "missing"))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_INVALID);
    }

    @Test
    void priv001BypassSkipsClosedAndInviteChecks() {
        properties.setMode(RegistrationMode.CLOSED);
        properties.setPriv001aSyntheticBypass(true);

        assertThatCode(() -> gate.assertRegistrationAllowed(PRIV001_EMAIL, null))
                .doesNotThrowAnyException();
        assertThat(gate.holdInviteIfRequired(PRIV001_EMAIL, null)).isEmpty();
    }

    @Test
    void priv001BypassRequiresMatchingEmailPattern() {
        properties.setMode(RegistrationMode.CLOSED);
        properties.setPriv001aSyntheticBypass(true);

        assertThatThrownBy(() -> gate.assertRegistrationAllowed("priv001a-bad@example.com", null))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_CLOSED);
    }

    private void seedInvite(String rawToken) {
        registrationInvites.save(RegistrationInvite.issue(
                refreshTokenHasher.hash(rawToken), NOW.plus(Duration.ofDays(7)), NOW, "operator"));
    }

    private static final class FakeRefreshTokenHasher implements RefreshTokenHasher {
        @Override
        public String hash(String rawToken) {
            return "rh:" + rawToken;
        }
    }
}
