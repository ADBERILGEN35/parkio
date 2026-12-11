package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;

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
 * Binds the set-aside alerts of the trust, reward and fraud shadow jobs in {@code docker/prometheus/alerts.yml}
 * to the gauges parking-service exports, to their runbook sections and to their promtool cases in
 * {@code alerts.test.yml}, which only {@code scripts/observability-validate.sh} runs (it needs Docker).
 */
class ShadowSetAsideAlertConfigTest {

    /** Alert name to the gauge's Prometheus name (Micrometer's dotted name with underscores). */
    private static final Map<String, String> GAUGE_OF_ALERT = Map.of(
            "ParkioTrustOutcomesSetAside", TrustShadowSetAsideMetrics.GAUGE.replace('.', '_'),
            "ParkioRewardOutcomesSetAside", RewardShadowSetAsideMetrics.GAUGE.replace('.', '_'),
            "ParkioFraudOutcomesSetAside", FraudShadowSetAsideMetrics.GAUGE.replace('.', '_'));
    private static final String RUNBOOK_URL =
            "https://github.com/ADBERILGEN35/parkio/blob/api/docs/operations/alert-response-runbook.md#";
    private static final String VALUE_TEMPLATE = "{{ $value | printf \"%.0f\" }}";

    @Test
    void eachAlertWatchesItsGaugeForAnHourWithARunbookSection() throws IOException {
        List<String> runbook =
                Files.readAllLines(resolve("docs/operations/alert-response-runbook.md"), StandardCharsets.UTF_8);
        for (Map.Entry<String, String> alert : GAUGE_OF_ALERT.entrySet()) {
            Map<String, Object> rule = rule(alert.getKey());

            assertThat(rule.get("expr")).as(alert.getKey())
                    .isEqualTo(alert.getValue() + "{service=\"parking-service\"} > 0");
            assertThat(rule.get("for")).as(alert.getKey()).isEqualTo("1h");
            assertThat(rule.get("labels")).as(alert.getKey()).isEqualTo(Map.of("severity", "warning"));
            assertThat(map(rule.get("annotations")).get("runbook_url")).as(alert.getKey())
                    .isEqualTo(RUNBOOK_URL + alert.getKey().toLowerCase(Locale.ROOT));
            assertThat(runbook).as(alert.getKey()).contains("## " + alert.getKey());
        }
    }

    @Test
    void promtoolCasesFireEachAlertWithTheRuleAnnotations() throws IOException {
        List<String> firing = new ArrayList<>();
        for (Map<String, Object> test : maps(load("docker/prometheus/tests/alerts.test.yml").get("tests"))) {
            for (Map<String, Object> ruleTest : maps(test.get("alert_rule_test"))) {
                String alert = (String) ruleTest.get("alertname");
                if (!GAUGE_OF_ALERT.containsKey(alert)) {
                    continue;
                }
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

        assertThat(firing).containsAll(GAUGE_OF_ALERT.keySet());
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

    private static Map<String, Object> rule(String alert) throws IOException {
        return maps(load("docker/prometheus/alerts.yml").get("groups")).stream()
                .flatMap(group -> maps(group.get("rules")).stream())
                .filter(rule -> alert.equals(rule.get("alert")))
                .findFirst()
                .orElseThrow(() -> new AssertionError(alert + " is not in docker/prometheus/alerts.yml"));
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
