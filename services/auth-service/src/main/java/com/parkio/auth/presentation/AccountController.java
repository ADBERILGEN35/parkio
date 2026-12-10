package com.parkio.auth.presentation;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.result.AccountDeletionStatusView;
import com.parkio.auth.infrastructure.security.CookieTransportCsrf;
import com.parkio.auth.infrastructure.web.ClientIdentityResolver;
import com.parkio.auth.presentation.dto.AccountDeletionStatusResponse;
import com.parkio.auth.presentation.dto.DeleteAccountRequest;
import com.parkio.auth.presentation.openapi.StandardApiResponses;
import com.parkio.auth.shared.AuthPrincipal;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import java.time.Duration;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseCookie;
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
    private final RefreshCookieProperties refreshCookie;

    public AccountController(AccountErasureApplicationService erasure, ClientIdentityResolver clientIdentity,
                             RefreshCookieProperties refreshCookie) {
        this.erasure = erasure;
        this.clientIdentity = clientIdentity;
        this.refreshCookie = refreshCookie;
    }

    /**
     * 202 with the deletion state. The request ends every session of the account, so the web refresh cookie is
     * cleared here; afterwards a sign-in reports the deletion (403 ACCOUNT_ERASURE_IN_PROGRESS).
     */
    @Operation(summary = "Request account deletion", security = @SecurityRequirement(name = "bearerAuth"))
    @DeleteMapping
    public ResponseEntity<AccountDeletionStatusResponse> delete(
            @AuthenticationPrincipal AuthPrincipal principal,
            @Valid @RequestBody DeleteAccountRequest request,
            HttpServletRequest httpRequest,
            HttpServletResponse httpResponse) {
        AccountDeletionStatusView view = erasure.requestDeletion(
                principal.userId(), request.password(), clientIdentity.clientKey(httpRequest));
        if (!CookieTransportCsrf.isMobileShaped(httpRequest)) {
            // Written straight onto the response, as AuthController does, so no earlier Set-Cookie is dropped.
            httpResponse.addHeader(HttpHeaders.SET_COOKIE, expiredCookie(refreshCookie.getPath()));
            httpResponse.addHeader(HttpHeaders.SET_COOKIE, expiredCookie(refreshCookie.getLogoutPath()));
        }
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

    private String expiredCookie(String path) {
        return ResponseCookie.from(refreshCookie.getName(), "")
                .httpOnly(true)
                .secure(refreshCookie.isSecure())
                .sameSite(refreshCookie.getSameSite())
                .path(path)
                .maxAge(Duration.ZERO)
                .build()
                .toString();
    }
}
