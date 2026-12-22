package com.parkio.auth.application.admin;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

class AdminAuditDetailsTest {

    private static final UUID ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Test
    void whatIsStoredIsReadBack() {
        for (AdminAuditDetails details : new AdminAuditDetails[] {
                AdminAuditDetails.ofRole("ADMIN"),
                AdminAuditDetails.ofRevokedSessions(0),
                AdminAuditDetails.ofSession(ID).withErrorCode("SESSION_NOT_FOUND"),
                AdminAuditDetails.ofModerationCase(ID, "ABUSE_REPORT").withRevokedCount(2)}) {
            assertThat(AdminAuditDetails.parse(details.toJson())).isEqualTo(details);
        }
        assertThat(AdminAuditDetails.none().toJson()).isNull();
    }

    /** Rows written before this class existed. */
    @Test
    void anErasedAccountsRowKeepsTheDecisionWithoutItsCase() {
        AdminAuditDetails refused = AdminAuditDetails.ofModerationCase(UUID.randomUUID(), "ABUSE_REPORT")
                .withErrorCode("LAST_SUPER_ADMIN");

        assertThat(refused.withoutCase().toJson())
                .isEqualTo("{\"errorCode\":\"LAST_SUPER_ADMIN\",\"origin\":\"MODERATION\"}");
    }

    @Test
    void olderRowsAreReadToo() {
        assertThat(AdminAuditDetails.parse("{\"revokedCount\":3}")).isEqualTo(AdminAuditDetails.ofRevokedSessions(3));
        assertThat(AdminAuditDetails.parse("{\"role\":\"ADMIN\"}")).isEqualTo(AdminAuditDetails.ofRole("ADMIN"));
        assertThat(AdminAuditDetails.parse("{\"sessionId\":\"" + ID + "\"}")).isEqualTo(AdminAuditDetails.ofSession(ID));
    }

    /** The bootstrap row holds an address, which stays in the database. */
    @ParameterizedTest
    @NullSource
    @ValueSource(strings = {"", " ", "{}", "null", "[1]", "not json", "{\"email\":\"owner@example.com\"}",
            "{\"role\":\"<b>x</b>\",\"sessionId\":\"1\",\"revokedCount\":\"3\",\"errorCode\":7}"})
    void anythingElseIsNoDetail(String stored) {
        assertThat(AdminAuditDetails.parse(stored)).isNull();
    }

    @Test
    void aCaseReasonThatIsNoCodeIsDropped() {
        assertThat(AdminAuditDetails.ofModerationCase(ID, "free text, 5").caseReason()).isNull();
        assertThat(AdminAuditDetails.ofModerationCase(ID, null).caseReason()).isNull();
    }
}
