package com.parkio.gateway.infrastructure.persistence.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistAdminCounts;
import com.parkio.gateway.application.waitlist.WaitlistAdminEntry;
import com.parkio.gateway.application.waitlist.WaitlistAdminPage;
import com.parkio.gateway.application.waitlist.WaitlistExportCursor;
import com.parkio.gateway.application.waitlist.WaitlistExportRow;
import com.parkio.gateway.application.waitlist.WaitlistInterest;
import com.parkio.gateway.application.waitlist.WaitlistInterestRepository;
import com.parkio.gateway.application.waitlist.WaitlistStatus;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

@Repository
public class JdbcWaitlistInterestRepository implements WaitlistInterestRepository {

    private final JdbcTemplate jdbcTemplate;

    public JdbcWaitlistInterestRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @Override
    public boolean insertPendingIfAbsent(WaitlistInterest interest, Instant confirmationQueuedAt) {
        try {
            jdbcTemplate.update("""
                    INSERT INTO waitlist_interest (
                        id, email, email_hash, consent_timestamp, client_consent_timestamp,
                        consent_text_version, full_name,
                        city, role, source, locale,
                        status, verification_token_hash, withdraw_token_hash, verification_expires_at,
                        verification_sent_at, resend_count, verification_claim_version, confirmed_at, withdrawn_at,
                        ip_hash, user_agent_hash, created_at, confirmation_queued_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    interest.id(),
                    interest.email(),
                    interest.emailHash(),
                    Timestamp.from(interest.consentTimestamp()),
                    toTimestamp(interest.clientConsentTimestamp()),
                    interest.consentTextVersion(),
                    interest.fullName(),
                    interest.city(),
                    interest.role(),
                    interest.source(),
                    interest.locale(),
                    interest.status().name(),
                    interest.verificationTokenHash(),
                    interest.withdrawTokenHash(),
                    toTimestamp(interest.verificationExpiresAt()),
                    toTimestamp(interest.verificationSentAt()),
                    interest.resendCount(),
                    interest.verificationClaimVersion(),
                    toTimestamp(interest.confirmedAt()),
                    toTimestamp(interest.withdrawnAt()),
                    interest.ipHash(),
                    interest.userAgentHash(),
                    Timestamp.from(interest.createdAt()),
                    toTimestamp(confirmationQueuedAt));
            return true;
        } catch (DuplicateKeyException ignored) {
            return false;
        }
    }

    @Override
    public void queueConfirmation(String emailHash, Instant queuedAt) {
        jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET confirmation_queued_at = ?
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND confirmation_queued_at IS NULL
                """,
                Timestamp.from(queuedAt),
                emailHash);
    }

    @Override
    public boolean hasQueuedConfirmations(Instant now) {
        return Boolean.TRUE.equals(jdbcTemplate.queryForObject("""
                SELECT EXISTS (
                    SELECT 1 FROM waitlist_interest
                    WHERE status = 'PENDING' AND confirmation_queued_at <= ?)
                """, Boolean.class, Timestamp.from(now)));
    }

    @Override
    public long countQueuedConfirmations() {
        Long count = jdbcTemplate.queryForObject("""
                SELECT COUNT(*) FROM waitlist_interest
                WHERE status = 'PENDING' AND confirmation_queued_at IS NOT NULL
                """, Long.class);
        return count == null ? 0L : count;
    }

    @Override
    public List<WaitlistInterest> findQueuedConfirmations(Instant now, int limit) {
        return jdbcTemplate.query("""
                SELECT * FROM waitlist_interest
                WHERE status = 'PENDING' AND confirmation_queued_at <= ?
                ORDER BY confirmation_queued_at, id
                LIMIT ?
                """, (rs, rowNum) -> mapRow(rs), Timestamp.from(now), limit);
    }

    @Override
    public void postponeConfirmation(String emailHash, Instant nextTry) {
        jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET confirmation_queued_at = ?
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND confirmation_queued_at IS NOT NULL
                """,
                Timestamp.from(nextTry),
                emailHash);
    }

    @Override
    public void dropQueuedConfirmation(String emailHash) {
        jdbcTemplate.update(
                "UPDATE waitlist_interest SET confirmation_queued_at = NULL WHERE email_hash = ?", emailHash);
    }

    @Override
    public Optional<WaitlistInterest> findByEmailHash(String emailHash) {
        return queryOne("SELECT * FROM waitlist_interest WHERE email_hash = ?", emailHash);
    }

    @Override
    public boolean rehashEmailIdentity(
            String fromEmailHash, String toEmailHash, String toIpHash, String toUserAgentHash) {
        if (fromEmailHash == null || toEmailHash == null || fromEmailHash.equals(toEmailHash)) {
            return false;
        }
        int updated = jdbcTemplate.update(
                """
                UPDATE waitlist_interest
                SET email_hash = ?,
                    ip_hash = COALESCE(?, ip_hash),
                    user_agent_hash = COALESCE(?, user_agent_hash)
                WHERE email_hash = ?
                  AND email_hash NOT LIKE 'withdrawn-%'
                """,
                toEmailHash,
                toIpHash,
                toUserAgentHash,
                fromEmailHash);
        return updated > 0;
    }

    @Override
    public Optional<WaitlistInterest> findByVerificationTokenHash(String tokenHash) {
        return queryOne("SELECT * FROM waitlist_interest WHERE verification_token_hash = ?", tokenHash);
    }

    @Override
    public Optional<WaitlistInterest> findByWithdrawTokenHash(String tokenHash) {
        return queryOne("SELECT * FROM waitlist_interest WHERE withdraw_token_hash = ?", tokenHash);
    }

    @Override
    public boolean confirmByTokenHash(String tokenHash, Instant now) {
        // Keep verification_token_hash after confirm so a second POST (scanner-safe button
        // retry) is idempotent; GET confirm remains unimplemented on the controller.
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET status = 'CONFIRMED',
                    confirmed_at = COALESCE(confirmed_at, ?)
                WHERE verification_token_hash = ?
                  AND status = 'PENDING'
                  AND verification_expires_at IS NOT NULL
                  AND verification_expires_at > ?
                """,
                Timestamp.from(now),
                tokenHash,
                Timestamp.from(now));
        return updated > 0;
    }

