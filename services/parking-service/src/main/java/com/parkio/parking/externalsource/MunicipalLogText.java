package com.parkio.parking.externalsource;

/** A value from a municipal feed, made safe to print between double quotes in one log line. */
public final class MunicipalLogText {

    private MunicipalLogText() {}

    /**
     * The value with ISO control characters and the Unicode categories format (Cf), line and paragraph
     * separator (Zl, Zp), surrogate (Cs), private use (Co) and unassigned (Cn) replaced by {@code ?},
     * a backslash or double quote escaped with a backslash (so the quoted token cannot be closed early),
     * and at most {@code maxCodePoints} code points of it kept, followed by {@code …} when cut.
     */
    public static String quotable(String value, int maxCodePoints) {
        if (value == null) {
            return "";
        }
        StringBuilder out = new StringBuilder();
        int length = 0;
        for (int i = 0; i < value.length(); ) {
            int codePoint = value.codePointAt(i);
            i += Character.charCount(codePoint);
            if (length == maxCodePoints) {
                out.append('…');
                break;
            }
            if (codePoint == '"' || codePoint == '\\') {
                out.append('\\');
            }
            out.appendCodePoint(unsafe(codePoint) ? '?' : codePoint);
            length++;
        }
        return out.toString();
    }

    private static boolean unsafe(int codePoint) {
        int type = Character.getType(codePoint);
        return Character.isISOControl(codePoint)
                || type == Character.FORMAT
                || type == Character.LINE_SEPARATOR
                || type == Character.PARAGRAPH_SEPARATOR
                || type == Character.SURROGATE
                || type == Character.PRIVATE_USE
                || type == Character.UNASSIGNED;
    }
}
