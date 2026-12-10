package com.parkio.parking.testsupport;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;

/**
 * The parking migrations on the classpath, so a test proves that every migration was applied without
 * naming the newest one: packages that add migrations do not have to edit those tests. Versions may
 * have gaps (an unused number is never filled later), so counts come from the files, not the numbers.
 */
public final class ParkingMigrations {

    private static final Pattern VERSIONED = Pattern.compile("^V(\\d+)__.+\\.sql$");
    private static final List<Integer> VERSIONS = findVersions();

    private ParkingMigrations() {
    }

    /** The highest {@code V<n>__*.sql} under {@code db/migration}, as Flyway reports it ("49"). */
    public static String latestVersion() {
        return String.valueOf(VERSIONS.get(VERSIONS.size() - 1));
    }

    /** How many versioned migrations there are. */
    public static int count() {
        return VERSIONS.size();
    }

    /** How many versioned migrations come after {@code version}: what a migrate from it applies. */
    public static int countAfter(int version) {
        return (int) VERSIONS.stream().filter(v -> v > version).count();
    }

    private static List<Integer> findVersions() {
        try {
            Resource[] resources = new PathMatchingResourcePatternResolver()
                    .getResources("classpath*:db/migration/V*__*.sql");
            List<Integer> versions = new java.util.ArrayList<>();
            for (Resource resource : resources) {
                Matcher matcher = VERSIONED.matcher(String.valueOf(resource.getFilename()));
                if (matcher.matches()) {
                    versions.add(Integer.parseInt(matcher.group(1)));
                }
            }
            if (versions.isEmpty()) {
                throw new IllegalStateException("No versioned migration found under db/migration");
            }
            return versions.stream().distinct().sorted().toList();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