    @Override
    public boolean withdrawByTokenHash(String tokenHash, Instant now) {
        return withdrawWhere("withdraw_token_hash", tokenHash, now);
    }

    @Override
    public boolean withdrawById(UUID id, Instant now) {
        return withdrawWhere("id", id, now);
    }

    private boolean withdrawWhere(String column, Object value, Instant now) {
        // Keep withdraw_token_hash (the hash of a random value, on a row without address and name from here on),
        // so that the same link pressed again is recognised and answered like the first time.
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET status = 'WITHDRAWN',
                    withdrawn_at = ?,
                    email = CONCAT('withdrawn-', REPLACE(CAST(id AS VARCHAR), '-', ''), '@invalid.local'),
                    email_hash = CONCAT('withdrawn-', REPLACE(CAST(id AS VARCHAR), '-', '')),
                    full_name = NULL,
                    verification_token_hash = NULL,
                    verification_expires_at = NULL
                WHERE %s = ?
                  AND status IN ('PENDING', 'CONFIRMED')
                """.formatted(column),
                Timestamp.from(now),
                value);
        return updated > 0;
    }

    @Override
    public OptionalLong claimPendingVerification(
            String emailHash,
            long expectedClaimVersion,
            String verificationTokenHash,
            String withdrawTokenHash,
            Instant expiresAt,
            Instant claimedAt,
            Instant cooldownElapsedBefore) {
        // CAS on claim version + cooldown vs sent_at/claimed_at: overlapping resends lose
        // while a claim is in flight (claimed_at set before provider I/O).
        // sent_at / resend_count stay untouched until markVerificationSent binds to this claim.
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET verification_token_hash = ?,
                    withdraw_token_hash = ?,
                    verification_expires_at = ?,
                    verification_claim_version = verification_claim_version + 1,
                    verification_claimed_at = ?
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND verification_claim_version = ?
                  AND (verification_claimed_at IS NULL OR verification_claimed_at <= ?)
                  AND (verification_sent_at IS NULL OR verification_sent_at <= ?)
                """,
                verificationTokenHash,
                withdrawTokenHash,
                Timestamp.from(expiresAt),
                Timestamp.from(claimedAt),
                emailHash,
                expectedClaimVersion,
                Timestamp.from(cooldownElapsedBefore),
                Timestamp.from(cooldownElapsedBefore));
        if (updated == 0) {
            return OptionalLong.empty();
        }
        return OptionalLong.of(expectedClaimVersion + 1);
    }

    @Override
    public boolean markVerificationSent(String emailHash, long claimVersion, Instant sentAt, int resendCount) {
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET verification_sent_at = ?,
                    resend_count = GREATEST(resend_count, ?),
                    confirmation_queued_at = NULL
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND verification_claim_version = ?
                """,
                Timestamp.from(sentAt),
                resendCount,
                emailHash,
                claimVersion);
        return updated > 0;
    }

    @Override
    public boolean releaseFailedVerificationClaim(String emailHash, long claimVersion) {
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET verification_claimed_at = NULL
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND verification_claim_version = ?
                """,
                emailHash,
                claimVersion);
        return updated > 0;
    }

    @Override
    public boolean restoreFailedVerificationClaim(String emailHash, long claimVersion, String verificationTokenHash,
                                                  String withdrawTokenHash, Instant verificationExpiresAt) {
        int updated = jdbcTemplate.update("""
                UPDATE waitlist_interest
                SET verification_claimed_at = NULL,
                    verification_token_hash = ?,
                    withdraw_token_hash = ?,
                    verification_expires_at = ?
                WHERE email_hash = ?
                  AND status = 'PENDING'
                  AND verification_claim_version = ?
                """,
                verificationTokenHash,
                withdrawTokenHash,
                verificationExpiresAt == null ? null : Timestamp.from(verificationExpiresAt),
                emailHash,
                claimVersion);
        return updated > 0;
    }

    @Override
    public long countConfirmedForExport(Instant confirmedFrom, Instant confirmedTo) {
        List<Object> args = new ArrayList<>();
        StringBuilder sql = new StringBuilder("SELECT COUNT(*) FROM waitlist_interest");
        appendExportFilter(sql, args, confirmedFrom, confirmedTo);
        Long count = jdbcTemplate.queryForObject(sql.toString(), Long.class, args.toArray());
        return count == null ? 0L : count;
    }

    @Override
    public List<WaitlistExportRow> exportConfirmedPage(Instant confirmedFrom, Instant confirmedTo,
                                                       WaitlistExportCursor after, int limit) {
        List<Object> args = new ArrayList<>();
        StringBuilder sql = new StringBuilder("""
                SELECT id, confirmed_at, email, full_name, city, role, source, created_at, consent_timestamp,
                       consent_text_version
                FROM waitlist_interest""");
        appendExportFilter(sql, args, confirmedFrom, confirmedTo);
        if (after != null) {
            // Keyset: strictly after the last exported (confirmed_at, id), so pages never overlap or skip.
            sql.append(" AND (confirmed_at > ? OR (confirmed_at = ? AND id > ?))");
            args.add(Timestamp.from(after.confirmedAt()));
            args.add(Timestamp.from(after.confirmedAt()));
            args.add(after.id());
        }
        sql.append(" ORDER BY confirmed_at ASC, id ASC LIMIT ?");
        args.add(limit);
        return jdbcTemplate.query(sql.toString(), (rs, rowNum) -> new WaitlistExportRow(
                rs.getObject("id", UUID.class),
                rs.getTimestamp("confirmed_at").toInstant(),
                rs.getString("email"),
                rs.getString("full_name"),
                rs.getString("city"),
                rs.getString("role"),
                rs.getString("source"),
                rs.getTimestamp("created_at").toInstant(),
                rs.getTimestamp("consent_timestamp").toInstant(),
                rs.getString("consent_text_version")), args.toArray());
    }

    /**
     * Confirmed rows filtered by confirmation time. A confirmed row always carries
     * {@code confirmed_at} (set by the confirm transition); the explicit check keeps the keyset
     * ordering total.
     */
    private static void appendExportFilter(StringBuilder sql, List<Object> args, Instant confirmedFrom,
                                           Instant confirmedTo) {
        sql.append(" WHERE status = 'CONFIRMED' AND confirmed_at IS NOT NULL");
        if (confirmedFrom != null) {
            sql.append(" AND confirmed_at >= ?");
            args.add(Timestamp.from(confirmedFrom));
        }
        if (confirmedTo != null) {
            sql.append(" AND confirmed_at < ?");
            args.add(Timestamp.from(confirmedTo));
        }
    }

    @Override
    public WaitlistAdminCounts countByStatus() {
        Long pending = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'PENDING'", Long.class);
        Long confirmed = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'CONFIRMED'", Long.class);
        Long withdrawn = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'WITHDRAWN'", Long.class);
        long p = pending == null ? 0L : pending;
        long c = confirmed == null ? 0L : confirmed;
        long w = withdrawn == null ? 0L : withdrawn;
        return new WaitlistAdminCounts(p, c, w, p + c + w);
    }

    @Override
    public WaitlistAdminPage findAdminPage(
            WaitlistStatus status,
            Instant createdFrom,
            Instant createdTo,
            int page,
            int size) {
        int safePage = Math.max(page, 0);
        int safeSize = Math.min(Math.max(size, 1), 100);
        List<Object> args = new ArrayList<>();
        StringBuilder where = new StringBuilder(" WHERE 1=1");
        if (status != null) {
            where.append(" AND status = ?");
            args.add(status.name());
        }
        if (createdFrom != null) {
            where.append(" AND created_at >= ?");
            args.add(Timestamp.from(createdFrom));
        }
        if (createdTo != null) {
            where.append(" AND created_at < ?");
            args.add(Timestamp.from(createdTo));
        }
        Long total = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest" + where, Long.class, args.toArray());
        long totalElements = total == null ? 0L : total;
        int totalPages = totalElements == 0 ? 0 : (int) Math.ceil((double) totalElements / safeSize);
        List<Object> pageArgs = new ArrayList<>(args);
        pageArgs.add(safeSize);
        // long: safePage * safeSize overflows int for large page numbers, and a negative
        // OFFSET is a database error (HTTP 500) instead of an empty page (CL-F34).
        pageArgs.add((long) safePage * safeSize);
        List<WaitlistAdminEntry> content = jdbcTemplate.query(
                """
                SELECT id, email, full_name, status, locale, source, created_at, confirmed_at, withdrawn_at,
                       consent_timestamp, consent_text_version
                FROM waitlist_interest
                """ + where + """
                 ORDER BY created_at DESC, id DESC
                 LIMIT ? OFFSET ?
                """,
                (rs, rowNum) -> new WaitlistAdminEntry(
                        UUID.fromString(rs.getString("id")),
                        rs.getString("email"),
                        rs.getString("full_name"),
                        WaitlistStatus.valueOf(rs.getString("status")),
                        rs.getString("locale"),
                        rs.getString("source"),
                        rs.getTimestamp("created_at").toInstant(),
                        toInstant(rs.getTimestamp("confirmed_at")),
                        toInstant(rs.getTimestamp("withdrawn_at")),
                        rs.getTimestamp("consent_timestamp").toInstant(),
                        rs.getString("consent_text_version")),
                pageArgs.toArray());
        return new WaitlistAdminPage(content, safePage, safeSize, totalElements, totalPages);
    }

    @Override
    public Optional<WaitlistInterest> findById(UUID id) {
        // Bind UUID as UUID. Passing id.toString() makes PostgreSQL raise
        // "operator does not exist: uuid = character varying" (BadSqlGrammarException).
        return queryOne("SELECT * FROM waitlist_interest WHERE id = ?", id);
    }

    @Override
    public long countConfirmed() {
        Long count = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'CONFIRMED'", Long.class);
        return count == null ? 0L : count;
    }

    @Override
    public long countConfirmedSince(Instant sinceInclusive) {
        Long count = jdbcTemplate.queryForObject(
                """
                SELECT COUNT(*) FROM waitlist_interest
                WHERE status = 'CONFIRMED' AND confirmed_at IS NOT NULL AND confirmed_at >= ?
                """,
                Long.class,
                Timestamp.from(sinceInclusive));
        return count == null ? 0L : count;
    }

    private Optional<WaitlistInterest> queryOne(String sql, Object arg) {
        List<WaitlistInterest> rows = jdbcTemplate.query(sql, (rs, rowNum) -> mapRow(rs), arg);
        return rows.stream().findFirst();
    }

    private static WaitlistInterest mapRow(ResultSet rs) throws SQLException {
        return new WaitlistInterest(
                UUID.fromString(rs.getString("id")),
                rs.getString("email"),
                rs.getString("email_hash"),
                rs.getTimestamp("consent_timestamp").toInstant(),
                toInstant(rs.getTimestamp("client_consent_timestamp")),
                rs.getString("consent_text_version"),
                rs.getString("full_name"),
                rs.getString("city"),
                rs.getString("role"),
                rs.getString("source"),
                rs.getString("locale"),
                WaitlistStatus.valueOf(rs.getString("status")),
                rs.getString("verification_token_hash"),
                rs.getString("withdraw_token_hash"),
                toInstant(rs.getTimestamp("verification_expires_at")),
                toInstant(rs.getTimestamp("verification_sent_at")),
                toInstant(rs.getTimestamp("verification_claimed_at")),
                rs.getInt("resend_count"),
                rs.getLong("verification_claim_version"),
                toInstant(rs.getTimestamp("confirmed_at")),
                toInstant(rs.getTimestamp("withdrawn_at")),
                rs.getString("ip_hash"),
                rs.getString("user_agent_hash"),
                rs.getTimestamp("created_at").toInstant());
    }

    private static Timestamp toTimestamp(Instant instant) {
        return instant == null ? null : Timestamp.from(instant);
    }

    private static Instant toInstant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }
}
