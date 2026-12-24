package com.parkio.media.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * Settings production must be able to change are mapped in the Compose apps overlay with the same
 * default as {@code application.yml}: the overlay's own {@code :-default} wins over the YAML one, so a
 * mapping with another default would silently change the rule.
 */
class MediaComposeDefaultsTest {

    private static final Path APPLICATION_YML = Path.of("src/main/resources/application.yml");
    private static final Path COMPOSE = Path.of("../../docker/docker-compose.apps.yml");

    @ParameterizedTest
    @CsvSource({
            "PARKIO_MEDIA_MIN_IMAGE_SHORT_EDGE, 480",
            "PARKIO_MEDIA_UPLOAD_HOURLY_ATTEMPTS, 30",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_ENABLED, true",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_DRY_RUN, true",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_RETENTION, P3D",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_REMOVAL_GRACE, PT24H",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_BATCH_SIZE, 100",
            "PARKIO_MEDIA_UNATTACHED_CLEANUP_FIXED_DELAY_MS, 3600000",
    })
    void composeMapsTheSettingWithTheApplicationDefault(String key, String expectedDefault) throws IOException {
        assertThat(defaultIn(APPLICATION_YML, "\\$\\{" + key + ":([^}]*)}")).isEqualTo(expectedDefault);
        assertThat(defaultIn(COMPOSE, "(?m)^\\s+" + key + ": \\$\\{" + key + ":-([^}]*)}")).isEqualTo(expectedDefault);
    }

    private static String defaultIn(Path file, String regex) throws IOException {
        Matcher matcher = Pattern.compile(regex).matcher(Files.readString(file, StandardCharsets.UTF_8));
        assertThat(matcher.find()).as("%s maps %s", file, regex).isTrue();
        String value = matcher.group(1);
        assertThat(matcher.find()).as("%s maps it once", file).isFalse();
        return value;
    }
}
