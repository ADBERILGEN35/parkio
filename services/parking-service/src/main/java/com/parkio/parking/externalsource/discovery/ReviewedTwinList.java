package com.parkio.parking.externalsource.discovery;

import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.core.io.ClassPathResource;

/** The reviewed list of car parks that İZUM serves and İZELMAN's lists name once more. */
public final class ReviewedTwinList {
    /** {@code izelmanName} is the name as the city's list writes it, double spaces included. */
    public record Pair(String izumId, String izelmanSourceKey, String izelmanName, String reason) {}

    private static final List<Pair> PAIRS = read();

    private ReviewedTwinList() {}

    public static List<Pair> pairs() {
        return PAIRS;
    }

    private static List<Pair> read() {
        try {
            return parse(new ClassPathResource("municipal/reviewed-twins.txt")
                    .getContentAsString(StandardCharsets.UTF_8));
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }

    static List<Pair> parse(String text) {
        Set<String> named = new HashSet<>();
        return text.lines().filter(line -> !line.isBlank() && !line.startsWith("#")).map(line -> {
            String[] cells = line.split(" \\| ", -1);
            if (cells.length != 4 || List.of(cells).stream().anyMatch(String::isBlank)
                    || !MunicipalSourceIdentity.isIzelman(cells[1]) || !named.add(cells[1] + "|" + cells[2])) {
                throw new IllegalStateException("reviewed twin list cannot be read: " + line);
            }
            return new Pair(cells[0], cells[1], cells[2], cells[3]);
        }).toList();
    }
}
