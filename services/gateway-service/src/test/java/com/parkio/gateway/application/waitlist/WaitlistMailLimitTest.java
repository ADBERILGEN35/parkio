package com.parkio.gateway.application.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistEmailDeliveryException.Outcome;
import com.parkio.gateway.infrastructure.security.JwtTokenValidator;
import com.parkio.gateway.infrastructure.waitlist.WaitlistConfirmationQueueJob;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.config.ScheduledTaskHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.convention.TestBean;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import reactor.core.publisher.Mono;

/** The waitlist sends a limited number of mails a day; the entries above it are kept and mailed later. */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:waitlist_mail_limit;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "parkio.waitlist.mail.daily-limit=2"})
@ActiveProfiles("test")
class WaitlistMailLimitTest {

    private static final Instant EVENING = Instant.parse("2026-10-16T21:00:00Z");
    private static final Instant NEXT_MORNING = Instant.parse("2026-10-17T00:05:00Z");
    private static final MovableClock CLOCK = new MovableClock();

    private static final String FIRST = "first@example.test";
    private static final String SECOND = "second@example.test";
    private static final String THIRD = "third@example.test";
    private static final String FOURTH = "fourth@example.test";
    private static final String FIFTH = "fifth@example.test";
    private static final String SIXTH = "sixth@example.test";

    @Autowired
    private WaitlistApplicationService service;

    @Autowired
    private WaitlistConfirmationQueueJob job;

    @Autowired
    private WaitlistProperties properties;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MeterRegistry meters;

    @Autowired
    private List<ScheduledTaskHolder> scheduled;

    @TestBean
    private Clock clock;

    @MockitoBean
    private WaitlistRateLimiter rateLimiter;

    @MockitoBean
    private WaitlistEmailSender emailSender;

    @MockitoBean
    private JwtTokenValidator tokenValidator;

    /** Who was sent a confirmation mail, in this order, whether the provider took it or not. */
    private final List<String> mailed = new ArrayList<>();
    private final List<String> notices = new ArrayList<>();
    private final Map<String, String> confirmLinks = new HashMap<>();
    private final Map<String, String> withdrawLinks = new HashMap<>();
    /** What happens to the mails of an address, instead of the provider taking them. */
    private final Map<String, RuntimeException> refusals = new HashMap<>();

    static Clock clock() {
        return CLOCK;
    }

    @BeforeEach
    void anEmptyListInTheEvening() {
        jdbc.update("DELETE FROM waitlist_interest");
        jdbc.update("UPDATE waitlist_mail_count SET mail_day = DATE '1970-01-01', sent = 0");
        CLOCK.now = EVENING;
        properties.setResendCooldown(Duration.ofMinutes(5));  // as in production
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        when(rateLimiter.checkTokenAttempt(anyString())).thenReturn(Mono.empty());
        doAnswer(mail -> {
            String to = mail.getArgument(0);
            mailed.add(to);
            confirmLinks.put(to, mail.getArgument(1));
            withdrawLinks.put(to, mail.getArgument(2));
            if (refusals.containsKey(to)) {
                throw refusals.get(to);
            }
            return null;
        }).when(emailSender).sendConfirmation(anyString(), anyString(), any(), anyString());
        doAnswer(mail -> notices.add(mail.getArgument(0)))
                .when(emailSender).sendWithdrawalNotice(anyString(), anyString());
    }

    @AfterEach
    void theSettingsAsTheyWere() {
        properties.getMail().setDailyLimit(2);
        properties.setAdmissionsEnabled(true);
    }

    @Test
    void aboveTheDailyLimitAnEntryIsStoredAndNoMailGoesOut() {
        signUp(FIRST, SECOND, THIRD, FOURTH);

        assertThat(mailed).containsExactly(FIRST, SECOND);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'PENDING'", Integer.class)).isEqualTo(4);
    }

    @Test
    void onTheNextDaysTheLongestWaitingGetTheirMailsFirst() {
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        mailed.clear();

        job.sendQueuedConfirmations();
        assertThat(mailed).as("today's number is used up").isEmpty();
        assertThat(waiting()).isEqualTo(3);

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH);
        assertThat(waiting()).isEqualTo(1);

