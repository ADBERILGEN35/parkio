# Production recovery coverage: design (N-02 / F-27 / #365)

**Status:** design. It enables nothing, provisions nothing and changes no code. `verifiedCoverage` stays
`false`, and production restore stays refused (`scripts/lib/restore-safe-preflight.sh`,
`parkio_restore_refuse_unverified_production`, exit 3).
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
2. the evidence is **fresh**: it reaches the moment the primary was lost or stopped (§3);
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
| **A. The auth database can still be read** (corruption elsewhere, a bad migration, a planned move) | Stop writes, publish a final checkpoint, export. The checkpoint holds every tombstone committed before the stop | Fresh: the tail is empty |
| **B. The primary is gone** | Coverage up to the last signed time, and every record after it. A request that was committed but not yet recorded cannot be seen | `BLOCKED`, with the tail stated as an interval. Nothing in the software may turn this into a pass |

To make A provable and B's interval short and honest:

1. **Checkpoints sign `coveredThrough`.** The capture already reads it from the database clock while it holds the
   lock (`JdbcErasureLedgerCapture`), and today it is only logged. Signing it changes the evidence format in Java
   and Python, with new fixtures. **Do this before the first production object exists**: there is nothing to migrate
   now, and the objects cannot be rewritten later.
2. **One checkpoint a day, plus three on demand:** when recording is first enabled, after any period in which it was
   off, and as the last step of situation A. The daily one runs inside auth-service, off by default. It is what
   shows that recording was alive in a quiet week. This choice costs one short lock on the tombstone table a day
   (bounded by the 12 s and 20 s timeouts) and one more locked copy of the erased ids (D1, question 2).
3. **A freshness limit of 26 hours** between the last `coveredThrough` and the time of loss: one day plus room for a
   late run. Older evidence is refused as `P-STALE` in both situations. An alert fires in normal operation when the
   last checkpoint is older than that, so the limit is not discovered during a disaster.
4. **The caller states the time of loss, and the verdict repeats it.** Naming an earlier time to get a pass is
   forbidden by the contract (§2, rule 2). The verifier refuses a time of loss before the newest signed time in the
   evidence.
5. **The person who asked is told.** The public status stays `IN_PROGRESS` (D3.6, S2), and one additive field says
   whether the request is recorded off the host. Existing clients ignore it. The tail of situation B then holds only
   requests whose owner was never told they were safe.

Situation B stays closed even when all five are in place. Whether such a copy may ever be opened, for example after
telling every user to repeat a deletion request made in the stated interval, is a question for counsel. It belongs
next to question 10 of the memo.

## 4. Keys, bucket and lock

| Item | Choice | Why |
|---|---|---|
| Custody (D2) | **K1**: the recorded custodian; one trust document mounted read-only into the auth-service container; a sealed offline copy outside Google Cloud | Works with today's code. K2 needs new code and still leaves auth-service dependent on the file at startup. Without the offline copy, losing the host and the workstation makes all evidence unreadable for good |
| Rotation | Once a year and on compromise, by the custody procedure. Old keys get `notAfter`, never `retired`, unless compromised | A retired key turns its whole period into an unknown tail |
| Verifier copy | The recovery operator takes the trust document from the offline copy, never from the restored host | The restored copy must not vouch for itself |
| Project (D3.3) | **P1**: a project of its own | Production administrators cannot change the bucket, and its lien stays out of production |
| Region (D3.4) | **G1**: europe-west1, with the offsite backups | A backup and its evidence are available together, and neither is lost with europe-west4 |
| Bucket (D3.5) | As in the memo; COMPLIANCE mode (owner decision B2) | Accepted by #483 |
| Lock period (D1) | **Engineering proposal: 90 days.** The longest restorable copy is 42 days (35 days lifecycle and 7 days soft delete, [backup-runbook.md](backup-runbook.md)); with 30 days to investigate that is 72 | Not to be set before counsel answers: a lock under COMPLIANCE cannot be shortened. Raise it **before** any longer backup retention |
| Lost response to a checkpoint (finding 3) | **F3b**: leave it; it converges through a new sequence | One checkpoint a day makes the extra objects negligible |
| Writer's delete permission (finding 4) | **F4a**, with **F4c** (audit log on the bucket) | The lock protects the objects; the log shows an attempt |

