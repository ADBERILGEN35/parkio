package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.moderation.application.port.UserReportRepository;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.UserReport;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/** The query behind {@code GET /reports/me}, against the test database (H2, schema from the entities). */
@SpringBootTest
class MyReportsQueryTest {

    private static final Instant FILED = Instant.parse("2026-12-01T12:00:00Z");

    @Autowired
    private UserReportRepository reports;

    @Test
    void returnsTheNewestHundredOfTheReportersOwnReports() {
        UUID reporter = UUID.randomUUID();
        List<UUID> newestFirst = new ArrayList<>();
        for (int i = 0; i < 101; i++) {
            newestFirst.add(reports.save(reportOf(reporter, FILED.plusSeconds(i))).id());
        }
        reports.save(reportOf(UUID.randomUUID(), FILED.plusSeconds(500)));
        Collections.reverse(newestFirst);

        assertThat(reports.findByReporterUserId(reporter)).extracting(UserReport::id)
                .containsExactlyElementsOf(newestFirst.subList(0, 100));
    }

    private static UserReport reportOf(UUID reporter, Instant createdAt) {
        return UserReport.create(reporter, ModerationTargetType.MEDIA, UUID.randomUUID(),
                ModerationReason.FAKE_PHOTO, null, createdAt);
    }
}
