package com.parkio.parking.application.geocoding;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Text as people type it on any keyboard: small letters without marks, one space between words. "İSKELE", "Iskele"
 * and "ıskele" are the same, and so are "Beşiktaş" and "besiktas".
 */
public final class FoldedText {
    private static final Pattern MARKS = Pattern.compile("\\p{M}+");
    private static final Pattern NEITHER_LETTER_NOR_DIGIT = Pattern.compile("[^\\p{L}\\p{N}]+");

    private FoldedText() {}

    public static String of(String text) {
        if (text == null) {
            return "";
        }
        // The dotless ı is a letter of its own and has no mark to take off.
        String letters = MARKS.matcher(Normalizer.normalize(text, Normalizer.Form.NFD)).replaceAll("")
                .toLowerCase(Locale.ROOT).replace('ı', 'i');
        return NEITHER_LETTER_NOR_DIGIT.matcher(letters).replaceAll(" ").trim();
    }

    /** One letter too many, too few or another one, or two neighbours that swapped. Not for equal words. */
    static boolean oneSlipApart(String word, String other) {
        int shorter = Math.min(word.length(), other.length());
        int start = 0;
        while (start < shorter && word.charAt(start) == other.charAt(start)) {
            start++;
        }
        int end = 0;
        while (end < shorter - start
                && word.charAt(word.length() - 1 - end) == other.charAt(other.length() - 1 - end)) {
            end++;
        }
        String left = word.substring(start, word.length() - end);
        String right = other.substring(start, other.length() - end);
        return Math.max(left.length(), right.length()) == 1
                || left.length() == 2 && left.contentEquals(new StringBuilder(right).reverse());
    }
}
