package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSource;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSessionJpaRepository;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.SliceImpl;

class ParkingSessionRepositoryAdapterTest {

    @Test
    void translatesOnlyTheAuthoritativeActiveSessionIndex() {
        ParkingSessionJpaRepository jpa = mock(ParkingSessionJpaRepository.class);
        ParkingSessionRepositoryAdapter adapter = new ParkingSessionRepositoryAdapter(jpa);
        ParkingSession session = session();
        when(jpa.saveAndFlush(session)).thenThrow(integrityViolation(
                ParkingSessionRepositoryAdapter.ACTIVE_SESSION_UNIQUE_INDEX));

        assertThatThrownBy(() -> adapter.save(session))
                .isInstanceOf(ParkingException.class)
                .extracting(exception -> ((ParkingException) exception).errorCode())
                .isEqualTo(ParkingErrorCode.ACTIVE_PARKING_SESSION_EXISTS);

        verify(jpa).saveAndFlush(session);
    }

    @Test
    void preservesUnrelatedIntegrityViolations() {
        ParkingSessionJpaRepository jpa = mock(ParkingSessionJpaRepository.class);
        ParkingSessionRepositoryAdapter adapter = new ParkingSessionRepositoryAdapter(jpa);
        ParkingSession session = session();
        DataIntegrityViolationException failure = integrityViolation("some_other_constraint");
        when(jpa.saveAndFlush(session)).thenThrow(failure);

        assertThatThrownBy(() -> adapter.save(session)).isSameAs(failure);
    }

    @Test
    void theCandidateQueriesOfTheStaleSessionJobGetTheirThresholdsAndOnePage() {
        ParkingSessionJpaRepository jpa = mock(ParkingSessionJpaRepository.class);
        ParkingSessionRepositoryAdapter adapter = new ParkingSessionRepositoryAdapter(jpa);
        ParkingSession first = session();
        ParkingSession second = session();
        ParkingSession stale = session();
        Instant confirmed = Instant.parse("2026-07-22T09:00:00Z");
        Instant secondDue = Instant.parse("2026-07-21T09:00:00Z");
        Instant started = Instant.parse("2026-07-20T09:00:00Z");
        PageRequest page = PageRequest.of(0, 25);
        when(jpa.findFirstReminderCandidates(confirmed, secondDue, page)).thenReturn(new SliceImpl<>(List.of(first)));
        when(jpa.findSecondReminderCandidates(confirmed, started, page)).thenReturn(new SliceImpl<>(List.of(second)));
        when(jpa.findRemindedStaleCandidates(secondDue, confirmed, started, page))
                .thenReturn(new SliceImpl<>(List.of(stale)));

        assertThat(adapter.findFirstReminderCandidates(confirmed, secondDue, 25)).containsExactly(first);
        assertThat(adapter.findSecondReminderCandidates(confirmed, started, 25)).containsExactly(second);
        assertThat(adapter.findRemindedStaleCandidates(secondDue, confirmed, started, 25)).containsExactly(stale);
    }

    @Test
    void aCandidateQueryNeedsAPositiveLimit() {
        ParkingSessionRepositoryAdapter adapter =
                new ParkingSessionRepositoryAdapter(mock(ParkingSessionJpaRepository.class));
        Instant now = Instant.parse("2026-07-22T09:00:00Z");

        for (ThrowingCallable query : List.<ThrowingCallable>of(
                () -> adapter.findStaleActiveCandidates(now, now, 0),
                () -> adapter.findRemindedStaleCandidates(now, now, now, 0),
                () -> adapter.findFirstReminderCandidates(now, now, 0),
                () -> adapter.findSecondReminderCandidates(now, now, 0))) {
            assertThatThrownBy(query).isInstanceOf(IllegalArgumentException.class)
                    .hasMessage("limit must be positive");
        }
    }

    private static DataIntegrityViolationException integrityViolation(String constraintName) {
        ConstraintViolationException hibernateFailure = new ConstraintViolationException(
                "constraint violation", new SQLException("duplicate", "23505"), constraintName);
        return new DataIntegrityViolationException("integrity violation", hibernateFailure);
    }

    private static ParkingSession session() {
        return ParkingSession.start(
                UUID.randomUUID(), ParkingSource.MANUAL,
                41.0082, 28.9784, null, null,
                Instant.parse("2026-07-21T09:00:00Z"));
    }
}
