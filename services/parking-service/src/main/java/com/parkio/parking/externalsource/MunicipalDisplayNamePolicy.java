package com.parkio.parking.externalsource;

import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The name of a car park as people read it, made from the stored name when a row is read. What is stored stays the
 * source's own writing: İZELMAN's ids are built from the listed name, and a corrected row finds its car park by it.
 */
public final class MunicipalDisplayNamePolicy {
    private static final Locale TURKISH = Locale.forLanguageTag("tr");
    private static final Pattern SPACES = Pattern.compile("\\s+");
    private static final Pattern WORD = Pattern.compile("[\\p{L}\\p{N}]+");
    private static final Pattern DASH_BEFORE_NUMBER = Pattern.compile(" -(?=\\d)");
    private static final Pattern RUNNING_NUMBER = Pattern.compile("^(\\d{1,3}) (?=\\S)");
    private static final Pattern NUMBER_AT_THE_END = Pattern.compile("(\\d{1,9})$");
    /** Written in capitals by everybody. */
    private static final Set<String> ABBREVIATIONS = Set.of("NATO", "TRT");

    private MunicipalDisplayNamePolicy() {}

    public static String displayName(
            String sourceKey, String externalId, String storedName, String addressText) {
        if (storedName == null || storedName.isBlank()) {
            return storedName;
        }
        String name = SPACES.matcher(storedName.trim()).replaceAll(" ");
        if (MunicipalSourceIdentity.isIzum(sourceKey)) {
            return withoutRunningNumber(name, externalId);
        }
        if (IzelmanSourceKeys.BARRIER.equals(sourceKey)) {
            return blockOnItsStreet(name, addressText);
        }
        return MunicipalSourceIdentity.isIzelman(sourceKey) ? titleCase(name) : name;
    }

    /** The district a row names; only İSPARK gives it, as the whole address. */
    public static String district(String sourceKey, String addressText) {
        return MunicipalSourceIdentity.ISPARK.equals(sourceKey) && addressText != null && !addressText.isBlank()
                ? titleCase(addressText.trim()) : null;
    }

    /** "14 Plevne Bul. …" is number 14 of the city's system, id NEDAP-TR-IZM-014; "1393 Sk. …" is a street. */
    private static String withoutRunningNumber(String name, String externalId) {
        Matcher number = RUNNING_NUMBER.matcher(name);
        Matcher idNumber = NUMBER_AT_THE_END.matcher(externalId == null ? "" : externalId);
        if (number.find() && idNumber.find()
                && Integer.parseInt(number.group(1)) == Integer.parseInt(idNumber.group(1))) {
            return name.substring(number.end());
        }
        return name;
    }

    /** The list names a car park behind a barrier by its block alone ("H"); the address starts with the street. */
    private static String blockOnItsStreet(String block, String addressText) {
        String street = addressText == null ? ""
                : SPACES.matcher(addressText.split("\\(", 2)[0].trim()).replaceAll(" ");
        String name = block + " bloğu";
        return street.isEmpty() ? name : titleCase(street) + ", " + name;
    }

    /** The lists are written in capitals. A word with a small letter or a digit is left as it is. */
    private static String titleCase(String text) {
        Matcher words = WORD.matcher(DASH_BEFORE_NUMBER.matcher(text).replaceAll(" - "));
        return words.replaceAll(match -> {
            String word = match.group();
            if (ABBREVIATIONS.contains(word) || !word.chars().allMatch(Character::isUpperCase)) {
                return word;
            }
            return word.charAt(0) + word.substring(1).toLowerCase(TURKISH);
        });
    }
}
