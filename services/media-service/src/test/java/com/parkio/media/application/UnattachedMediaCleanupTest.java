package com.parkio.media.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;

/**
 * Decision rules of the unattached-photo clean-up with in-memory ports. Every path that must not delete
 * is pinned: dry-run, a spot uses the photo (with or without a local mark), parking-service cannot be
 * asked or answers unclearly, the owner is being erased, the photo is younger than the retention, the
 * removal grace has not passed, a spot committed between the withdrawal and the removal, a storage
 * failure in the middle of a removal. The SQL itself is covered by
 * {@code UnattachedMediaCleanupPostgresMinioIT}.
 */
class UnattachedMediaCleanupTest {

    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final Duration RETENTION = Duration.ofDays(3);
    private static final Duration GRACE = Duration.ofHours(24);

    private final MutableClock clock = new MutableClock(NOW);
    private final FakeStore store = new FakeStore();
    private final FakeUsage usage = new FakeUsage();
    private final FakeFence fence = new FakeFence();
    private final FakeStorage storage = new FakeStorage();

    private UnattachedMediaCleanup cleanup(int batchSize) {
        return cleanup(batchSize, 50);
    }

    private UnattachedMediaCleanup cleanup(int batchSize, int maxBatches) {
        return new UnattachedMediaCleanup(store, usage, fence, storage, new NoOpTransactionManager(),
                clock, RETENTION, GRACE, batchSize, maxBatches);
    }

    /** Runs once (withdraws), moves past the grace and runs again (removes). */
    private void withdrawThenRemove() {
        cleanup(100).run(false);
        clock.advance(GRACE.plusMinutes(1));
        cleanup(100).run(false);
    }

    @Test
    void dryRunCountsButWithdrawsAndRemovesNothing() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        Photo used = store.add(NOW.minus(Duration.ofDays(5)));
        usage.used.add(used.id);

        UnattachedMediaCleanup.Report report = cleanup(100).run(true);

