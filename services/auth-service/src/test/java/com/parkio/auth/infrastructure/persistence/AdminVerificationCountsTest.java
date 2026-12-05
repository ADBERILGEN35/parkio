package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.result.AdminDashboardSummary;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * #809: the admin dashboard showed "Doğrulanmamış 6" while the security page showed "Doğrulama
 * bekleyen 0". Erasure clears an account's email verification ({@link AuthUser#finishErasure}), so the
 * unverified count took in every erased account. The verification counts now leave out accounts that
 * are erased or being erased, through the real JPA queries.
 *
 * <p>The in-memory database is shared with the other tests in this JVM, so each count is compared
 * before and after this test's own accounts are saved.
 */
@SpringBootTest
// The same context as the admin HTTP tests (MockMvc, mocked email sender), so the cached one is reused.
@AutoConfigureMockMvc
class AdminVerificationCountsTest {

    private static final Instant NOW = Instant.parse("2026-12-02T10:00:00Z");

    @Autowired
    private AuthUserRepository users;

    @Autowired
    private AdminApplicationService admin;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @Test
    void erasedAndErasingAccountsAreNeitherVerifiedNorUnverified() {
        Counts before = counts();

        users.save(pending());
        users.save(verified());
        users.save(erased());
        users.save(erasing(pending()));
        users.save(erasing(verified()));

        Counts after = counts();
        assertThat(after.total() - before.total()).isEqualTo(5);
        assertThat(after.erased() - before.erased()).isEqualTo(1);
        assertThat(after.erasing() - before.erasing()).isEqualTo(2);
        assertThat(after.unverified() - before.unverified()).as("unverified").isEqualTo(1);
        assertThat(after.verified() - before.verified()).as("verified").isEqualTo(1);
        // The dashboard's unverified count and the security page's pending count no longer disagree.
        assertThat(after.unverified() - before.unverified())
                .isEqualTo(after.pendingVerification() - before.pendingVerification());
    }

    private Counts counts() {
        AdminDashboardSummary dashboard = admin.getDashboardSummary();
        return new Counts(
                dashboard.totalUsers(),
                dashboard.verifiedUsers(),
                dashboard.unverifiedUsers(),
                dashboard.usersByStatus().get(AuthUserStatus.ERASED),
                dashboard.usersByStatus().get(AuthUserStatus.ERASURE_IN_PROGRESS),
                admin.getSecuritySummary().pendingVerificationUsers());
    }

    private static AuthUser pending() {
        return AuthUser.register(
                "rider-" + UUID.randomUUID() + "@example.test",
                "hash",
                "vhash-" + UUID.randomUUID(),
                NOW.plusSeconds(3600),
                NOW,
                EmailLocale.TR,
                Set.of(),
                NOW);
    }

    private static AuthUser verified() {
        AuthUser user = pending();
        user.verifyEmail(NOW);
        return user;
    }

    private static AuthUser erasing(AuthUser user) {
        user.beginErasure(NOW);
        return user;
    }

    private static AuthUser erased() {
        AuthUser user = erasing(verified());
        user.finishErasure("erased-" + user.id() + "@invalid.localhost", "replaced-hash", NOW);
        return user;
    }

    private record Counts(
            long total, long verified, long unverified, long erased, long erasing, long pendingVerification) {
    }
}
