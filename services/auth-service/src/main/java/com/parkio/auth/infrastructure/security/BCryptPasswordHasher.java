package com.parkio.auth.infrastructure.security;

import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.domain.AuthUser;
import java.util.UUID;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/** BCrypt-backed {@link PasswordHasher} (ai-context/07). */
@Component
public class BCryptPasswordHasher implements PasswordHasher {

    private final PasswordEncoder encoder;
    /**
     * Same encoder and cost as stored hashes; random input, so no password matches it. A future
     * cost upgrade or rehash-on-login must build this hash with the encoder new passwords use.
     */
    private final String unknownAccountHash;

    public BCryptPasswordHasher() {
        this(new BCryptPasswordEncoder());
    }

    /** Tests: the encoder whose comparisons are observed. */
    BCryptPasswordHasher(PasswordEncoder encoder) {
        this.encoder = encoder;
        this.unknownAccountHash = encoder.encode(UUID.randomUUID().toString());
    }

    @Override
    public String hash(String rawPassword) {
        return encoder.encode(rawPassword);
    }

    @Override
    public boolean matches(String rawPassword, String passwordHash) {
        if (!AuthUser.hasUsablePassword(passwordHash) || !passwordHash.startsWith("$2")) {
            // D-D3 amendment (d): an account without a password, or with any stored value that is not a BCrypt
            // hash, is refused at the pace of a wrong password (BCrypt alone would refuse it at once).
            compareWithoutAccount(rawPassword);
            return false;
        }
        return encoder.matches(rawPassword, passwordHash);
    }

    @Override
    public void compareWithoutAccount(String rawPassword) {
        encoder.matches(rawPassword, unknownAccountHash);
    }
}
