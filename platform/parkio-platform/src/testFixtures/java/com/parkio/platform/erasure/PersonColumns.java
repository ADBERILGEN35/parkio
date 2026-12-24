package com.parkio.platform.erasure;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.SortedSet;
import java.util.TreeSet;
import java.util.UUID;
import javax.sql.DataSource;

/**
 * Shows what the erasure of an account forgets. {@link #fill} writes one person into every column whose name says
 * that it holds one, and {@link #holding} names the columns that have this person afterwards. The columns come from
 * the migrated database, so a column that a later migration adds is covered without a change of any test.
 *
 * <p>A column that keeps the person on purpose stands in the service's test, with the reason.
 */
public final class PersonColumns {

    /**
     * What stays in every service: erasure-ack-outbox-contract.md, "What remains after SUCCESS", and for the operator
     * of a stuck event priv-001-account-data-erasure.md, "Other services".
     */
    public static final List<String> KEPT_IN_EVERY_SERVICE = List.of(
            "erased_user_tombstones.auth_user_id", // refuses late writes and restored backups
            "outbox_events.payload", // the acknowledgement of the erasure, until the outbox retention
            "outbox_events.acknowledged_by", // an operator, as the next two
            "outbox_events.last_recovery_by",
            "outbox_recovery_audit.operator_id");

    private static final Set<String> NOT_FILLED = Set.of(
            "erased_user_tombstones", // the erasure under test writes it
            "flyway_schema_history");

    /** Every other id, so that the rows belong together: a foreign key is checked again when a row changes twice. */
    private static final String ANOTHER_ID = "00000000-0000-4000-8000-00000000000a";

    /** The end of a name: {@code owner_user_id}, {@code rejected_by}, {@code reviewer}, {@code email}. */
    private static final String NAME_OF_A_PERSON = "(^|_)(by|email|phone|phone_number|plate|full_name|(user"
            + "|user_profile|account|subject|owner|reporter|claimer|verifier|moderator|reviewer|operator|actor|viewer"
            + "|searcher|author|requester|submitter|assignee|driver|person)(_id)?)$";

    /** Every column, whether a row needs a value for it, and a value that the column's own CHECK constraint names. */
    private static final String COLUMNS = """
            SELECT c.table_name, c.column_name, c.udt_name, c.character_maximum_length,
                   c.udt_name IN ('uuid', 'varchar', 'text') AND c.column_name ~ ? AS person,
                   c.is_nullable = 'NO' AND c.column_default IS NULL
                       AND c.is_identity = 'NO' AND c.is_generated = 'NEVER' AS needed,
                   (SELECT min((regexp_match(pg_get_constraintdef(k.oid), '''([^'']+)''::'))[1])
                    FROM pg_constraint k
                    JOIN pg_attribute a ON a.attrelid = k.conrelid AND k.conkey = ARRAY[a.attnum]
                    WHERE k.contype = 'c' AND k.conrelid = to_regclass(quote_ident(c.table_name))
                      AND a.attname = c.column_name) AS allowed
            FROM information_schema.columns c
            JOIN information_schema.tables t USING (table_schema, table_name)
            WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
            ORDER BY c.table_name, c.ordinal_position
            """;

    private static final String TABLES = """
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
            """;

    private PersonColumns() {}

    /**
     * Writes a row with the person into every table that has such a column. The rows only have to exist, so foreign
     * keys are not checked for them (the user of a test container may do that) and the other values are made up, the
     * same ones each time: once for each database.
     *
     * @param given values that the erasure looks at or a constraint asks for, by {@code table.column}
     */
    public static void fill(DataSource database, UUID person, Map<String, String> given) throws SQLException {
        SortedSet<String> filled = new TreeSet<>();
        try (Connection connection = database.getConnection(); Statement statement = connection.createStatement()) {
            connection.setAutoCommit(false);
            statement.execute("SET LOCAL session_replication_role = replica");
            for (String insert : inserts(connection, person, given, filled)) {
                statement.execute(insert);
            }
            connection.commit();
        }
        filled.removeAll(holding(database, person));
        if (!filled.isEmpty()) {
            throw new IllegalStateException("These columns did not take the person: " + filled);
        }
    }

    /** The columns, as {@code table.column}, that have the person: the id, its start, or a text with it. */
    public static SortedSet<String> holding(DataSource database, UUID person) throws SQLException {
        SortedSet<String> found = new TreeSet<>();
        try (Connection connection = database.getConnection(); Statement statement = connection.createStatement()) {
            List<String> tables = new ArrayList<>();
            try (ResultSet rows = statement.executeQuery(TABLES)) {
                while (rows.next()) {
                    tables.add(rows.getString(1));
                }
            }
            for (String table : tables) {
                try (ResultSet columns = statement.executeQuery("SELECT DISTINCT field.key FROM " + table
                        + " t, jsonb_each_text(to_jsonb(t)) field"
                        + " WHERE strpos(field.value, '" + start(person) + "') > 0")) {
                    while (columns.next()) {
                        found.add(table + "." + columns.getString(1));
                    }
                }
            }
        }
        return found;
    }

    private static List<String> inserts(Connection connection, UUID person, Map<String, String> given,
                                        SortedSet<String> filled) throws SQLException {
        Map<String, Map<String, String>> tables = new LinkedHashMap<>();
        SortedSet<String> withAPerson = new TreeSet<>();
        try (PreparedStatement select = connection.prepareStatement(COLUMNS)) {
            select.setString(1, NAME_OF_A_PERSON);
            try (ResultSet column = select.executeQuery()) {
                while (column.next()) {
                    String table = column.getString("table_name");
                    String name = column.getString("column_name");
                    String type = column.getString("udt_name");
                    if (NOT_FILLED.contains(table)) {
                        continue;
                    }
                    String value = given.get(table + "." + name);
                    if (column.getBoolean("person")) {
                        withAPerson.add(table);
                        if (value == null) {
                            filled.add(table + "." + name);
                            value = person.toString();
                        }
                    } else if (value == null && column.getBoolean("needed")) {
                        String allowed = column.getString("allowed");
                        value = allowed == null ? madeUp(type, name) : allowed;
                    }
                    if (value != null) {
                        int length = column.getInt("character_maximum_length"); // 0 without a limit
                        tables.computeIfAbsent(table, any -> new LinkedHashMap<>())
                                .put(name, "CAST('" + shortened(value, length) + "' AS " + type + ")");
                    }
                }
            }
        }
        return withAPerson.stream()
                .map(table -> "INSERT INTO " + table + " (" + String.join(", ", tables.get(table).keySet())
                        + ") VALUES (" + String.join(", ", tables.get(table).values()) + ")")
                .toList();
    }

    private static String madeUp(String type, String column) {
        return switch (type) {
            case "uuid" -> ANOTHER_ID;
            case "varchar", "text", "bpchar" -> column;
            case "bool" -> "false";
            case "int2", "int4", "int8", "numeric", "float4", "float8" -> "1";
            case "timestamptz", "timestamp", "date", "time" -> "now";
            case "json", "jsonb" -> "{}";
            case "geometry", "geography" -> "SRID=4326;POINT(29 41)";
            default -> throw new IllegalStateException("No made-up value for " + column + " of type " + type);
        };
    }

    private static String shortened(String value, int length) {
        return length == 0 || value.length() <= length ? value : value.substring(0, length);
    }

    /** As much of the id as a short text column has room for. */
    private static String start(UUID person) {
        return person.toString().substring(0, 8);
    }
}