        assertThat(report.candidates()).isEqualTo(2);
        assertThat(report.notInUse()).isEqualTo(1);
        assertThat(report.usageUnknown()).isZero();
        assertThat(report.withdrawn()).isZero();
        assertThat(report.removed()).isZero();
        assertThat(old.state).isEqualTo(State.READY);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void anUnusedOldPhotoIsFirstOnlyWithdrawnAndRemovedAfterTheGrace() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));

        UnattachedMediaCleanup.Report first = cleanup(100).run(false);

        assertThat(first.withdrawn()).isEqualTo(1);
        assertThat(first.removed()).isZero();
        assertThat(old.state).isEqualTo(State.WITHDRAWN);
        assertThat(storage.deleted).isEmpty();

        clock.advance(GRACE.minusMinutes(1));
        assertThat(cleanup(100).run(false).removed()).isZero();
        assertThat(storage.deleted).isEmpty();

        clock.advance(Duration.ofMinutes(2));
        UnattachedMediaCleanup.Report removal = cleanup(100).run(false);

        assertThat(removal.removed()).isEqualTo(1);
        assertThat(storage.deleted).containsExactly(old.objectKey, old.smallObjectKey);
        assertThat(store.photos).doesNotContainKey(old.id);
    }

    @Test
    void aSpotCommittedBetweenWithdrawalAndRemovalKeepsItsPhoto() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        cleanup(100).run(false);
        assertThat(old.state).isEqualTo(State.WITHDRAWN);

        // Parking checked the photo while it was still ready; its spot committed after the withdrawal.
        usage.used.add(old.id);
        clock.advance(GRACE.plusMinutes(1));
        UnattachedMediaCleanup.Report report = cleanup(100).run(false);

        assertThat(report.restored()).isEqualTo(1);
        assertThat(old.state).isEqualTo(State.READY);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void aRemovalGraceBelowTenMinutesIsRaised() {
        UnattachedMediaCleanup cleanup = new UnattachedMediaCleanup(store, usage, fence, storage,
                new NoOpTransactionManager(), clock, RETENTION, Duration.ofSeconds(1), 100, 50);

        assertThat(cleanup.removalGrace()).isEqualTo(Duration.ofMinutes(10));
    }

    @Test
    void anOldPhotoWithoutAMarkThatParkingSaysASpotUsesIsNeverDeleted() {
        Photo attachedBeforeThisRelease = store.add(NOW.minus(Duration.ofDays(40)));
        usage.used.add(attachedBeforeThisRelease.id);

        withdrawThenRemove();

        assertThat(attachedBeforeThisRelease.state).isEqualTo(State.READY);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void aPhotoMarkedAttachedIsNoCandidate() {
        Photo attached = store.add(NOW.minus(Duration.ofDays(10)));
        attached.attachedSpot = UUID.randomUUID();

        UnattachedMediaCleanup.Report report = cleanup(100).run(false);

        assertThat(report.candidates()).isZero();
        assertThat(attached.state).isEqualTo(State.READY);
        assertThat(usage.questions).isEmpty();
    }

    @Test
    void aPhotoYoungerThanTheRetentionIsNoCandidate() {
        Photo young = store.add(NOW.minus(RETENTION).plusSeconds(60));

        UnattachedMediaCleanup.Report report = cleanup(100).run(false);

        assertThat(report.candidates()).isZero();
        assertThat(young.state).isEqualTo(State.READY);
    }

    @Test
    void whenParkingCannotBeAskedNothingIsWithdrawnAndTheRowsCountAsUnknown() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        store.add(NOW.minus(Duration.ofDays(5)));
        usage.unreachable = true;

        UnattachedMediaCleanup.Report report = cleanup(1).run(false);

        assertThat(report.parkingUnanswered()).isTrue();
        assertThat(report.usageUnknown()).isEqualTo(2);
        assertThat(report.notInUse()).isZero();
        // Asked once; the rest of the run only counts.
        assertThat(usage.questions).hasSize(1);
        assertThat(old.state).isEqualTo(State.READY);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void aWithdrawnPhotoKeepsItsObjectsWhileParkingCannotBeAskedAgain() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        cleanup(100).run(false);
        usage.unreachable = true;
        clock.advance(GRACE.plusMinutes(1));

        UnattachedMediaCleanup.Report report = cleanup(100).run(false);

        assertThat(report.usageUnknown()).isGreaterThanOrEqualTo(1);
        assertThat(old.state).isEqualTo(State.WITHDRAWN);
        assertThat(storage.deleted).isEmpty();

        usage.unreachable = false;
        cleanup(100).run(false);
        assertThat(store.photos).doesNotContainKey(old.id);
    }

    @Test
    void aPhotoASpotTookAfterTheOwnerStoredItAgainStaysDeletedWithItsObjectsAndIsCounted() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        cleanup(100).run(false);
        usage.used.add(old.id);
        store.restoreConflicts = true;
        clock.advance(GRACE.plusMinutes(1));

        UnattachedMediaCleanup.Report report = cleanup(100).run(false);

        assertThat(report.restoreConflicts()).isEqualTo(1);
        assertThat(old.state).isEqualTo(State.KEPT_DELETED);
        assertThat(storage.deleted).isEmpty();
        // Outside the clean-up for good.
        usage.used.clear();
        cleanup(100).run(false);
        assertThat(store.photos).containsKey(old.id);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void anOwnerBeingErasedIsLeftToTheErasure() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        fence.erased.add(old.owner);

        withdrawThenRemove();

        assertThat(old.state).isEqualTo(State.READY);
        assertThat(storage.deleted).isEmpty();
    }

    @Test
    void aFailedObjectRemovalIsFinishedLaterAndNeverEndsAsAReadyRowWithoutObjects() {
        Photo old = store.add(NOW.minus(Duration.ofDays(4)));
        cleanup(100).run(false);
        storage.failing = true;
        clock.advance(GRACE.plusMinutes(1));

        cleanup(100).run(false);
        assertThat(old.state).isEqualTo(State.WITHDRAWN);
        assertThat(old.removalStarted).isTrue();

        // Even if parking now says a spot uses it, a row whose removal started is only finished.
        usage.used.add(old.id);
        storage.failing = false;
        cleanup(100).run(false);

        assertThat(store.photos).doesNotContainKey(old.id);
        assertThat(store.everReadyAfterRemovalStarted).isFalse();
    }

    @Test
    void parkingIsAskedInBatchesAndAKeptBatchDoesNotHideTheNextOne() {
        List<Photo> photos = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            photos.add(store.add(NOW.minus(Duration.ofDays(10)).plusSeconds(i)));
        }
        usage.used.add(photos.get(0).id);
        usage.used.add(photos.get(1).id);

        cleanup(2).run(false);
        clock.advance(GRACE.plusMinutes(1));
        cleanup(2).run(false);

        assertThat(usage.questions).allMatch(question -> question.size() <= 2);
        assertThat(photos.subList(0, 2)).allMatch(photo -> photo.state == State.READY);
        assertThat(photos.subList(2, 5)).allMatch(photo -> !store.photos.containsKey(photo.id));
    }

    @Test
    void aRunThatStopsAtItsBatchLimitSaysTheCountIsCapped() {
        for (int i = 0; i < 5; i++) {
            store.add(NOW.minus(Duration.ofDays(10)).plusSeconds(i));
        }

        UnattachedMediaCleanup.Report report = cleanup(2, 2).run(true);

        assertThat(report.capped()).isTrue();
        assertThat(report.candidates()).isEqualTo(4);
    }

    /**
     * The photo goes with its spot (D-C4). The unattached clean-up's dry run does not hold it back, as no spot
     * is deleted before parking's own dry run is off; photos that never became a spot stay under it.
     */
    @Test
    void aPhotoOfADeletedSpotIsWithdrawnAndRemovedAlsoInDryRunAndWhateverItsAge() {
        Photo ofDeletedSpot = store.add(NOW.minus(Duration.ofHours(1)));
        ofDeletedSpot.spotDeletedAt = NOW.minusSeconds(60);
        Photo unattached = store.add(NOW.minus(Duration.ofDays(4)));
        cleanup(100).run(false);
        assertThat(unattached.state).isEqualTo(State.WITHDRAWN);
        assertThat(ofDeletedSpot.state).isEqualTo(State.WITHDRAWN);
        clock.advance(GRACE.minusMinutes(1));
        assertThat(cleanup(100).run(true).removed()).isZero();

        clock.advance(Duration.ofMinutes(2));
        UnattachedMediaCleanup.Report report = cleanup(100).run(true);

        assertThat(report.removed()).isEqualTo(1);
        assertThat(store.photos).doesNotContainKey(ofDeletedSpot.id).containsKey(unattached.id);
        assertThat(storage.deleted).containsExactly(ofDeletedSpot.objectKey, ofDeletedSpot.smallObjectKey);
    }

    @Test
    void aPhotoOfADeletedSpotThatAnotherSpotUsesStaysAndIsNotAskedAboutAgain() {
        Photo photo = store.add(NOW.minus(Duration.ofHours(1)));
        photo.spotDeletedAt = NOW.minusSeconds(60);
        usage.used.add(photo.id);

        assertThat(cleanup(100).run(true).ofDeletedSpots()).isZero();
        cleanup(100).run(true);

        assertThat(photo.state).isEqualTo(State.READY);
        assertThat(usage.questions).hasSize(1);
    }

    @Test
    void aPhotoOfADeletedSpotWaitsForAnAnswerAndIsLeftToTheErasureOfItsOwner() {
        Photo photo = store.add(NOW.minus(Duration.ofHours(1)));
        photo.spotDeletedAt = NOW.minusSeconds(60);
        usage.unreachable = true;

        UnattachedMediaCleanup.Report unanswered = cleanup(100).run(true);
        assertThat(unanswered.usageUnknown()).isEqualTo(1);
        assertThat(photo.state).isEqualTo(State.READY);

        usage.unreachable = false;
        fence.erased.add(photo.owner);
        assertThat(cleanup(100).run(true).ofDeletedSpots()).isZero();
        assertThat(photo.state).isEqualTo(State.READY);

        fence.erased.clear();
        assertThat(cleanup(100).run(true).ofDeletedSpots()).isEqualTo(1);
    }

    @Test
    void aBatchLargerThanParkingAcceptsIsRefusedAtStartup() {
        assertThatThrownBy(() -> cleanup(201)).isInstanceOf(IllegalArgumentException.class);
    }

    private enum State { READY, WITHDRAWN, KEPT_DELETED }

    private static final class Photo {
        private final UUID id = UUID.randomUUID();
        private final UUID owner = UUID.randomUUID();
        private final Instant createdAt;
        private final String objectKey;
        private final String smallObjectKey;
        private UUID attachedSpot;
        private Instant spotDeletedAt;
        private State state = State.READY;
        private Instant withdrawnAt;
        private boolean removalStarted;

        private Photo(Instant createdAt) {
            this.createdAt = createdAt;
            this.objectKey = "media/" + owner + "/" + id + ".jpg";
            this.smallObjectKey = "media/" + owner + "/" + id + "-small.jpg";
        }
    }

    private static final class FakeStore implements UnattachedMediaStore {
        private final Map<UUID, Photo> photos = new LinkedHashMap<>();
        private boolean restoreConflicts;
        private boolean everReadyAfterRemovalStarted;

        Photo add(Instant createdAt) {
            Photo photo = new Photo(createdAt);
            photos.put(photo.id, photo);
            return photo;
        }

        private boolean candidate(Photo photo, Instant cutoff) {
            return photo.state == State.READY && photo.attachedSpot == null && photo.createdAt.isBefore(cutoff);
        }

        @Override
        public List<Candidate> candidates(Instant cutoff, Candidate after, int limit) {
            Comparator<Candidate> order = Comparator.comparing(Candidate::createdAt).thenComparing(Candidate::mediaId);
            return photos.values().stream().filter(photo -> candidate(photo, cutoff))
                    .map(photo -> new Candidate(photo.id, photo.owner, photo.createdAt))
                    .filter(c -> after == null || order.compare(c, after) > 0)
                    .sorted(order).limit(limit).toList();
        }

        @Override
        public boolean withdraw(UUID mediaId, Instant cutoff, Instant now) {
            Photo photo = photos.get(mediaId);
            if (photo == null || !candidate(photo, cutoff)) {
                return false;
            }
            photo.state = State.WITHDRAWN;
            photo.withdrawnAt = now;
            return true;
        }

        private boolean ofDeletedSpot(Photo photo) {
            return photo.state == State.READY && photo.attachedSpot == null && photo.spotDeletedAt != null;
        }

        @Override
        public List<OfDeletedSpot> ofDeletedSpots(OfDeletedSpot after, int limit) {
            Comparator<OfDeletedSpot> order =
                    Comparator.comparing(OfDeletedSpot::spotDeletedAt).thenComparing(OfDeletedSpot::mediaId);
            return photos.values().stream().filter(this::ofDeletedSpot)
                    .map(photo -> new OfDeletedSpot(photo.id, photo.owner, photo.spotDeletedAt))
                    .filter(photo -> after == null || order.compare(photo, after) > 0)
                    .sorted(order).limit(limit).toList();
        }

        @Override
        public boolean withdrawOfDeletedSpot(UUID mediaId, Instant now) {
            Photo photo = photos.get(mediaId);
            if (photo == null || !ofDeletedSpot(photo)) {
                return false;
            }
            photo.state = State.WITHDRAWN;
            photo.withdrawnAt = now;
            return true;
        }

        @Override
        public void keepAfterDeletedSpot(UUID mediaId) {
            photos.get(mediaId).spotDeletedAt = null;
        }

        @Override
        public List<Withdrawn> withdrawn(Instant withdrawnBefore, boolean ofDeletedSpotsOnly, Withdrawn after,
                                         int limit) {
            Comparator<Withdrawn> order = Comparator.comparing(Withdrawn::withdrawnAt).thenComparing(Withdrawn::mediaId);
            return photos.values().stream()
                    .filter(photo -> photo.state == State.WITHDRAWN && photo.withdrawnAt.isBefore(withdrawnBefore)
                            && (photo.spotDeletedAt != null || !ofDeletedSpotsOnly))
                    .map(p -> new Withdrawn(p.id, p.owner, p.objectKey, p.smallObjectKey, p.withdrawnAt,
                            p.removalStarted))
                    .filter(w -> after == null || order.compare(w, after) > 0)
                    .sorted(order).limit(limit).toList();
        }

        @Override
        public boolean markRemovalStarted(UUID mediaId, Instant now) {
            Photo photo = photos.get(mediaId);
            if (photo == null || photo.state != State.WITHDRAWN) {
                return false;
            }
            photo.removalStarted = true;
            return true;
        }

        @Override
        public boolean restore(UUID mediaId, Instant now) {
            if (restoreConflicts) {
                throw new DataIntegrityViolationException("uq_media_files_owner_checksum_live");
            }
            Photo photo = photos.get(mediaId);
            if (photo == null || photo.state != State.WITHDRAWN || photo.removalStarted) {
                everReadyAfterRemovalStarted |= photo != null && photo.removalStarted;
                return false;
            }
            photo.state = State.READY;
            return true;
        }

        @Override
        public void keepWithdrawn(UUID mediaId) {
            Photo photo = photos.get(mediaId);
            if (!photo.removalStarted) {
                photo.state = State.KEPT_DELETED;
            }
        }

        @Override
        public boolean removeRow(UUID mediaId) {
            Photo photo = photos.get(mediaId);
            if (photo == null || photo.state != State.WITHDRAWN) {
                return false;
            }
            photos.remove(mediaId);
            return true;
        }
    }

    private static final class FakeUsage implements SpotMediaUsage {
        private final Set<UUID> used = new HashSet<>();
        private final Map<UUID, Integer> usedFromQuestion = new LinkedHashMap<>();
        private final List<List<UUID>> questions = new ArrayList<>();
        private boolean unreachable;
        private int unreachableFromQuestion = Integer.MAX_VALUE;

        @Override
        public Set<UUID> inUse(Collection<UUID> mediaIds) {
            questions.add(List.copyOf(mediaIds));
            if (unreachable || questions.size() >= unreachableFromQuestion) {
                throw new UsageUnknownException("unreachable");
            }
            Set<UUID> answer = new HashSet<>();
            for (UUID id : mediaIds) {
                if (used.contains(id) || questions.size() >= usedFromQuestion.getOrDefault(id, Integer.MAX_VALUE)) {
                    answer.add(id);
                }
            }
            return answer;
        }
    }

    private static final class FakeFence implements MediaOwnerFence {
        private final Set<UUID> erased = new HashSet<>();

        @Override
        public boolean admitWrite(UUID ownerUserId) {
            return !erased.contains(ownerUserId);
        }

        @Override
        public void holdForErasure(UUID ownerUserId) {
        }
    }

    private static final class FakeStorage implements MediaStoragePort {
        private final List<String> deleted = new ArrayList<>();
        private boolean failing;

        @Override
        public void delete(String objectKey) {
            if (failing) {
                throw new IllegalStateException("store down");
            }
            deleted.add(objectKey);
        }

        @Override
        public StoredObject store(String objectKey, byte[] content, String contentType) {
            throw new UnsupportedOperationException();
        }

        @Override
        public byte[] load(String objectKey) {
            throw new UnsupportedOperationException();
        }

        @Override
        public String generatePresignedGetUrl(String objectKey, Instant signedAt, Duration ttl) {
            throw new UnsupportedOperationException();
        }

        @Override
        public List<StoredVersion> versionsOf(String bucket, String objectKey) {
            throw new UnsupportedOperationException();
        }

        @Override
        public List<StoredVersion> versionsUnder(String prefix) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void removeVersion(StoredVersion version) {
            throw new UnsupportedOperationException();
        }
    }

    private static final class NoOpTransactionManager extends AbstractPlatformTransactionManager {
        @Override
        protected Object doGetTransaction() {
            return new Object();
        }

        @Override
        protected void doBegin(Object transaction, TransactionDefinition definition) {
        }

        @Override
        protected void doCommit(DefaultTransactionStatus status) {
        }

        @Override
        protected void doRollback(DefaultTransactionStatus status) {
        }
    }
}
