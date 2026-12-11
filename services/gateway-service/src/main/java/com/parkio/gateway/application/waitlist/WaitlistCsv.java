package com.parkio.gateway.application.waitlist;

/**
 * CSV cell encoding with formula-injection resistance for spreadsheet clients.
 */
public final class WaitlistCsv {

    private WaitlistCsv() {
    }

    /** Semicolon for a Turkish locale ({@code tr}, {@code tr-TR}, any case), comma otherwise. */
    public static char delimiterFor(String lang) {
        if (lang != null) {
            String tag = lang.trim();
            if (tag.regionMatches(true, 0, "tr", 0, 2) && (tag.length() == 2
                    || tag.charAt(2) == '-' || tag.charAt(2) == '_')) {
                return ';';
            }
        }
        return ',';
    }

    /**
     * Every cell is quoted, so a delimiter, quote or line break inside a value never splits a column;
     * only quotes need doubling.
     */
    public static String cell(String value) {
        if (value == null || value.isEmpty()) {
            return "\"\"";
        }
        String safe = value;
        char first = safe.charAt(0);
        if (first == '=' || first == '+' || first == '-' || first == '@'
                || first == '\t' || first == '\r') {
            safe = "'" + safe;
        }
        return "\"" + safe.replace("\"", "\"\"") + "\"";
    }
}
