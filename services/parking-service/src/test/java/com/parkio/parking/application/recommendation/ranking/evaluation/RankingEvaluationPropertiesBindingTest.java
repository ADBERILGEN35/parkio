package com.parkio.parking.application.recommendation.ranking.evaluation;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;

/** The traffic class settings as the production application.yml binds them from the environment. */
class RankingEvaluationPropertiesBindingTest {

    private static final String TRAFFIC_CLASS = "PARKIO_SPA_RANKING_EVALUATION_TRAFFIC_CLASS";
    private static final String QA_USERS = "PARKIO_SPA_RANKING_EVALUATION_CONTROLLED_QA_USER_IDS";
    private static final String FIRST_ID = "11111111-1111-1111-1111-111111111111";
    private static final String SECOND_ID = "22222222-2222-2222-2222-222222222222";
    private static final UUID FIRST = UUID.fromString(FIRST_ID);
    private static final UUID SECOND = UUID.fromString(SECOND_ID);

    @Test
    void trafficIsUnknownAndNobodyIsATestAccountByDefault() throws IOException {
        contextWith(Map.of()).run(context -> assertThat(snapshot(context.getBean(RankingEvaluationProperties.class)))
                .satisfies(config -> {
                    assertThat(config.trafficClass()).isEqualTo(RankingEvaluationTrafficClass.UNKNOWN);
                    assertThat(config.controlledQaUserIds()).isEmpty();
                }));
    }

    /** What the Compose overlay passes when the operator sets nothing: an empty value, not an absent one. */
    @Test
    void anEmptyListOfTestAccountsBinds() throws IOException {
        contextWith(Map.of(QA_USERS, "")).run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(snapshot(context.getBean(RankingEvaluationProperties.class)).controlledQaUserIds()).isEmpty();
        });
    }

    @Test
    void theOperatorStatesTheClassAndTheTestAccounts() throws IOException {
        contextWith(Map.of(TRAFFIC_CLASS, "ORGANIC", QA_USERS, FIRST + ", " + SECOND)).run(context -> {
            var config = snapshot(context.getBean(RankingEvaluationProperties.class));
            assertThat(config.trafficClass()).isEqualTo(RankingEvaluationTrafficClass.ORGANIC);
            assertThat(config.controlledQaUserIds()).containsExactlyInAnyOrder(FIRST, SECOND);
        });
    }

    @ParameterizedTest
    @ValueSource(strings = {FIRST_ID + ",", "," + FIRST_ID, FIRST_ID + ",," + SECOND_ID})
    void aCommaTooManyInTheListNamesNobody(String list) throws IOException {
        contextWith(Map.of(QA_USERS, list)).run(context -> assertThat(
                        snapshot(context.getBean(RankingEvaluationProperties.class)).controlledQaUserIds())
                .isEqualTo(list.contains(SECOND_ID) ? Set.of(FIRST, SECOND) : Set.of(FIRST)));
    }

    @Test
    void aMisspeltClassStopsTheStartInsteadOfCountingAsSomethingElse() throws IOException {
        contextWith(Map.of(TRAFFIC_CLASS, "ORGANICS")).run(context -> assertThat(context).hasFailed());
    }

    private static RankingEvaluationProperties.EvaluationConfiguration snapshot(RankingEvaluationProperties properties) {
        return properties.snapshot();
    }

    private static ApplicationContextRunner contextWith(Map<String, Object> environment) throws IOException {
        PropertySource<?> production = new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"))
                .getFirst();
        return new ApplicationContextRunner()
                .withInitializer(context -> {
                    var sources = context.getEnvironment().getPropertySources();
                    sources.addFirst(new MapPropertySource("operator", environment));
                    sources.addLast(production);
                })
                .withUserConfiguration(Bound.class);
    }

    @Configuration
    @EnableConfigurationProperties(RankingEvaluationProperties.class)
    static class Bound {}
}
