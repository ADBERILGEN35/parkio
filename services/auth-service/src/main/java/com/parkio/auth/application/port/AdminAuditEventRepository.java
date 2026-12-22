package com.parkio.auth.application.port;

import com.parkio.auth.application.admin.AdminAuditSearchQuery;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.admin.AdminAuditEvent;
import java.util.List;
import java.util.UUID;

public interface AdminAuditEventRepository {

    void save(AdminAuditEvent event);

    PageResult<AdminAuditEvent> search(AdminAuditSearchQuery query);

    List<AdminAuditEvent> findRecentForTarget(String targetResourceType, UUID targetResourceId, int limit);

    /**
     * Account erasure: the rows about this account no longer name the moderation case a decision was made on, nor
     * why it was opened. The rows themselves stay, with who decided what and when.
     */
    void forgetModerationCases(UUID accountId);
}
