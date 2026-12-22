# Production recovery coverage: design (N-02 / F-27 / #365)

**Status:** design. It enables nothing, provisions nothing and changes no code. `verifiedCoverage` stays
`false`, and production restore stays refused (`scripts/lib/restore-safe-preflight.sh`,
`parkio_restore_refuse_unverified_production`, exit 3).
**Not covered:** production disk snapshots. No script checks a snapshot restore; the rule and its emergency
exception in the [disaster recovery runbook](disaster-recovery-runbook.md) (Disk snapshot restore) stay as they
are, and nothing here widens them.
**Recorded:** 2026-12-22.
**Input:** the options of the
[decision memo](../architecture/n02-production-recovery-coverage-decision-memo.md) (D1 to D5), the
[evidence contract](recovery-evidence-contract.md), the [key custody procedure](erasure-evidence-key-custody.md)
and the negative cases of the [design matrix](f27-production-recovery-coverage-design-matrix.md) §2.

The memo lists options. This document picks the technical ones, so that what is left for the owner and for
counsel is a short list (§7). Where a legal answer could change a choice, that is said next to it.

## 1. The question a production restore must answer

*Which erased accounts can this copy bring back, and is that list complete?* Three things must hold, in this
order, before anybody uses a restored copy:

1. the evidence is **complete**: no recorded erasure is missing from it (§2);
2. the evidence is **fresh**: it reaches the moment writes stopped (§3);
3. the copy is **closed** until the erasures are applied and a person decides to open it (§5).

## 2. Complete evidence

Built, used by the isolated drill, kept as it is:

- Every erasure is a signed record in a write-once store off the primary host, and counts as durably recorded
  only after the store confirmed it.
- Sequences `1..N` have no gap. `N` comes from the highest frontier version that verifies, never from the
  restored copy.
- Every erasure the restored auth database marks `DURABLY_RECORDED` is in the trusted set (the backup anchor).
  A backup from before that column exists cannot be anchored and is refused.
- Erasures from before recording was switched on have no record. Only a checkpoint covers them, so **coverage
  starts at the first checkpoint**, not at the moment the flags are turned on.

Missing: a **read-only exporter** that writes the bundle from the real bucket. Today only test tooling exports one
(`RecoveryDrillTool`). It needs its own identity with read access only, separate from the producer's.

## 3. Fresh evidence

This is the part the current evidence cannot show. Format v2 signs no time for a checkpoint. A complete chain
`1..N` looks the same whether nobody asked for erasure last week or recording stopped last week. The contract
answers that with `BLOCKED` (§2, "unknown missing tail"), which is right, but it also means that no loss of the
host could ever be recovered. The design separates two situations.

| Situation | What can be proven | Verdict |
|---|---|---|
| **A. The auth database can still be read intact** (corruption elsewhere, a planned move) | Stop writes, publish a final checkpoint, export. The checkpoint holds every tombstone committed before the stop | Fresh: the tail is empty |
| **B. Anything else:** the primary is gone, or the auth database itself may be damaged, or the final checkpoint failed | Coverage up to the last signed time, and every record after it. A request that was committed but not yet recorded cannot be seen | `BLOCKED` (P-STALE), whatever the age of the evidence, with the tail stated as an interval. Nothing in the software may turn this into a pass |

When it is not certain that the auth database is intact, the case is B. A bad migration can damage the tombstone
table itself, and the evidence shows only lost rows that also have a record.

To make A provable and B's interval short and honest:

