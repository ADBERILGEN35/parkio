package com.parkio.parking.infrastructure.messaging;

import org.springframework.kafka.support.Acknowledgment;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Acknowledges a record only once the listener's database transaction has committed. An
 * acknowledgment queued inside the transaction was committed to Kafka at the next poll even when the
 * transaction then failed at commit: the error handler retried the record in memory, and a stop or a
 * rebalance during those retries lost it (neither applied nor dead-lettered). After commit runs on the
 * consumer thread, before the listener returns to the container.
 */
final class AcknowledgeAfterCommit {

    private AcknowledgeAfterCommit() {
    }

    static void acknowledge(Acknowledgment ack) {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            ack.acknowledge();
            return;
        }
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                ack.acknowledge();
            }
        });
    }
}
