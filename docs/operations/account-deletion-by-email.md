# Deleting an account whose owner asks by e-mail

Terms, privacy page and store texts let people ask for their deletion by e-mail. This runbook is for those who cannot
sign in: a suspended or banned person, one who never verified the address, or one who lost the password and does not
want a new one. An operator runs a one-shot command on the host. There is no button for it in the admin panel. Whoever
can sign in deletes the account themselves once a released app offers it; the server part (`DELETE /api/v1/account`)
exists and needs the same switch.

What a deletion does, and how it completes, is described in
[priv-001-account-data-erasure.md](../architecture/priv-001-account-data-erasure.md). It cannot be undone.

## Before the first run

- `PARKIO_ACCOUNT_ERASURE_ENABLED` is `true` in production. That is the owner's decision; while it is `false` the
  command refuses, a dry run too (`ACCOUNT_ERASURE_DISABLED`). Never pass this variable to the command with `-e`: that
  would go around the owner's switch.
- The auth-service image that is live was built from a commit that has this runbook. An older one does not know the
  command and would start as a second complete auth-service.
- After the first run, do not step back to an auth-service image from before this command: it does not know the audit
  action `ADMIN_USER_DELETION_REQUESTED` and cannot answer with an audit page or a user's page that has such a row. An
  older web app shows the row, with the constant instead of a label.

## 1. Make sure that the account's owner is asking

The sender of a mail can be forged, so neither the mail that arrived nor an answer from the right address proves
anything by itself. Only somebody who can read the account's mailbox knows what you write there.

1. Look the address up in the admin panel (`/admin/users`). The search also finds parts of an address: open the
   account whose address is exactly the same. No account: answer that there is none, and stop. Take the account's id
   from the address of its page.
2. Make a new random code for this request: `openssl rand -hex 4`.
3. Write a **new** mail to the address **stored with the account** (do not use "Reply"). Say that the account's
   deletion cannot be undone, and ask for an answer that contains the code and says that the account is to be deleted.
4. Go on only when an answer has this code **and** the person's own words. An automatic reply that only quotes your
   mail is no answer.

Somebody who can no longer read that mailbox has not shown that the account is theirs. Do not delete it on the
strength of another address, a name or a photo; put the case to the owner of Parkio.

The account is `BANNED` or `SUSPENDED`: put the case to the owner of Parkio first. After the deletion the same
address can register again, without the ban or the suspension and without the old record.

Never ask for a password, and never send the account's data to an address that is not the stored one.

## 2. Dry run

The command takes the id and the address and refuses when they are not the same account's. Take the address from the
correspondence, not from the page the id came from: only then does the comparison notice a wrong id.

On the host, in the deployment directory, in a root shell: the environment file is root's, and `sudo ./scripts/…` would
drop the address. Export `DOCKER_CONFIG` with the directory of the host's credentials for the registry, as in a release:
the wrapper checks the images' attestations there and refuses the run if it cannot read them.

First the address, so that it is on no command line.
`PARKIO_AUTH_ACCOUNT_DELETION_EMAIL` is not mapped in Compose; `-e` without a value takes it from this shell:

```bash
read -rp "Address: " PARKIO_AUTH_ACCOUNT_DELETION_EMAIL; export PARKIO_AUTH_ACCOUNT_DELETION_EMAIL
```

```bash
./scripts/parkio-prod-compose.sh run --rm --no-deps \
  -e SPRING_PROFILES_ACTIVE=account-deletion \
  -e PARKIO_AUTH_ACCOUNT_DELETION_ACCOUNT_ID=<the account's id> \
  -e PARKIO_AUTH_ACCOUNT_DELETION_EMAIL \
  -e PARKIO_AUTH_ACCOUNT_DELETION_DRY_RUN=true \
  auth-service 2>&1 | tee -ia account-deletion.log; echo "exit=${PIPESTATUS[0]}"
```

It makes every check of a real run and changes nothing. The command is the auth-service image under the
`account-deletion` profile: a small context of its own without web server, Kafka listener, scheduler or outbox relay,
next to the running service. It logs one line without the account's id or address:
`Account deletion DRY_RUN outcome=… requestId=… status=… reason=…`.

| `outcome` | Exit | Meaning |
|---|---|---|
| `WOULD_START` | 0 | Dry run only: a deletion could start |
| `STARTED` | 0 | The deletion has started; note the `requestId` |
| `ALREADY_REQUESTED` | 0 | There is a deletion already; nothing was added, `status` is its state. With `ACCOUNT_EMAIL_NOT_COMPARED` see below |
| `REFUSED` | 2 | Nothing changed; `reason` says why (below) |
| `FAILED` | 1 | An error, named in `reason`. Run it again: it finds out whether a deletion exists |

No such line: the command did not start, and the message before says why, or it was cut off. Make the dry run again in
both cases: it finds out whether a deletion exists.

| `reason` | What to do |
|---|---|
| `ACCOUNT_ID_INVALID`, `ACCOUNT_EMAIL_MISSING` | Set both |
| `USER_NOT_FOUND` | No account has this id **and** this address. Do not try another id: start again at step 1 |
| `ACCOUNT_EMAIL_NOT_COMPARED` | The account with this id is deleted and has no address any more. On the first dry run for a request this is a **wrong id**, another person's: start again at step 1. In step 4 it is the end of the deletion you started |
| `DRY_RUN_INVALID` | `true` or `false`, no other word |
| `ACCOUNT_ERASURE_DISABLED` | The switch is off, see above |
| `LAST_SUPER_ADMIN` | Give another account the role first |
| `ACCOUNT_ERASURE_IN_PROGRESS` | The account is locked for a deletion without a request, which only a restored database has: see the restore replay in PRIV-001 |

## 3. Run it

The same with `PARKIO_AUTH_ACCOUNT_DELETION_DRY_RUN=false`. It ends the account's sessions, locks the account and
appends `UserErasureRequested` to the outbox, which the running auth-service publishes. The database holds the same
afterwards as after the owner's own request, and one row in the audit log (`ADMIN_USER_DELETION_REQUESTED`). That row
names no person: note who ran it together with the correspondence. The counter `parkio.erasure.requested` does not
count it, because the command's process ends before anybody reads it.

## 4. Read the state, then answer

The dry run of step 2 prints the state, with the `requestId` you noted. For the details, on the auth database
(`./scripts/parkio-prod-compose.sh exec postgres-auth sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`):

```sql
SELECT status, requested_at, completed_at, last_error_code FROM erasure_requests WHERE id = '<requestId>';
SELECT service_name, status, acked_at FROM erasure_service_acks WHERE erasure_request_id = '<requestId>';
```

Under normal load it is `COMPLETE` within an hour, once all eight services have confirmed; the alert
`AccountErasureStuck` covers one that is not. Answer the person when it is `COMPLETE`, not before. The account's
address is gone by then, so keep the correspondence until the answer is out. Then
`unset PARKIO_AUTH_ACCOUNT_DELETION_EMAIL`.
