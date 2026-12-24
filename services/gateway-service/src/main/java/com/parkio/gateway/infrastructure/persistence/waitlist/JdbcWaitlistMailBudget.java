package com.parkio.gateway.infrastructure.persistence.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistMailBudget;
import com.parkio.gateway.application.waitlist.WaitlistProperties;
import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Optional;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

/** Counts in one database row, so that all instances of the gateway share the day's number. */
@Repository
public class JdbcWaitlistMailBudget implements WaitlistMailBudget {

    private static final Logger log = LoggerFactory.getLogger(JdbcWaitlistMailBudget.class);

    private final JdbcTemplate jdbcTemplate;
    private final WaitlistProperties properties;
    private final Clock clock;

    public JdbcWaitlistMailBudget(JdbcTemplate jdbcTemplate, WaitlistProperties properties, Clock clock) {
        this.jdbcTemplate = jdbcTemplate;
        this.properties = properties;
        this.clock = clock;
    }

    @Override
    public Optional<Place> take() {
        int limit = properties.getMail().getDailyLimit();
        if (limit == 0) {
            return Optional.of(() -> { });
        }
        LocalDate today = LocalDate.ofInstant(clock.instant(), ZoneOffset.UTC);
        // An instance whose clock is still on the day before finds a later day here and gets no place.
        int counted = jdbcTemplate.update("""
                UPDATE waitlist_mail_count
                SET sent = CASE WHEN mail_day = ? THEN sent + 1 ELSE 1 END,
                    mail_day = ?
                WHERE mail_day < ?
                   OR (mail_day = ? AND sent < ?)
                """, today, today, today, today, limit);
        return counted == 0 ? Optional.empty() : Optional.of(() -> giveBack(today));
    }

    private void giveBack(LocalDate day) {
        try {
            jdbcTemplate.update("UPDATE waitlist_mail_count SET sent = sent - 1 WHERE mail_day = ? AND sent > 0", day);
        } catch (DataAccessException ex) {
            log.warn("A waitlist mail that did not go out stays counted; cause={}", ex.getClass().getSimpleName());
        }
    }
}
