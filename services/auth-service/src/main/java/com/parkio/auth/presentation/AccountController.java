package com.parkio.auth.presentation;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.result.AccountDeletionStatusView;
import com.parkio.auth.infrastructure.web.ClientIdentityResolver;
import com.parkio.auth.presentation.dto.AccountDeletionStatusResponse;
import com.parkio.auth.presentation.dto.DeleteAccountRequest;
import com.parkio.auth.presentation.openapi.StandardApiResponses;
import com.parkio.auth.shared.AuthPrincipal;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@Tag(name = "Account", description = "Authenticated account deletion")
@StandardApiResponses
@RestController
@RequestMapping("/api/v1/account")
public class AccountController {

    private final AccountErasureApplicationService erasure;
    private final ClientIdentityResolver clientIdentity;

    public AccountController(AccountErasureApplicationService erasure, ClientIdentityResolver clientIdentity) {
        this.erasure = erasure;
        this.clientIdentity = clientIdentity;
    }

    /**
     * 202 with the deletion state. The request ends every session of the account; afterwards a sign-in reports the
     * deletion (403 ACCOUNT_ERASURE_IN_PROGRESS). The browser's refresh cookie stays, as after logout-all: this
     * answer can arrive after another account has signed in there, whose cookie it would expire. The deleted
     * account's cookie holds a revoked token, which the next refresh or sign-out drops.
     */
    @Operation(summary = "Request account deletion", security = @SecurityRequirement(name = "bearerAuth"))
    @DeleteMapping
    public ResponseEntity<AccountDeletionStatusResponse> delete(
            @AuthenticationPrincipal AuthPrincipal principal,
            @Valid @RequestBody DeleteAccountRequest request,
            HttpServletRequest httpRequest) {
        AccountDeletionStatusView view = erasure.requestDeletion(
                principal.userId(), request.password(), clientIdentity.clientKey(httpRequest));
        return ResponseEntity.status(HttpStatus.ACCEPTED)
                .body(new AccountDeletionStatusResponse(view.erasureRequestId(), view.status()));
    }

    /** {@code NONE} when no deletion was requested. */
    @Operation(summary = "Account deletion status", security = @SecurityRequirement(name = "bearerAuth"))
    @GetMapping("/deletion-status")
    public ResponseEntity<AccountDeletionStatusResponse> status(
            @AuthenticationPrincipal AuthPrincipal principal) {
        AccountDeletionStatusView view = erasure.status(principal.userId());
        return ResponseEntity.ok(new AccountDeletionStatusResponse(view.erasureRequestId(), view.status()));
    }
}
