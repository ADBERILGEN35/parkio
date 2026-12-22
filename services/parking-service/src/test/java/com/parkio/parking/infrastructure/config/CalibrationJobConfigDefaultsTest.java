package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.lifecycle.ContinuousCalibrationJob;
import com.parkio.parking.infrastructure.persistence.CalibrationAttemptsAdapter;
import java.util.Arrays;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;

/** The fallbacks in the calibration job's code and the defaults in application.yml are the same values. */
class CalibrationJobConfigDefaultsTest {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\$\\{([^:}]+):([^}]*)}");

    @Test
    void codeDefaultsEqualTheConfiguredDefaults() throws Exception {
        assertSameDefault(ContinuousCalibrationJob.class.getMethod("processPendingCalibration")
                .getAnnotation(Scheduled.class).fixedDelayString());
        assertSameDefault(value(ContinuousCalibrationJob.class));
        assertSameDefault(value(CalibrationAttemptsAdapter.class));
    }

    private static String value(Class<?> type) {
        return Arrays.stream(type.getConstructors()[0].getParameters())
                .map(parameter -> parameter.getAnnotation(Value.class))
                .filter(Objects::nonNull).findFirst().orElseThrow().value();
    }

    private static void assertSameDefault(String placeholder) {
        Matcher code = PLACEHOLDER.matcher(placeholder);
        assertThat(code.matches()).as(placeholder).isTrue();
        String configured = MainApplicationYaml.propertySources().stream()
                .map(source -> source.getProperty(code.group(1)))
                .filter(Objects::nonNull).findFirst().orElseThrow().toString();
        Matcher configuredDefault = PLACEHOLDER.matcher(configured);
        assertThat(configuredDefault.matches()).as(configured).isTrue();
        assertThat(code.group(2)).as(code.group(1)).isEqualTo(configuredDefault.group(2));
    }
}
