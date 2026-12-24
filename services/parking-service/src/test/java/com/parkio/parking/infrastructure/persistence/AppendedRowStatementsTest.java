package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.command.CreateSpotCommand;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.domain.VerificationResult;
import com.parkio.parking.domain.event.ParkingSpotClaimUndoneEvent;
import com.parkio.parking.infrastructure.persistence.entity.OutboxEventEntity;
import com.parkio.parking.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import jakarta.persistence.EntityManagerFactory;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Pattern;
import org.hibernate.SessionFactory;
import org.hibernate.resource.jdbc.spi.StatementInspector;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A row that is only ever added, under an id chosen here, is written with one statement. Saved like any other
 * entity it is looked up by that id first, and one share, claim or report adds several such rows.
 */
@SpringBootTest(properties = "spring.jpa.properties.hibernate.session_factory.statement_inspector="
        + "com.parkio.parking.infrastructure.persistence.AppendedRowStatementsTest$RecordedStatements")
class AppendedRowStatementsTest {

    private static final List<String> APPENDED = List.of("outbox_events", "parking_spot_status_history",
            "parking_spot_verifications", "outcome_evaluation_triggers");
    private static final Pattern LOOKUP_BY_ID =
            Pattern.compile("from (" + String.join("|", APPENDED) + ") (\\w+) where \\2\\.id=\\?");

    @Autowired private ParkingApplicationService parking;
    @Autowired private OutboxEventAppender outbox;
    @Autowired private OutboxEventJpaRepository outboxRows;
    @Autowired private EntityManagerFactory entityManagerFactory;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private JdbcTemplate jdbc;

    @MockitoBean private MediaReadinessPort mediaReadiness;

    @BeforeEach
    void emptyTables() {
        for (String table : List.of("outcome_evaluation_triggers", "parking_spot_verifications",
                "parking_spot_status_history", "outbox_events", "parking_sessions", "parking_spots")) {
            jdbc.update("DELETE FROM " + table);
        }
        RecordedStatements.SQL.clear();
    }

    @AfterEach
    void statisticsOffAgain() {
        statistics().setStatisticsEnabled(false);
    }

    @Test
    void anEventIsStoredWithOneStatement() {
        statistics().setStatisticsEnabled(true);
        statistics().clear();

        new TransactionTemplate(transactionManager).executeWithoutResult(status -> outbox.append(anEvent()));

        assertThat(statistics().getPrepareStatementCount()).as("statements: " + RecordedStatements.SQL).isEqualTo(1);
        assertThat(outboxRows.count()).isEqualTo(1);
    }

    /** The relay marks the rows it has read: they are known, and an update must not become a second insert. */
    @Test
    void anEventThatWasReadIsUpdatedWhenItIsSavedAgain() {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> outbox.append(anEvent()));
        OutboxEventEntity read = outboxRows.findAll().get(0);
        read.markPublished();

        outboxRows.save(read);

        assertThat(outboxRows.findAll()).singleElement().satisfies(row -> assertThat(row.isPublished()).isTrue());
    }

    @Test
    void aShareAReportAndAClaimLookUpNoneOfTheRowsTheyAdd() {
        UUID spot = parking.createSpot(new CreateSpotCommand(UUID.randomUUID(), UUID.randomUUID(), 41.0082, 28.9784,
                null, "statements", false, Set.of(VehicleType.SEDAN), ParkingContext.STREET_PARKING, LegalStatus.LEGAL,
                Set.of())).id();
        parking.applyAiValidationResult(spot, "PASSED", List.of(), UUID.randomUUID(), Instant.now());
        parking.verifySpot(spot, UUID.randomUUID(), VerificationResult.AVAILABLE);
        parking.claimSpot(spot, UUID.randomUUID());

        for (String table : APPENDED) {
            assertThat(RecordedStatements.SQL).as("rows added to " + table)
                    .anyMatch(sql -> sql.startsWith("insert into " + table));
        }
        assertThat(RecordedStatements.SQL.stream().filter(sql -> LOOKUP_BY_ID.matcher(sql).find()))
                .as("rows looked up before they are added").isEmpty();
    }

    private static ParkingSpotClaimUndoneEvent anEvent() {
        return ParkingSpotClaimUndoneEvent.of(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), Instant.now(), Instant.now());
    }

    private Statistics statistics() {
        return entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
    }

    /** Hibernate creates it by name from the setting above. */
    public static class RecordedStatements implements StatementInspector {

        static final List<String> SQL = new CopyOnWriteArrayList<>();

        @Override
        public String inspect(String sql) {
            SQL.add(sql);
            return sql;
        }
    }
}