        CLOCK.now = NEXT_MORNING.plus(Duration.ofDays(1));
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH, FIFTH);
        assertThat(waiting()).isZero();
        mailed.forEach(this::confirm);
    }

    @Test
    void nobodyOvertakesTheOnesThatWait() {
        signUp(FIRST, SECOND, THIRD);
        mailed.clear();

        CLOCK.now = NEXT_MORNING;
        signUp(FOURTH);
        assertThat(mailed).isEmpty();
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH);
    }

    @Test
    void signingUpAgainAddsNoEntryAndKeepsThePlace() {
        signUp(FIRST, SECOND, THIRD, FOURTH);
        signUp(THIRD);
        service.resend(THIRD, "198.51.100.7").block();
        mailed.clear();

        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM waitlist_interest", Integer.class)).isEqualTo(4);
        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH);
    }

    @Test
    void anEarlierLinkWorksWhileTheNextMailWaitsAndThenNoneGoesOut() {
        signUp(FIRST, SECOND);
        CLOCK.now = CLOCK.now.plus(Duration.ofMinutes(30));
        service.resend(FIRST, "198.51.100.7").block();
        service.resend(SECOND, "198.51.100.7").block();
        assertThat(mailed).containsExactly(FIRST, SECOND);

        confirm(FIRST);
        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).as("only the one who has not confirmed").containsExactly(FIRST, SECOND, SECOND);
        confirm(SECOND);
        signUp(THIRD);
        assertThat(mailed).as("nobody waits any longer").containsExactly(FIRST, SECOND, SECOND, THIRD);
    }

    /** The link that somebody had before still works, so people confirm while their next mail waits. */
    @Test
    void whoConfirmedMeanwhileTakesNoPlaceInARun() {
        properties.getMail().setDailyLimit(0);
        for (int i = 0; i < WaitlistApplicationService.QUEUE_BATCH_SIZE; i++) {
            signUp("confirmed-" + i + "@example.test");
        }
        jdbc.update("UPDATE waitlist_interest SET status = 'CONFIRMED', confirmation_queued_at = created_at");
        properties.getMail().setDailyLimit(2);
        signUp(FIRST, SECOND, THIRD);
        mailed.clear();

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();

        assertThat(mailed).containsExactly(THIRD);
    }

    @Test
    void aMailThatDidNotGoOutDoesNotCount() {
        for (RuntimeException failure : List.of(answer(500), noConnection(), new IllegalStateException("no mail"))) {
            refusals.put(FIRST, failure);
            assertThatThrownBy(() -> signUp(FIRST)).isInstanceOf(WaitlistEmailDeliveryException.class);
        }

        signUp(SECOND, THIRD, FOURTH);

        assertThat(mailed).containsExactly(FIRST, FIRST, FIRST, SECOND, THIRD);
    }

    @Test
    void aMailThatMayHaveGoneOutCounts() {
        for (WaitlistEmailDeliveryException unclear : List.of(noAnswerInTime(), answer(504))) {
            refusals.put(FIRST, unclear);
            assertThatThrownBy(() -> signUp(FIRST)).isInstanceOf(WaitlistEmailDeliveryException.class);
        }

        signUp(SECOND);

        assertThat(mailed).containsExactly(FIRST, FIRST);
    }

    @Test
    void aMailRefusedAfterMidnightFreesNoPlaceOfTheNewDay() {
        doAnswer(mail -> {
            CLOCK.now = NEXT_MORNING;
            signUp(SECOND);
            throw answer(500);
        }).when(emailSender).sendConfirmation(eq(FIRST), anyString(), any(), anyString());
        assertThatThrownBy(() -> signUp(FIRST)).isInstanceOf(WaitlistEmailDeliveryException.class);

        signUp(THIRD, FOURTH);

        assertThat(mailed).containsExactly(SECOND, THIRD);
    }

    /** The clocks of two instances are never quite the same. */
    @Test
    void aClockThatIsStillOnTheDayBeforeDoesNotStartTheCountAgain() {
        CLOCK.now = NEXT_MORNING;
        signUp(FIRST, SECOND);

        CLOCK.now = EVENING;
        signUp(THIRD);

        assertThat(mailed).containsExactly(FIRST, SECOND);
    }

    @Test
    void anAddressThatTheProviderDoesNotAcceptLeavesTheQueue() {
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        mailed.clear();
        refusals.put(THIRD, answer(422));
        refusals.put(FOURTH, answer(400));

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH, FIFTH);
        assertThat(waiting()).isZero();
    }

    /** Somebody whose mail fails every time must not keep everybody behind them from getting one. */
    @Test
    void oneMailThatKeepsFailingDoesNotHoldUpTheOthers() {
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        mailed.clear();
        refusals.put(THIRD, answer(500));

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD, FOURTH, FIFTH);
        assertThat(waiting()).as("the one that failed").isEqualTo(1);
    }

    /** A run ends after three failures, so three such mails at the head would end every run. */
    @Test
    void nobodyWaitsForMailsThatKeepFailing() {
        properties.getMail().setDailyLimit(1);
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        mailed.clear();
        properties.getMail().setDailyLimit(10);
        refusals.put(SECOND, answer(500));
        refusals.put(THIRD, answer(403));
        refusals.put(FOURTH, new IllegalStateException("the mail could not be written"));

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(SECOND, THIRD, FOURTH);

        mailed.clear();
        nextRun();
        signUp(SIXTH);
        assertThat(mailed).containsExactly(FIFTH, SIXTH);
        assertThat(waiting()).isEqualTo(3);

        mailed.clear();
        refusals.clear();
        CLOCK.now = CLOCK.now.plus(Duration.ofHours(1));
        job.sendQueuedConfirmations();
        assertThat(mailed).as("they are tried again").containsExactlyInAnyOrder(SECOND, THIRD, FOURTH);
        assertThat(waiting()).isZero();
    }

    @Test
    void aFailedMailDoesNotBringBackSomebodyWhoGotTheirsMeanwhile() {
        signUp(FIRST, SECOND, THIRD);
        doAnswer(mail -> {
            jdbc.update("UPDATE waitlist_interest SET confirmation_queued_at = NULL WHERE email = ?", THIRD);
            throw answer(500);
        }).when(emailSender).sendConfirmation(eq(THIRD), anyString(), any(), anyString());

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();

        assertThat(waiting()).isZero();
    }

    /** These failures say nothing about the mail at the head, so nobody loses their place, today's number neither. */
    @Test
    void whileTheProviderTakesNoMailsEverybodyKeepsTheirPlace() {
        properties.getMail().setDailyLimit(1);
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        CLOCK.now = NEXT_MORNING;
        for (WaitlistEmailDeliveryException away : List.of(answer(429), answer(503), noConnection())) {
            mailed.clear();
            List.of(SECOND, THIRD, FOURTH, FIFTH).forEach(address -> refusals.put(address, away));
            nextRun();
            assertThat(mailed).as("the next one would hear the same").containsExactly(SECOND);
            assertThat(waiting()).isEqualTo(4);
        }

        refusals.clear();
        mailed.clear();
        properties.getMail().setDailyLimit(3);
        nextRun();
        assertThat(mailed).containsExactly(SECOND, THIRD, FOURTH);
    }

    /** Nobody knows whether it arrived. Sent again in every run, it could be the fortieth mail to one person. */
    @Test
    void aWaitingMailThatMayHaveGoneOutCountsAsSent() {
        signUp(FIRST, SECOND, THIRD, FOURTH, FIFTH);
        mailed.clear();
        properties.getMail().setDailyLimit(10);
        refusals.put(THIRD, noAnswerInTime());
        refusals.put(FOURTH, answer(504));

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        assertThat(mailed).as("the next one would wait for the same provider").containsExactly(THIRD);
        for (int run = 0; run < 5; run++) {
            nextRun();
        }

        assertThat(mailed).containsExactly(THIRD, FOURTH, FIFTH);
        assertThat(waiting()).isZero();
        mailed.forEach(this::confirm);
    }

    @Test
    void whoGotNothingAfterAnUnclearAnswerCanAskAgain() {
        signUp(FIRST, SECOND, THIRD);
        refusals.put(THIRD, noAnswerInTime());
        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        mailed.clear();
        refusals.clear();

        CLOCK.now = CLOCK.now.plus(properties.getResendCooldown());
        signUp(THIRD);

        assertThat(mailed).containsExactly(THIRD);
        confirm(THIRD);
    }

    @Test
    void withdrawalNoticesCountAndAreLeftOutAboveTheLimit() {
        signUp(FIRST);
        withdraw(FIRST);
        assertThat(notices).containsExactly(FIRST);
        signUp(SECOND);
        assertThat(mailed).containsExactly(FIRST);

        CLOCK.now = NEXT_MORNING;
        job.sendQueuedConfirmations();
        signUp(THIRD, FOURTH);
        withdraw(SECOND);
        assertThat(mailed).containsExactly(FIRST, SECOND, THIRD);
        assertThat(notices).as("the entry is gone all the same").containsExactly(FIRST);
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM waitlist_interest WHERE status = 'WITHDRAWN'", Integer.class)).isEqualTo(2);
    }

    @Test
    void whileAdmissionsAreClosedNobodyInTheQueueIsMailed() {
        signUp(FIRST, SECOND, THIRD);
        mailed.clear();
        CLOCK.now = NEXT_MORNING;

        properties.setAdmissionsEnabled(false);
        job.sendQueuedConfirmations();
        assertThat(mailed).isEmpty();
        assertThat(waiting()).isEqualTo(1);

        properties.setAdmissionsEnabled(true);
        job.sendQueuedConfirmations();
        assertThat(mailed).containsExactly(THIRD);
    }

    @Test
    void zeroMeansNoLimit() {
        properties.getMail().setDailyLimit(0);

        signUp(FIRST, SECOND, THIRD, FOURTH);

        assertThat(mailed).containsExactly(FIRST, SECOND, THIRD, FOURTH);
    }

    @Test
    void theQueueHasItsJob() {
        assertThat(scheduled.stream().flatMap(holder -> holder.getScheduledTasks().stream()).map(Object::toString))
                .anyMatch(task -> task.endsWith("WaitlistConfirmationQueueJob.sendQueuedConfirmations"));
    }

    private void signUp(String... emails) {
        for (String email : emails) {
            CLOCK.now = CLOCK.now.plus(Duration.ofMinutes(1));
            service.submit(new SubmitWaitlistCommand(email, CLOCK.now, true, WaitlistConsentText.CURRENT_VERSION,
                    null, null, null, "parkio.dev-landing", "tr", "198.51.100.7", null)).block();
        }
    }

    private void confirm(String email) {
        service.confirm(confirmLinks.get(email)).block();
        assertThat(jdbc.queryForObject(
                "SELECT status FROM waitlist_interest WHERE email = ?", String.class, email)).isEqualTo("CONFIRMED");
    }

    private void withdraw(String email) {
        service.withdraw(withdrawLinks.get(email)).block();
    }

    private void nextRun() {
        CLOCK.now = CLOCK.now.plus(Duration.ofMinutes(10));
        job.sendQueuedConfirmations();
    }

    private double waiting() {
        return meters.get("parkio.waitlist.mail.queued").gauge().value();
    }

    private static WaitlistEmailDeliveryException noAnswerInTime() {
        return new WaitlistEmailDeliveryException("time-out", null, Outcome.UNCLEAR);
    }

    private static WaitlistEmailDeliveryException noConnection() {
        return new WaitlistEmailDeliveryException("no connection", null, Outcome.PROVIDER_AWAY);
    }

    private static WaitlistEmailDeliveryException answer(int status) {
        return new WaitlistEmailDeliveryException("answered " + status, null, status);
    }

    private static final class MovableClock extends Clock {
        private volatile Instant now = EVENING;

        @Override
        public Instant instant() {
            return now;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }
}
