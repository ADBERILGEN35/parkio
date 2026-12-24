package com.parkio.gateway.application.waitlist;

/**
 * Every failure of the provider comes as a {@link WaitlistEmailDeliveryException}. Another exception says that the
 * mail was never handed over.
 */
public interface WaitlistEmailSender {

    void sendConfirmation(String email, String verificationToken, String withdrawToken, String locale);

    void sendWithdrawalNotice(String email, String locale);
}
