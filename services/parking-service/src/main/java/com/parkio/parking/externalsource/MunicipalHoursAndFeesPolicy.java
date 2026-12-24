package com.parkio.parking.externalsource;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Reads what a source stored about its hours and about paying: İSPARK's {@code workHours} and
 * {@code freeTimeMinutes}, İZUM's {@code openingHours}, {@code nonstop} and {@code isPaid}, the two times of
 * İZELMAN's lists. A text that is not clearly one time to open and one to close says nothing: a driver is better
 * off without hours than with wrong ones.
 */
public final class MunicipalHoursAndFeesPolicy {
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Locale TURKISH = Locale.forLanguageTag("tr-TR");
    private static final String TIME = "(?:[01]\\d|2[0-3]):[0-5]\\d|24:00";
    private static final Pattern FROM_TO = Pattern.compile("\\s*(" + TIME + ")\\s*[-–]\\s*(" + TIME + ")\\s*");
    private static final MunicipalOpeningHours WHOLE_DAY = new MunicipalOpeningHours("00:00", "24:00");
    private static final List<String> WEEK =
            List.of("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday");

    /** The two values that hours have in an answer. */
    private record Hours(MunicipalOpeningHours openingHours, Boolean aroundTheClock) {
        private static final Hours UNKNOWN = new Hours(null, null);
        private static final Hours AROUND_THE_CLOCK = new Hours(null, true);
        private static final Hours DIFFERENT_BY_DAY = new Hours(null, false);
    }

    private MunicipalHoursAndFeesPolicy() {}

    public static MunicipalHoursAndFees stated(String sourceKey, String sourceMetadataJson, String addressText) {
        if (MunicipalSourceIdentity.isIspark(sourceKey)) {
            JsonNode metadata = read(sourceMetadataJson);
            JsonNode minutes = metadata.path("freeTimeMinutes");
            Hours hours = isparkHours(metadata.path("workHours").asText(""));
            return answer(unlessClosed(hours, sourceKey, sourceMetadataJson), null,
                    minutes.isInt() && minutes.intValue() >= 0 ? minutes.intValue() : null);
        }
        if (MunicipalSourceIdentity.isIzum(sourceKey)) {
            JsonNode metadata = read(sourceMetadataJson);
            return answer(unlessClosed(izumHours(metadata), sourceKey, sourceMetadataJson),
                    yesOrNo(metadata.path("isPaid")), null);
        }
        if (MunicipalSourceIdentity.isIzelmanFacilityInventory(sourceKey)) {
            JsonNode metadata = read(sourceMetadataJson);
            // The list has one pair of times and adds "PAZAR GÜNLERİ KAPALI" to the address of two car parks.
            boolean closedOnADay =
                    addressText != null && addressText.strip().toUpperCase(TURKISH).endsWith("KAPALI");
            return answer(closedOnADay ? Hours.DIFFERENT_BY_DAY
                    : hours(metadata.path("openingTime").asText("") + "-" + metadata.path("closingTime").asText("")),
                    null, null);
        }
        return MunicipalHoursAndFees.NONE;
    }

    public static MunicipalHoursAndFees ofStreet(String openingHoursJson) {
        JsonNode stored = read(openingHoursJson);
        return answer(hours(stored.path("opens").asText("") + "-" + stored.path("closes").asText("")), null, null);
    }

    /**
     * "24 hours" of a car park that the same record calls closed says nothing, however old the record is: the answer
     * sends "closed" only with a young reading, and "24 hours" would stand there alone after it.
     */
    private static Hours unlessClosed(Hours hours, String sourceKey, String sourceMetadataJson) {
        return Hours.AROUND_THE_CLOCK.equals(hours)
                        && MunicipalOpenStatePolicy.stated(sourceKey, sourceMetadataJson) == MunicipalOpenState.CLOSED
                ? Hours.UNKNOWN : hours;
    }

    private static Hours isparkHours(String text) {
        return text.strip().equalsIgnoreCase("24 Saat") ? Hours.AROUND_THE_CLOCK : hours(text);
    }

    private static Hours izumHours(JsonNode metadata) {
        Boolean nonstop = yesOrNo(metadata.path("nonstop"));
        if (Boolean.TRUE.equals(nonstop)) {
            return Hours.AROUND_THE_CLOCK;
        }
        Set<Hours> days = WEEK.stream()
                .map(day -> hours(metadata.path("openingHours").path(day).asText("")))
                .collect(Collectors.toSet());
        if (!days.equals(Set.of(Hours.UNKNOWN))) {
            return days.size() == 1 ? days.iterator().next() : Hours.DIFFERENT_BY_DAY;
        }
        return new Hours(null, nonstop);
    }

    private static Hours hours(String text) {
        Matcher fromTo = FROM_TO.matcher(text);
        if (!fromTo.matches() || fromTo.group(1).equals(fromTo.group(2))) {
            return Hours.UNKNOWN;
        }
        var hours = new MunicipalOpeningHours(fromTo.group(1), fromTo.group(2));
        return hours.equals(WHOLE_DAY) ? Hours.AROUND_THE_CLOCK : new Hours(hours, false);
    }

    private static MunicipalHoursAndFees answer(Hours hours, Boolean paid, Integer firstFreeMinutes) {
        return new MunicipalHoursAndFees(hours.openingHours(), hours.aroundTheClock(), paid, firstFreeMinutes);
    }

    private static Boolean yesOrNo(JsonNode value) {
        return value.isBoolean() ? value.booleanValue() : null;
    }

    private static JsonNode read(String json) {
        if (json == null || json.isBlank()) {
            return MissingNode.getInstance();
        }
        try {
            return MAPPER.readTree(json);
        } catch (Exception unreadable) {
            return MissingNode.getInstance();
        }
    }
}
