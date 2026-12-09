package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.UserSuspendedReemissionService;
import com.parkio.auth.application.UserSuspendedReemissionService.BatchResult;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class UserSuspendedReemissionCommandTest {

    @Test
    void aRunGoesOnUntilABatchComesBackShort() {
        ScriptedService service = new ScriptedService(List.of(
                new BatchResult(2, 2, 0, new UUID(0L, 2L)),
                new BatchResult(2, 1, 1, new UUID(0L, 4L)),
                new BatchResult(1, 1, 0, new UUID(0L, 5L))));

        UserSuspendedReemissionCommand.Report report = new UserSuspendedReemissionCommand(service, false, 2, 10).reemit();

        assertThat(report.batches()).isEqualTo(3);
        assertThat(report.scanned()).isEqualTo(5);
        assertThat(report.emitted()).isEqualTo(4);
        assertThat(report.alreadyEmitted()).isEqualTo(1);
        assertThat(report.complete()).isTrue();
        assertThat(report.failed()).isFalse();
        assertThat(report.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_DONE);
        assertThat(service.startedAfter).containsExactly(null, new UUID(0L, 2L), new UUID(0L, 4L));
    }

    @Test
    void aRunStopsAtItsBatchCapAndAtAFailure() {
        ScriptedService capped = new ScriptedService(List.of(
                new BatchResult(2, 2, 0, new UUID(0L, 2L)), new BatchResult(2, 2, 0, new UUID(0L, 4L))));
        UserSuspendedReemissionCommand.Report atCap = new UserSuspendedReemissionCommand(capped, false, 2, 1).reemit();
        assertThat(atCap.batches()).isEqualTo(1);
        assertThat(atCap.complete()).isFalse();
        assertThat(atCap.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_INCOMPLETE);

        ScriptedService failing = new ScriptedService(List.of());
        UserSuspendedReemissionCommand.Report failed = new UserSuspendedReemissionCommand(failing, false, 2, 5).reemit();
        assertThat(failed.failed()).isTrue();
        assertThat(failed.complete()).isFalse();
        assertThat(failed.exitCode()).isEqualTo(UserSuspendedReemissionLaunch.EXIT_FAILED);
    }

    private static final class ScriptedService extends UserSuspendedReemissionService {
        private final List<BatchResult> batches;
        private final List<UUID> startedAfter = new ArrayList<>();

        ScriptedService(List<BatchResult> batches) {
            super(null, null, null, null);
            this.batches = batches;
        }

        @Override
        public BatchResult reemitBatch(UUID afterId, int batchSize, boolean dryRun) {
            if (startedAfter.size() >= batches.size()) {
                throw new IllegalStateException("synthetic batch failure");
            }
            startedAfter.add(afterId);
            return batches.get(startedAfter.size() - 1);
        }
    }
}
