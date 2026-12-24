package com.parkio.gateway.presentation.waitlist;

import com.parkio.gateway.application.waitlist.WaitlistAdminRemovalService;
import com.parkio.gateway.shared.GatewayHeaders;
import jakarta.validation.Valid;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestAttribute;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import reactor.core.publisher.Mono;

/**
 * Finding an entry of the waiting list by its address and taking it off. {@code WaitlistAdminSecurityWebFilter}
 * lets only {@code ADMIN}/{@code SUPER_ADMIN} reach these paths; the user id header is the one it sets from the
 * validated token.
 */
@RestController
public class WaitlistAdminRemovalController {

    private static final WaitlistAcceptedResponse WITHDRAWN = new WaitlistAcceptedResponse("withdrawn");
    private static final String NO_STORE = "no-store";

    private final WaitlistAdminRemovalService removalService;

    public WaitlistAdminRemovalController(WaitlistAdminRemovalService removalService) {
        this.removalService = removalService;
    }

    @PostMapping("/api/v1/waitlist/admin/search")
    public Mono<ResponseEntity<WaitlistAdminSearchResponse>> search(
            @Valid @RequestBody WaitlistAdminSearchRequest request,
            @RequestHeader(GatewayHeaders.USER_ID) UUID actorUserId) {
        return removalService.findByAddress(request.email(), actorUserId)
                .map(entry -> ResponseEntity.ok()
                        .header(HttpHeaders.CACHE_CONTROL, NO_STORE)
                        .body(new WaitlistAdminSearchResponse(entry.orElse(null))));
    }

    @PostMapping("/api/v1/waitlist/admin/{entryId}/withdraw")
    public Mono<ResponseEntity<WaitlistAcceptedResponse>> withdraw(
            @PathVariable UUID entryId,
            @RequestHeader(GatewayHeaders.USER_ID) UUID actorUserId,
            @RequestAttribute(name = GatewayHeaders.CORRELATION_ID_ATTRIBUTE, required = false) String correlationId) {
        return removalService.withdraw(entryId, actorUserId, correlationId)
                .thenReturn(ResponseEntity.ok()
                        .header(HttpHeaders.CACHE_CONTROL, NO_STORE)
                        .body(WITHDRAWN));
    }
}
