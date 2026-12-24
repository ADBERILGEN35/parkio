package com.parkio.parking.externalsource.izelman;

import static java.util.regex.Pattern.CASE_INSENSITIVE;
import static java.util.regex.Pattern.UNICODE_CASE;

import com.parkio.parking.externalsource.MunicipalAccessClassification;
import java.util.regex.Pattern;

/**
 * Who may use a car park of İZELMAN's lists. They have no column for it: one list is that of the car parks behind
 * a barrier, for subscribers, and a car park of the others may say so in its note ("ABONE OTOPARKI"), which the
 * import adds to the address.
 */
public final class IzelmanAccessPolicy {
    private static final Pattern BETWEEN_PARTS = Pattern.compile("[,;()]|\\s[-–—]\\s");
    /**
     * A whole part has to say it: "Abone kabul edilir" and "Abonelere özel fiyat" invite people, and "Abone
     * otoparkı yanı" is a place next to one. With these two flags an i is also İ, I and ı.
     */
    private static final Pattern SUBSCRIBERS_ONLY = Pattern.compile(
            "abone(?:li|ler)?\\s+otopark(?:i|idir|tir)?"
                    + "|abonelere\\s+özel(?:dir|\\s+otopark(?:tir)?)?"
                    + "|(?:sadece|yalniz|yalnizca)\\s+abone(?!lik).*",
            CASE_INSENSITIVE | UNICODE_CASE);

    private IzelmanAccessPolicy() {}

    public static MunicipalAccessClassification of(String sourceKey, String addressText) {
        return IzelmanSourceKeys.BARRIER.equals(sourceKey) || subscribersOnly(addressText)
                ? MunicipalAccessClassification.RESTRICTED : MunicipalAccessClassification.PUBLIC;
    }

    private static boolean subscribersOnly(String addressText) {
        return addressText != null && BETWEEN_PARTS.splitAsStream(addressText)
                .anyMatch(part -> SUBSCRIBERS_ONLY.matcher(part.strip()).matches());
    }
}
