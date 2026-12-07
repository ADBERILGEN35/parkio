package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.startsWith;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.parkio.moderation.application.port.SpotModerationLock;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.invocation.Invocation;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

/**
 * #841: how the moderation of an erased owner's spots closes. Each spot is locked first, as every
 * path that writes a spot's case does (#814). One erasure locks several spots, so it takes all of
 * them, in one fixed order, before it writes anything: a write holds row locks another spot's
 * use case may wait on, so a lock taken after a write could close a cycle. The order is ascending
 * spot id compared as unsigned bytes, the order PostgreSQL sorts uuids in (V19 locks in that
 * order too). A lock row this creates is stamped with a time moderation already had for the spot,
 * never the clock: nothing erasure writes may carry the time of the erasure (#816 / #837).
 */
class SpotOwnersTest {

    private JdbcTemplate jdbc;
    private SpotModerationLock spotLock;
    private SpotOwners spotOwners;

    @BeforeEach
    void setUp() {
        jdbc = mock(JdbcTemplate.class);
        spotLock = mock(SpotModerationLock.class);
        spotOwners = new SpotOwners(jdbc, spotLock);
    }

    @Test
    void erasureLocksEveryOneOfTheOwnersSpotsInUnsignedSpotIdOrderBeforeItWritesAnything() {
        UUID owner = UUID.randomUUID();
        UUID first = UUID.fromString("10000000-0000-4000-8000-000000000000");
        UUID second = UUID.fromString("70000000-0000-4000-8000-000000000000");
        UUID third = UUID.fromString("f0000000-0000-4000-8000-000000000000"); // negative as a signed long
        Instant firstKnown = Instant.parse("2026-08-01T10:00:00Z");
        Instant secondKnown = Instant.parse("2026-08-02T11:00:00Z");
        Instant thirdKnown = Instant.parse("2026-08-03T12:00:00Z");
        // The owner's spots: those spot_owners names, and those of the owner's open cases.
        doReturn(List.of(
                new SpotOwners.SpotToClose(third, thirdKnown),
                new SpotOwners.SpotToClose(first, firstKnown),
                new SpotOwners.SpotToClose(second, secondKnown)))
                .when(jdbc).query(startsWith("SELECT spot_id"), any(RowMapper.class), eq(owner), eq(owner));

        spotOwners.closeSpotsOfErasedOwner(owner);

        List<Invocation> locks = invocationsOf(spotLock);
        assertThat(locks).extracting(Invocation::getArguments).containsExactly(
                new Object[] {first, firstKnown},
                new Object[] {second, secondKnown},
                new Object[] {third, thirdKnown});
        List<Invocation> writes = invocationsOf(jdbc).stream()
                .filter(invocation -> invocation.getMethod().getName().equals("update"))
                .toList();
        assertThat(writes).hasSizeGreaterThanOrEqualTo(3 * 3 + 1);
        int lastLock = locks.get(locks.size() - 1).getSequenceNumber();
        assertThat(writes).allSatisfy(write -> assertThat(write.getSequenceNumber())
                .as("%s runs after every spot is locked", write.getArgument(0, String.class).strip().lines()
                        .findFirst().orElseThrow())
                .isGreaterThan(lastLock));
        // The owner's spot_owners rows go last, once nothing needs them to find the spots any more.
        Invocation last = writes.get(writes.size() - 1);
        assertThat(last.getArgument(0, String.class)).startsWith("DELETE FROM spot_owners");
        assertThat(last.getArgument(1, Object.class)).isEqualTo(owner);
        verify(spotLock, never()).lock(any(UUID.class));
    }

    @Test
    void anOwnerWithNoKnownSpotTakesNoLockAndRecordsNoSpot() {
        UUID owner = UUID.randomUUID();

        SpotOwners.Closed closed = spotOwners.closeSpotsOfErasedOwner(owner);

        assertThat(closed.spots()).isZero();
        assertThat(invocationsOf(spotLock)).isEmpty();
        verify(jdbc, never()).update(startsWith("INSERT INTO spot_review_failures"), any(Object[].class));
    }

    /** A spot created before its owner's erasure whose ParkingSpotCreated arrives after it. */
    @Test
    void aSpotOfAnOwnerErasedBeforeItsCreationArrivedIsLockedWithItsCreationTimeBeforeAnyWrite() {
        UUID spot = UUID.randomUUID();
        Instant created = Instant.parse("2026-08-05T09:30:00Z");

        spotOwners.closeSpotOfErasedOwner(spot, created);

        List<Invocation> locks = invocationsOf(spotLock);
        assertThat(locks).extracting(Invocation::getArguments).containsExactly(new Object[] {spot, created});
        List<Invocation> writes = invocationsOf(jdbc).stream()
                .filter(invocation -> invocation.getMethod().getName().equals("update"))
                .toList();
        assertThat(writes).isNotEmpty().allSatisfy(write ->
                assertThat(write.getSequenceNumber()).isGreaterThan(locks.get(0).getSequenceNumber()));
        // No owner row: the owner is erased, so nothing here keeps their id.
        assertThat(writes).noneSatisfy(write ->
                assertThat(write.getArgument(0, String.class)).contains("INSERT INTO spot_owners"));
    }

    /**
     * A live owner's spot only gets its owner row. The owner fence orders it against the owner's
     * erasure, so the spot's lock is not needed (ErasedOwnerSpotCasesPostgresIT keeps the first row).
     */
    @Test
    void recordsTheOwnerOfASpotWithoutTakingItsLock() {
        UUID spot = UUID.randomUUID();
        UUID owner = UUID.randomUUID();
        Instant created = Instant.parse("2026-08-05T09:30:00Z");

        spotOwners.recordOwner(spot, owner, created);

        verify(jdbc).update(startsWith("INSERT INTO spot_owners"), eq(spot), eq(owner),
                eq(OffsetDateTime.ofInstant(created, ZoneOffset.UTC)));
        assertThat(invocationsOf(spotLock)).isEmpty();
    }

    private static List<Invocation> invocationsOf(Object mock) {
        return mockingDetails(mock).getInvocations().stream()
                .sorted((a, b) -> Integer.compare(a.getSequenceNumber(), b.getSequenceNumber()))
                .toList();
    }
}