1. **Checkpoints sign `coveredThrough`.** The capture already reads it from the database clock while it holds the
   lock (`JdbcErasureLedgerCapture`), and today it is only logged. Signing it changes the evidence format in Java
   and Python, with new fixtures. **Do this before the first production object exists**: there is nothing to migrate
   now, and the objects cannot be rewritten later.
   This amends a recorded rule and needs the owner's go: today coverage is reported by sequence only, no time-based
   claim is made, and freshness is judged by `sequence` ([contract](recovery-evidence-contract.md), "Coverage
   semantics", owner decision D1 of 2026-10-06, which is not the memo's D1). Sequence stays the order of the chain;
   the time is only compared with the stop. A wrong database clock makes a signed time wrong, so clock
   synchronisation is part of the acceptance of enabling.
2. **One checkpoint a day, plus three on demand:** when recording is first enabled, after any period in which it was
   off, and as the last step of situation A. All of them run inside auth-service, off by default. For the last one
   auth-service therefore stays up, closed to users and refusing deletion requests, until the checkpoint is
   confirmed. The daily one shows that recording was alive in a quiet week. It costs one short lock on the
   tombstone table a day (bounded by the 12 s and 20 s timeouts) and one more locked copy of the erased ids (D1,
   question 2).
3. **An operating limit of 26 hours** on the age of the newest `coveredThrough`: one day plus room for a late run.
   It keeps B's interval short. **It is not a pass condition**: young evidence does not turn B into A. An alert fires
   at 25 hours, before the limit is broken.
4. **Two stated times, one per situation; the verdict repeats the one used.**
   - A: `writesStoppedAt`. The verifier requires a checkpoint with `coveredThrough` at or after it. Writes must not
     have resumed since; the operator confirms that in the incident record.
   - B: `timeOfLoss`, only to state the interval. A time before the newest signed one is refused. A false time after
     it cannot be detected by software, so it comes from an outside source (monitoring) named in the incident record.
   - Both are separate from the existing `--recovery-cutoff`, which stays and may never be set earlier to get a pass
     (contract §2, rule 2). Today it compares the cutoff with the times the backups declare, and a backup is always
     older than the stop, so it refuses every A. How signed evidence may satisfy that check is decided in the last
     row of §6, with its own review. Until then it refuses.
   - A record with a higher sequence than the final checkpoint, for a user who is not in that checkpoint, shows that
     writes resumed: the verifier reports it and refuses. A late record of a user who is in it is a retry and changes
     nothing.
5. **The person who asked should be told when the request is safe.** The public status stays `IN_PROGRESS` (option S2
   of the memo, D3.6). A field on `deletion-status` would reach nobody: the deletion request ends every session and
   sign-in is refused from then on, and no client calls these endpoints today. The information needs a channel the
   person can still reach: the sign-in refusal, or a mail sent before the address is erased. Choosing it is part of
   the work (§6, row 3).

Situation B stays closed even when all five are in place. Whether such a copy may ever be opened, for example after
telling every user to repeat a deletion request made in the stated interval, is a question for counsel. It belongs
next to question 10 of the memo.

## 4. Keys, bucket and lock

| Item | Choice | Why |
|---|---|---|
| Custody (D2) | **K1**: the recorded custodian; one trust document mounted read-only into the auth-service container; a sealed offline copy outside Google Cloud | Works with today's code. K2 needs new code or a fetch step at deploy time and still leaves auth-service dependent on the file at startup. Without the offline copy, losing the host and the workstation makes all evidence unverifiable for good |
| Rotation | Once a year and on compromise, by the custody procedure. Old keys get `notAfter`, never `retired`, unless compromised | A retired key turns its whole period into an unknown tail |
| Verifier copy | The recovery operator takes the trust document from the offline copy, never from the restored host | The restored copy must not vouch for itself |
| Project (D3.3) | **P1**: a project of its own | Production administrators cannot change the bucket, and its lien stays out of production |
| Region (D3.4) | **G1**: europe-west1, with the offsite backups | A backup and its evidence are available together, and neither is lost with europe-west4. Losing europe-west1 loses both, while production itself is then intact |
| Bucket (D3.5) | As in the memo; COMPLIANCE mode (owner decision B2) | #483 accepted the mechanism on a synthetic bucket with a two-hour lock, not a production period |
| Lock period (D1) | **Engineering proposal: 90 days**, the recommended floor of the [custody procedure](erasure-evidence-key-custody.md); its technical floor is 45. A copy can be restored for up to 42 days **after its upload** (35 days lifecycle and 7 days soft delete, [backup-runbook.md](backup-runbook.md)); with 30 days to investigate that is 72, and 90 leaves room for a copy that is uploaded late | Not to be set before counsel answers: a lock under COMPLIANCE cannot be shortened. Raise it **before** any longer backup retention. The backups of the 2026 outage were uploaded late and held data up to about 96 days old (memo, "Copies that can bring an erased account back"); they expire around 2027-01-04, so enable only after that |
| Lost response to a checkpoint (finding 3) | **F3b**: leave it; it converges through a new sequence | One checkpoint a day makes the extra objects negligible |
| Writer's delete permission (finding 4) | **F4a**, with **F4c** (audit log on the bucket) | The lock protects the objects; the log shows an attempt |

**If counsel says the evidence may not be kept without end** (D1, question 5), the change is this. A verifier
accepts a chain that starts at a trusted checkpoint, so that older objects can go after their lock ends. A
checkpoint leaves out tombstones older than the longest restorable copy plus the margin, because no copy can bring
those accounts back. That also needs a rule for the live tombstone tables, which have no expiry either. It is not
part of this design, because it weakens the simplest property of the chain and nobody has asked for it yet.

## 5. The gate, in order

No step may start before every earlier one has passed. Every refusal exits non-zero. A refusal
in steps 1 to 5 leaves nothing behind; one in steps 6 to 10 leaves the copy closed and unexposed.

| # | Step | Refuses | Today |
|---|---|---|---|
| 1 | The capability is switched on for this run, with the owner's written approval of this incident | P-DEFAULT-OFF | Adapter flag exists (`production-recovery-evidence.sh`); approval is new |
| 2 | Bundle, trust document, stated time and expected database identity are present | P-MISS, P-KEY-CUSTODY | Built, except the stated time of §3 |
| 3 | Signatures, key windows, database identity and object names verify | P-CORR, P-KEY-CUSTODY | Built |
| 4 | Sequences complete to the frontier | P-INCOMPLETE | Built |
| 5 | Situation A only, with a checkpoint whose `coveredThrough` is at or after `writesStoppedAt`. **Situation B always ends here**, whatever the age of the evidence | P-STALE | **New** (§3) |
| 6 | Decrypt and restore into a **closed** system: no user traffic, schedulers, relays, mail or push | a target that is not closed | Isolated target only; a closed production start is not supported ([runbook](disaster-recovery-runbook.md), Disk snapshot restore) |
| 7 | Backup anchor: every erasure the restored auth database marks `DURABLY_RECORDED` is in the trusted set. It needs the restored database, so it cannot come earlier | P-INCOMPLETE | Built for the isolated path |
| 8 | Replay: auth and all eight participants acknowledge every user for this attempt, dataset and set | P-INCOMPLETE; a foreign verdict | Built for the isolated path. The replay refuses the production cluster today (`RecoveryReplayPreflight`), which is the case of a kept auth cluster |
| 9 | Recording works again before anyone uses the system. **Auth cluster kept** (possible in A): same database identity, same lineage, a fresh checkpoint is confirmed. **Restored into a new cluster:** a new identity and so a new lineage, with its own trust document and its own bucket (a prefix in the old bucket would need new code), and its first checkpoint is confirmed | a system that would open without recording | **New** ([custody procedure](erasure-evidence-key-custody.md), Database identity) |
| 10 | Exposure: the owner approves opening in writing, after reading the verdict of steps 5 to 9 | P-EXPOSURE | The gate file records `OPEN` and starts nothing. The approval stays with a person |

- A backup's own list, a manifest time or merged ids never count as coverage (P-LEDGER-ONLY). This stays refused.
- **Enabling recording is not enabling restore.** The steps become reachable only by a later change of the refusal
  in `restore-safe-preflight.sh`, with its own review and its own owner approval, after a burn-in period.
- Each new refusal comes with a test that runs the real script end to end against stubs, red first
  (`scripts/test-production-recovery-evidence.sh` is the pattern). The existing refusal tests stay unchanged.

## 6. Order of work

Everything is off by default, and each row is its own pull request.

| # | Change | Needs first |
|---|---|---|
| 1 | Signed `coveredThrough` in the checkpoint format, both languages and fixtures | the owner's go for §3 (§7, row 2) |
| 2 | Daily and on-demand checkpoint caller, with a metric and an alert on its age; the closed mode of auth-service for the final one | 1 |
| 3 | Choose a channel the person can still reach (§3, item 5), then build it | §7, row 2 |
| 4 | Read-only bucket exporter with its own identity | 1 |
| 5 | Stated times and the situation A check in the verifier and the adapter (P-STALE) | 1 |
| 6 | Flags, six store inputs and the trust-file mount in the compose overlay, env examples and preflight | §7, row 2; still off |
| 7 | Measure a full listing page and bound the fallback read (memo, D4) | a new synthetic test bucket (§7, row 3); the one of #483 was deleted |
| 8 | Provision, enable recording, first checkpoint, read-only verification of the chain, burn-in | 1 to 7, every row of §7 except the last, and the outage backups gone (around 2027-01-04, §4) |
| 9 | Closed start of a restored production system | counsel, question 10 |
| 10 | Replay with a kept auth cluster or into a new one, and recording afterwards (§5, steps 8 and 9) | 8, 9 |
| 11 | The production gate of §5 in the restore scripts, including how it relates to `--recovery-cutoff` (§3, item 4) | 10 and a separate approval |

Rollback of row 8 is to turn the flags off. Erasures then complete without a record, so evidence has a hole until
recording is on again **and** a new checkpoint is published. Objects already written stay locked.

## 7. What only the owner can do

| # | Step | Blocks |
|---|---|---|
| 1 | Take the memo's D1 questions, and situation B of §3, to counsel, and record the answers on #365 | the lock period and any real evidence |
| 2 | Confirm or change the choices of §3 and §4 | the code in §6 |
| 3 | Approve a short-lived synthetic test bucket and its cost | the measurement (§6, row 7) |
| 4 | Create the evidence project and the bucket. The object lock cannot be undone; confirm cost and lien first | enabling |
| 5 | Generate the production key, write the trust document and store the sealed offline copy. The key goes into no chat, ticket or repository | enabling |
| 6 | Approve switching recording on, with baseline, rollback and acceptance (memo §3, step 6), not before the outage backups are gone (§4) | the first evidence |
| 7 | Separately and last: approve any change to the refusal, and for each incident approve the restore and the opening | production restore |

Until row 7, a production restore by the scripts stays refused, no production RPO or RTO is offered, and #365 stays open.
