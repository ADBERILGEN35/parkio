package com.parkio.auth.infrastructure.persistence;

import com.parkio.auth.application.port.SuspendedAccounts;
import java.sql.Timestamp;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class JdbcSuspendedAccounts implements SuspendedAccounts {

    private final JdbcTemplate jdbc;

    public JdbcSuspendedAccounts(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public List<SuspendedAccount> pageAfter(UUID afterId, int limit) {
        String sql = "SELECT id, status_changed_at FROM auth_users WHERE status = 'SUSPENDED'"
                + (afterId == null ? "" : " AND id > ?") + " ORDER BY id LIMIT ?";
        Object[] args = afterId == null ? new Object[] {limit} : new Object[] {afterId, limit};
        return jdbc.query(sql, (row, n) -> {
            Timestamp changed = row.getTimestamp("status_changed_at");
            return new SuspendedAccount(row.getObject("id", UUID.class),
                    changed == null ? null : changed.toInstant());
        }, args);
    }

    @Override
    public boolean alreadyHandled(UUID eventId) {
        Integer found = jdbc.queryForObject("SELECT COUNT(*) FROM inbox_events WHERE id = ?", Integer.class, eventId);
        return found != null && found > 0;
    }
}