**If counsel says the evidence may not be kept without end** (D1, question 5), the change is this. A verifier
accepts a chain that starts at a trusted checkpoint, so that older objects can go after their lock ends. A
checkpoint leaves out tombstones older than the longest restorable copy plus the margin, because no copy can bring
those accounts back. That also needs a rule for the live tombstone tables, which have no expiry either. It is not
part of this design, because it weakens the simplest property of the chain and nobody has asked for it yet.

## 5. The gate, in order

Nothing on the production path may decrypt, apply or open before every earlier step has passed. Every refusal exits
non-zero and leaves no partial state.

| # | Step | Refuses | Today |
|---|---|---|---|
| 1 | The capability is switched on for this run, with the owner's written approval of this incident | P-DEFAULT-OFF | Adapter flag exists (`production-recovery-evidence.sh`); approval is new |
| 2 | Bundle, trust document, time of loss and expected database identity are present | P-MISS, P-KEY-CUSTODY | Built, except the time of loss |
| 3 | Signatures, key windows, database identity and object names verify | P-CORR, P-KEY-CUSTODY | Built |
| 4 | Sequences complete to the frontier; backup anchored | P-INCOMPLETE | Built; the anchor needs the restored auth database, so it runs again after step 6 and before step 7 |
| 5 | Last signed time within 26 hours of the loss; situation A or B decided | P-STALE | **New** (§3) |
| 6 | Decrypt and restore into a **closed** system: no user traffic, schedulers, relays, mail or push | a target that is not closed | Isolated target only; a closed production start is not supported ([runbook](disaster-recovery-runbook.md), Disk snapshot restore) |
| 7 | Replay: auth and all eight participants acknowledge every user for this attempt, dataset and set | an incomplete or foreign verdict | Built for the isolated path |
| 8 | Exposure: the owner approves opening in writing, after reading the verdict and its interval | P-EXPOSURE | The gate file records `OPEN` and starts nothing. The approval stays with a person |

- A backup's own list, a manifest time or merged ids never count as coverage (P-LEDGER-ONLY). This stays refused.
- **Enabling recording is not enabling restore.** Steps 1 to 8 become reachable only by a later change of the refusal
  in `restore-safe-preflight.sh`, with its own review and its own owner approval, after a burn-in period.
- Each new refusal comes with a test that runs the real script end to end against stubs, red first
  (`scripts/test-production-recovery-evidence.sh` is the pattern). The existing refusal tests stay unchanged.

## 6. Order of work

Everything is off by default, and each row is its own pull request.

| # | Change | Needs first |
|---|---|---|
| 1 | Signed `coveredThrough` in the checkpoint format, both languages and fixtures | the owner's go for §3 |
| 2 | Daily and on-demand checkpoint caller, with a metric and an alert on its age | 1 |
| 3 | The additive "recorded" field of the deletion status | nothing |
| 4 | Read-only bucket exporter with its own identity | 1 |
| 5 | Freshness check and stated time of loss in the verifier and the adapter (P-STALE) | 1 |
| 6 | Flags, six store inputs and the trust-file mount in the compose overlay, env examples and preflight | nothing; still off |
| 7 | Measure a full listing page and bound the fallback read (memo, D4) | a real test bucket |
| 8 | Provision, enable recording, first checkpoint, read-only verification of the chain, burn-in | 1 to 7 and every row of §7 except the last |
| 9 | Closed start of a restored production system | counsel, question 10 |
| 10 | The production gate of §5 in the restore scripts | 8, 9 and a separate approval |

Rollback of row 8 is to turn the flags off. Erasures then complete without a record, so evidence has a hole until
recording is on again **and** a new checkpoint is published. Objects already written stay locked.

## 7. What only the owner can do

| # | Step | Blocks |
|---|---|---|
| 1 | Take the memo's D1 questions, and situation B of §3, to counsel, and record the answers on #365 | the lock period and any real evidence |
| 2 | Confirm or change the choices of §3 and §4 | the code in §6 |
| 3 | Create the evidence project and the bucket. The object lock cannot be undone; confirm cost and lien first | enabling |
| 4 | Generate the production key, write the trust document and store the sealed offline copy. The key goes into no chat, ticket or repository | enabling |
| 5 | Approve switching recording on, with baseline, rollback and acceptance (memo §3, step 6) | the first evidence |
| 6 | Separately and last: approve any change to the refusal, and for each incident approve the restore and the opening | production restore |

Until row 6, a production restore stays refused, no production RPO or RTO is offered, and #365 stays open.
