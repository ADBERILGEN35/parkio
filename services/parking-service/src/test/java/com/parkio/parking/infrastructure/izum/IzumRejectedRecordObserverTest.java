package com.parkio.parking.infrastructure.izum;

import static com.parkio.parking.infrastructure.izum.IzumRejectedRecordObserver.MAX_LOGGED_RECORDS;
import static com.parkio.parking.infrastructure.izum.IzumRejectedRecordObserver.METRIC;
import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver.Rejection;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** A rejected IZUM record is named for the operator: its ufid and reason codes, in a bounded number of lines. */
@ExtendWith(OutputCaptureExtension.class)
class IzumRejectedRecordObserverTest {
    private static final String LINE = "municipal_sync_record_rejected ";
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final IzumRejectedRecordObserver observer = new IzumRejectedRecordObserver(registry);

    @Test
    void eachRejectedRecordIsLoggedWithItsUfidAndReasonCodes(CapturedOutput output) {
        observer.observe(List.of(
                new Rejection("NEDAP-TR-IZM-004", List.of("name_missing", "latitude_invalid")),
                new Rejection("NEDAP-TR-IZM-009", List.of("ufid_repeated")),
                new Rejection(null, List.of("ufid_missing"))));

        String log = output.getOut();
        assertThat(log).contains(LINE + "sourceKey=izmir-izum-otoparklar ufid=\"NEDAP-TR-IZM-004\""
                + " reasons=name_missing,latitude_invalid");
        assertThat(log).contains(LINE + "sourceKey=izmir-izum-otoparklar ufid=\"NEDAP-TR-IZM-009\""
                + " reasons=ufid_repeated");
        assertThat(log).contains(LINE + "sourceKey=izmir-izum-otoparklar ufid=\"\" reasons=ufid_missing");
        assertThat(occurrences(log, LINE)).isEqualTo(3);
        assertThat(log).doesNotContain("municipal_sync_records_rejected_not_logged");
    }

    @Test
    void aRunLogsALimitedNumberOfRecordsAndCountsTheRest(CapturedOutput output) {
        List<Rejection> rejections = new ArrayList<>();
        for (int i = 1; i <= MAX_LOGGED_RECORDS + 7; i++) {
            rejections.add(new Rejection("ufid-" + i, List.of("name_missing")));
        }

        observer.observe(rejections);

        String log = output.getOut();
        assertThat(occurrences(log, LINE)).isEqualTo(MAX_LOGGED_RECORDS);
        assertThat(log).contains("ufid=\"ufid-" + MAX_LOGGED_RECORDS + "\"")
                .doesNotContain("ufid=\"ufid-" + (MAX_LOGGED_RECORDS + 1) + "\"");
        assertThat(log).contains("municipal_sync_records_rejected_not_logged sourceKey=izmir-izum-otoparklar"
                + " rejected=" + (MAX_LOGGED_RECORDS + 7) + " logged=" + MAX_LOGGED_RECORDS);
        assertThat(count("name_missing")).isEqualTo(MAX_LOGGED_RECORDS + 7);
    }

    @Test
    void theLimitAppliesToEachRun(CapturedOutput output) {
        observer.observe(List.of(new Rejection("ufid-1", List.of("name_missing"))));
        observer.observe(List.of(new Rejection("ufid-1", List.of("name_missing"))));

        assertThat(occurrences(output.getOut(), LINE)).isEqualTo(2);
        assertThat(count("name_missing")).isEqualTo(2.0);
    }

    @Test
    void anUnprintableUfidCannotForgeALogLine(CapturedOutput output) {
        String hostile = "bad\nmunicipal_sync_complete forged" + "x".repeat(60);

        observer.observe(List.of(new Rejection(hostile, List.of("ufid_too_long"))));

        assertThat(output.getOut())
                .contains("ufid=\"bad?municipal_sync_complete forged" + "x".repeat(6) + "…\" reasons=ufid_too_long")
                .doesNotContain("\nmunicipal_sync_complete forged");
    }

    @Test
    void aQuoteOrBackslashInTheUfidCannotEndItsQuotedToken(CapturedOutput output) {
        observer.observe(List.of(new Rejection("A\" reasons=none forged=\"\\", List.of("name_missing"))));

        assertThat(output.getOut())
                .contains("ufid=\"A\\\" reasons=none forged=\\\"\\\\\" reasons=name_missing");
    }

    @Test
    void rejectedRecordsAreCountedByReasonWithTheSourceAndReasonLabelsOnly() {
        observer.observe(List.of(
                new Rejection("a", List.of("name_missing", "latitude_invalid")),
                new Rejection("b", List.of("latitude_invalid")),
                new Rejection("b", List.of("ufid_repeated"))));

        assertThat(count("name_missing")).isEqualTo(1.0);
        assertThat(count("latitude_invalid")).isEqualTo(2.0);
        assertThat(count("ufid_repeated")).isEqualTo(1.0);
        assertThat(registry.find(METRIC).counters()).hasSize(3).allSatisfy(counter ->
                assertThat(counter.getId().getTags()).extracting(Tag::getKey)
                        .containsExactlyInAnyOrder("source_key", "reason"));
    }

    @Test
    void aRunWithoutRejectedRecordsLogsAndCountsNothing(CapturedOutput output) {
        observer.observe(List.of());

        assertThat(output.getOut()).doesNotContain("municipal_sync_record");
        assertThat(registry.find(METRIC).counters()).isEmpty();
    }

    private double count(String reason) {
        Counter counter = registry.find(METRIC).tag("reason", reason).counter();
        return counter == null ? 0 : counter.count();
    }

    private static int occurrences(String text, String part) {
        return text.split(java.util.regex.Pattern.quote(part), -1).length - 1;
    }
}
