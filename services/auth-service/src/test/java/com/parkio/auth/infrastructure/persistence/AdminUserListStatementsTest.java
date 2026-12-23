package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.admin.AdminUserSearchQuery;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.AuthUserJpaRepository;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import jakarta.persistence.EntityManagerFactory;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/** AU-10: the admin list shows every account's roles, and a longer page must not cost a query per account. */
@SpringBootTest
class AdminUserListStatementsTest {

    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private AuthUserJpaRepository accounts;
    @Autowired private EntityManagerFactory entityManagerFactory;

    @MockitoBean private LoginFailureTracker loginFailures;

    private final List<UUID> stored = new ArrayList<>();

    /** The other Spring tests share this database and these statistics. */
    @AfterEach
    void removeWhatThisTestLeft() {
        entityManagerFactory.unwrap(SessionFactory.class).getStatistics().setStatisticsEnabled(false);
        accounts.deleteAllById(stored);
    }

    @Test
    void theLongestPageCostsAsManyStatementsAsAShortOne() {
        RoleEntity userRole = roles.findByName(RoleName.USER)
                .orElseGet(() -> roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER)));
        Role role = new Role(userRole.getId(), userRole.getName());
        String group = "list-" + UUID.randomUUID();
        for (int i = 0; i < 101; i++) {
            stored.add(users.save(new AuthUser(UUID.randomUUID(), group + "-" + i + "@example.test", "synthetic-hash",
                    AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null)).id());
        }

        long shortPage = statementsFor(group, 2);

        assertThat(statementsFor(group, 100)).isEqualTo(shortPage);
    }

    private long statementsFor(String group, int size) {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        statistics.setStatisticsEnabled(true);
        statistics.clear();
        PageResult<AuthUser> page = users.search(
                new AdminUserSearchQuery(null, group, null, null, null, null, null, null, 0, size, null));
        assertThat(page.content()).hasSize(size).allMatch(user -> user.hasRole(RoleName.USER));
        return statistics.getPrepareStatementCount();
    }
}
