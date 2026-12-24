# Telling the waitlist that registration is open

The landing page promises the people on the waitlist one thing: an e-mail when registration opens. Nothing sends that
e-mail by itself. The gateway knows the confirmation mail and the withdrawal mail only. Until a job for it exists, an
operator sends it by hand as described here, once, on the day registration opens.

## Before

- The owner of Parkio has said that registration opens, and that this mail goes out. Neither follows from the other.
- Registration is really open. auth-service reads `PARKIO_REGISTRATION_MODE` when its container is created, and the web
  app asks it. Open `https://app.parkio.dev/register` and create a test account before the first mail.
- The landing page says so too. On the same day its texts about closed registration change (`web/marketing/i18n.js` and
  the HTML, see [MARKETING-SOURCE-DEPLOYMENT.md](../releases/MARKETING-SOURCE-DEPLOYMENT.md)) and the waitlist closes
  (`PARKIO_WAITLIST_ADMISSIONS_ENABLED=false`).
- The consent people gave covers this one message. Do not add anything to it, and do not use the addresses again.

## Sending

1. Sign in as an administrator, open `/admin/waitlist` and download the confirmed list. It holds only people who
   confirmed their address and have not left. If the page says that the file was cut off, download the rest by date.
2. Do this right before sending. When the mails take several days, download the list again on each day and leave out
   the addresses that already have the mail: somebody may have left the list in the meantime.
3. Send one mail to each address, never one mail to several. Send from the address of the confirmation mail, with a
   reply address that somebody reads.
4. Watch the limit of the mail provider. If it is the account that also sends the mails for signing up and for new
   passwords, a full day's limit stops those. Send part of the list each day, the oldest confirmations first.
5. Write down the day, the number of mails and the addresses that came back. Then delete the file: it holds names and
   addresses. It never goes into the repository, a ticket or a chat.

## The text

One mail in both languages: the file does not say which language somebody chose.

```text
Subject: Parkio'da kayıtlar açıldı / Parkio registration is open

Merhaba,

Parkio'nun bekleme listesine katılmıştınız. Kayıtlar açıldı, hesabınızı oluşturabilirsiniz:
https://app.parkio.dev/register

Bilgilerinizin listeden silinmesini isterseniz bu e-postayı yanıtlayın ya da info@parkio.dev adresine yazın.

---

Hello,

You joined the Parkio waitlist. Registration is open and you can create your account:
https://app.parkio.dev/register

If you want your details deleted from the list, answer this email or write to info@parkio.dev.
```

## Leaving the list

The file has no personal link to leave the list, and none can be made from it: the gateway stores only the hash of the
link. So the mail has to say that people can answer it or write to the address above. The link in the person's last
confirmation mail works as well; it does not expire. Answer every request, and take the person off the list
([Taking a person off the waitlist](ADMIN-PANEL.md#taking-a-person-off-the-waitlist)) before the next part goes out.
