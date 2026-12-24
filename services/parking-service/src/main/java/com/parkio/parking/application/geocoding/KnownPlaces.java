package com.parkio.parking.application.geocoding;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.core.io.ClassPathResource;

/** The districts and quarters of {@code geocoding/known-places.txt}, and what a text with a slip in one means. */
final class KnownPlaces {
    /** In a shorter word one slip makes another word of it. */
    static final int SHORTEST_WITH_A_SLIP = 5;
    static final int SHORTEST_BEGINNING = 3;
    /** The provider has lines under these names, which are no places to go to (DQ-7), and few of the stations. */
    private static final Pattern VEHICLE = Pattern.compile("(metro|tramvay|izban|marmaray).*");
    private static final Pattern STATION = Pattern.compile("(istasyon|dura[kg]).*");

    private static final List<String> NAMES = read();
    private static final Map<String, String> NAME_BY_FOLDED =
            NAMES.stream().collect(Collectors.toUnmodifiableMap(FoldedText::of, Function.identity()));

    private KnownPlaces() {}

    static List<String> all() {
        return NAMES;
    }

    /**
     * Whether the folded words name districts and quarters and nothing else, the last one perhaps half typed.
     * "4. Levent" is a quarter; "Kordon 4" is a car park.
     */
    static boolean isOnly(List<String> words) {
        String last = words.getLast();
        return !isNumber(last) && words.stream().allMatch(word -> isNumber(word) || NAME_BY_FOLDED.containsKey(word)
                || !oneSlipFrom(word).isEmpty()
                || word.equals(last) && word.length() >= SHORTEST_BEGINNING
                        && NAME_BY_FOLDED.keySet().stream().anyMatch(name -> name.startsWith(word)));
    }

    /** The text without a vehicle and with every slip put right; empty when that changes nothing. */
    static Optional<String> meant(String text) {
        List<String> typed = List.of(text.trim().split("\\s+"));
        List<String> meant = new ArrayList<>();
        boolean afterVehicle = false;
        for (String word : typed) {
            String folded = FoldedText.of(word);
            afterVehicle = VEHICLE.matcher(folded).matches() || afterVehicle && STATION.matcher(folded).matches();
            if (!afterVehicle) {
                List<String> places = NAME_BY_FOLDED.containsKey(folded) ? List.of() : oneSlipFrom(folded);
                meant.add(places.size() == 1 ? places.getFirst() : word);
            }
        }
        return meant.equals(typed) || meant.isEmpty() ? Optional.empty() : Optional.of(String.join(" ", meant));
    }

    static boolean isNumber(String word) {
        return word.chars().allMatch(Character::isDigit);
    }

    private static List<String> oneSlipFrom(String word) {
        return word.length() < SHORTEST_WITH_A_SLIP ? List.of()
                : NAME_BY_FOLDED.entrySet().stream().filter(place -> FoldedText.oneSlipApart(word, place.getKey()))
                        .map(Map.Entry::getValue).toList();
    }

    private static List<String> read() {
        try {
            return new ClassPathResource("geocoding/known-places.txt").getContentAsString(StandardCharsets.UTF_8)
                    .lines().filter(line -> !line.isBlank() && !line.startsWith("#"))
                    .flatMap(line -> Stream.of(line.substring(line.indexOf(" | ") + 3).split(", "))).toList();
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }
}
