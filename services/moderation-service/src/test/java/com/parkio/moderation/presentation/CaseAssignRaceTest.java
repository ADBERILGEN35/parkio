package com.parkio.moderation.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Two moderators take the same case at the same moment (H2, real service and repository): the one
 * whose write loses on the case's version is told the case is assigned, not "modified concurrently",
 * so the client can offer a take-over.
 */
@SpringBootTest
class CaseAssignRaceTest {

    private static final Instant OPENED = Instant.parse("2026-12-10T09:00:00Z");

    @MockitoSpyBean
    private ModerationCaseRepository cases;

    @Autowired
    private ModerationController controller;

    @Autowired
    private GlobalExceptionHandler exceptionHandler;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Test
    void theModeratorWhoLosesASimultaneousAssignIsToldTheCaseIsAssigned() throws Exception {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        ModerationCase open = cases.save(new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER,
                UUID.randomUUID(), null, ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH,
                ModerationStatus.OPEN, null, 1, null, null, OPENED, OPENED, null, null));
        // The first moderator's assignment commits right after the second one has read the case.
        TransactionTemplate otherRequest = new TransactionTemplate(transactionManager);
        otherRequest.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        AtomicBoolean raced = new AtomicBoolean();
        doAnswer(read -> {
            Object loaded = read.callRealMethod();
            if (raced.compareAndSet(false, true)) {
                otherRequest.executeWithoutResult(tx -> jdbc.update("""
                        UPDATE moderation_cases SET assigned_moderator_id = ?, status = 'IN_REVIEW',
                            version = version + 1
                        WHERE id = ?""", first, open.id()));
            }
            return loaded;
        }).when(cases).findById(open.id());
        MockMvc mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(exceptionHandler).build();

        mockMvc.perform(post("/api/v1/moderation/cases/" + open.id() + "/assign")
                        .header("X-User-Id", second.toString())
                        .header("X-User-Roles", "MODERATOR"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CASE_ASSIGNED"));

        assertThat(raced).isTrue();
        assertThat(jdbc.queryForObject("SELECT assigned_moderator_id FROM moderation_cases WHERE id = ?",
                UUID.class, open.id())).isEqualTo(first);
    }
}
