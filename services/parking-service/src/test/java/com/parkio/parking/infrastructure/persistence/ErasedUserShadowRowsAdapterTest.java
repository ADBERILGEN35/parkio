package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import org.junit.jupiter.api.Test;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

class ErasedUserShadowRowsAdapterTest {

    @Test
    void aFailedDeleteIsLoggedAndRolledBackSoTheJobsClaimGoesOn() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
        SimpleTransactionStatus status = new SimpleTransactionStatus();
        when(transactions.getTransaction(any())).thenReturn(status);
        when(jdbc.queryForObject(anyString(), eq(String.class))).thenReturn("5s");
        // Cast to Object: the varargs update(sql, args...), not update(sql, Object[], int[]).
        when(jdbc.update(anyString(), (Object) any(), (Object) any())).thenReturn(2)
                .thenThrow(new QueryTimeoutException("lock timeout"));

        assertThat(new ErasedUserShadowRowsAdapter(jdbc, transactions).deleteBatch()).isZero();
        verify(transactions).rollback(status);
        verify(transactions, never()).commit(any());
    }
}
