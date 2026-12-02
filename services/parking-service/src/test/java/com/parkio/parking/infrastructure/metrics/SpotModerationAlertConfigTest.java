package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.port.ModerationMetricsPort.FailurePath;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.yaml.snakeyaml.Yaml;

/**
 * Binds the #807 alerts in {@code docker/prometheus/alerts.yml} to the series
 * {@link ModerationLifecycleMetrics} exports, to their runbook sections and to their promtool
 * cases, which only {@code scripts/observability-validate.sh} runs (it needs Docker).
 */
class SpotModerationAlertConfigTest {

    private static final String OVERDUE = "ParkioSpotReviewOverdue";
    private static final String EXPIRED = "ParkioSpotReviewExpired";
    private static final String RUNBOOK_URL =
            "https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/alert-response-runbook.md#";
    private static final String VALUE_TEMPLATE = "{{ $value | printf \"%.0f\" }}";

    @Test
    void overdueAlertWatchesTheOverdueGaugeForTenMinutes() throws IOException {
        Map<String, Object> rule = rule(OVERDUE);

        assertThat(rule.get("expr")).isEqualTo(
                prometheusName(ModerationLifecycleMetrics.OVERDUE_GAUGE) + "{service=\"parking-service\"} > 0");
        assertThat(rule.get("for")).isEqualTo("10m");
        assertWarningWithRunbookSection(rule, OVERDUE);
    }

    @Test
    void expiredAlertWatchesStaleFailuresOfTheTimeoutJobOnly() throws IOException {
        Map<String, Object> rule = rule(EXPIRED);
        String series = prometheusName(ModerationLifecycleMetrics.FAILED_COUNTER) + "_total{service=\"parking-service\","
                + "reason=\"" + ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION + "\","
                + "path=\"" + ModerationLifecycleMetrics.pathTag(FailurePath.TIMEOUT_JOB) + "\"}";

        assertThat((String) rule.get("expr")).contains(
                "increase(" + series + "[1h]) > 0",
                series + " > 0",
                "unless present_over_time(" + series + "[1h] offset 1h)");
        assertThat(rule).doesNotContainKey("for");
        assertWarningWithRunbookSection(rule, EXPIRED);
    }

    @Test
    void promtoolCasesExpectTheRuleAnnotationsAndTheValidationScriptRunsThem() throws IOException {
        List<String> firing = new ArrayList<>();
        for (Map<String, Object> test : maps(load("docker/prometheus/tests/spot-moderation.test.yml").get("tests"))) {
            for (Map<String, Object> ruleTest : maps(test.get("alert_rule_test"))) {
                String alert = (String) ruleTest.get("alertname");
                Map<String, Object> annotations = map(rule(alert).get("annotations"));
                for (Map<String, Object> expected : maps(ruleTest.get("exp_alerts"))) {
                    firing.add(alert);
                    Map<String, Object> expectedAnnotations = map(expected.get("exp_annotations"));
                    assertThat(expectedAnnotations).containsOnlyKeys(annotations.keySet());
                    assertThat(expectedAnnotations.get("summary")).isEqualTo(annotations.get("summary"));
                    assertThat(expectedAnnotations.get("runbook_url")).isEqualTo(annotations.get("runbook_url"));
                    assertThat((String) expectedAnnotations.get("description"))
                            .matches(rendered((String) annotations.get("description")));
                }
            }
        }

        assertThat(firing).contains(OVERDUE, EXPIRED);
        assertThat(Files.readString(resolve("scripts/observability-validate.sh"), StandardCharsets.UTF_8))
                .contains("promtool test rules /etc/prometheus/tests/spot-moderation.test.yml");
    }

    private static void assertWarningWithRunbookSection(Map<String, Object> rule, String alert) throws IOException {
        assertThat(rule.get("labels")).isEqualTo(Map.of("severity", "warning"));
        assertThat(map(rule.get("annotations")).get("runbook_url")).isEqualTo(RUNBOOK_URL + alert.toLowerCase(Locale.ROOT));
        assertThat(Files.readAllLines(resolve("docs/operations/alert-response-runbook.md"), StandardCharsets.UTF_8))
                .contains("## " + alert);
    }

    /** The description as promtool renders it, with any whole-number {@code $value}. */
    private static String rendered(String description) {
        int at = description.indexOf(VALUE_TEMPLATE);
        if (at < 0) {
            return Pattern.quote(description);
        }
        return Pattern.quote(description.substring(0, at)) + "\\d+"
                + Pattern.quote(description.substring(at + VALUE_TEMPLATE.length()));
    }

    /** Micrometer's Prometheus name for a dotted meter name; a counter is exported with a further {@code _total}. */
    private static String prometheusName(String meterName) {
        return meterName.replace('.', '_');
    }

    private static Map<String, Object> rule(String alert) throws IOException {
        return maps(load("docker/prometheus/alerts.yml").get("groups")).stream()
                .filter(group -> "parkio-spot-moderation".equals(group.get("name")))
                .flatMap(group -> maps(group.get("rules")).stream())
                .filter(rule -> alert.equals(rule.get("alert")))
                .findFirst()
                .orElseThrow(() -> new AssertionError(alert + " is not in the parkio-spot-moderation group"));
    }

    private static Map<String, Object> load(String relative) throws IOException {
        return map(new Yaml().load(Files.readString(resolve(relative), StandardCharsets.UTF_8)));
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> maps(Object list) {
        return list == null ? List.of() : (List<Map<String, Object>>) list;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Object value) {
        return (Map<String, Object>) value;
    }

    private static Path resolve(String relative) {
        Path cwd = Path.of("").toAbsolutePath();
        Path direct = cwd.resolve(relative);
        if (Files.exists(direct)) {
            return direct;
        }
        Path nested = cwd.resolve("../../" + relative).normalize();
        if (Files.exists(nested)) {
            return nested;
        }
        throw new IllegalStateException("Cannot resolve " + relative + " from " + cwd);
    }
}
