package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.port.RefreshTokenSuccessors;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * HMAC-SHA256 of the presented token under a key derived from the access-token signing key with its own label,
 * so every instance derives the same successor and no further secret has to be provisioned. Without the signing
 * key the successor of a known token cannot be computed. After a signing-key change a re-derived successor no
 * longer matches the stored one, and the replay is treated as reuse.
 */
@Component
public class HmacRefreshTokenSuccessors implements RefreshTokenSuccessors {

    private static final String ALGORITHM = "HmacSHA256";
    private static final byte[] LABEL = "parkio refresh successor v1".getBytes(StandardCharsets.US_ASCII);

    private final SecretKeySpec key;
    private final Base64.Encoder encoder = Base64.getUrlEncoder().withoutPadding();

    @Autowired
    public HmacRefreshTokenSuccessors(RsaKeyProvider keys) {
        this(keys.privateKey().getEncoded());
    }

    HmacRefreshTokenSuccessors(byte[] keyMaterial) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(LABEL);
            this.key = new SecretKeySpec(digest.digest(keyMaterial), ALGORITHM);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    @Override
    public String successorOf(String rawParentToken) {
        try {
            Mac mac = Mac.getInstance(ALGORITHM);
            mac.init(key);
            return encoder.encodeToString(mac.doFinal(rawParentToken.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 unavailable", e);
        }
    }
}
