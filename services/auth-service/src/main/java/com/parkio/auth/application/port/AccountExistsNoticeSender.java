package com.parkio.auth.application.port;

import com.parkio.auth.domain.EmailLocale;

/**
 * D-D1: tells the owner of an address that someone registered with it again. Registration answers the same way
 * for a new and an existing address, so this mail is how the owner learns of it; it carries no link or token.
 */
public interface AccountExistsNoticeSender {

    void sendAccountExistsNotice(String email, EmailLocale locale);
}
