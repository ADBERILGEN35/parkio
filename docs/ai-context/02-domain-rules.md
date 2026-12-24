# 02 — Domain Rules

The business rules of Parkio as the services implement them today. Where this page and
the code differ, the code is what people get: correct the wrong one, and ask first when
that is a decision about the product. Values marked _(tunable)_ are settings or rows of a
rules table — keep them there, not hardcoded in `domain` logic.

## Parking spot statuses

The states of a spot (`ParkingSpotStatus` in parking-service). How it moves through them, with
every time limit, is in the
[spot moderation lifecycle runbook](../operations/spot-moderation-lifecycle-runbook.md#states).

| Status          | Meaning                                                        |
|-----------------|----------------------------------------------------------------|
| `PENDING_VALIDATION` | Submitted; waiting for the automatic photo check. Not visible, no lifetime yet. |
| `PENDING_REVIEW` | The check could not decide; waiting for a human moderator. Not visible, no lifetime yet. |
| `ACTIVE`        | Published.                                                     |
| `VERIFIED`      | Published, and another driver has confirmed that it is free.   |
| `SUSPICIOUS`    | Published, and doubted. One report keeps it listed, reports of two drivers hide it (see below). |
| `FILLED`        | Taken: a driver claimed it, or two drivers reported it as taken. |
| `EXPIRED`       | Validity window elapsed without claim, the owner withdrew the spot (end reason `WITHDRAWN_BY_OWNER`), or the owner's account was erased while the spot was published (history reason `OWNER_ERASED`). |
| `REJECTED`      | Refused by the automatic photo check or by a moderator.        |
| `REVIEW_FAILED` | Terminal: no verdict before `max-publishable-age`, the AI-gate retries ran out, or the owner's account was erased while the spot waited on moderation (history reason `OWNER_ERASED`). Never published; not a penalty. |

The first two are waiting steps, the next three are published, and the last four are final. One
exception: a driver who takes back a claim within 5 minutes _(tunable)_ opens the spot again
while its lifetime has not ended. The server has no draft: until it is sent, the form stays in
the browser or on the phone. When an account is suspended, its open spots end: a published one
as `EXPIRED`, a waiting one as `REVIEW_FAILED`. A withdrawn spot has no status of its own, because
installed apps cannot show a status they do not know: it is `EXPIRED`, with an end reason.

## Parking validity duration

A spot is only useful while likely still empty.

- The lifetime starts when the spot is **published**, not when it is sent: 10 minutes
  _(tunable, `PARKIO_SPOT_ACTIVE_DURATION`)_, the same for every parking context.
- A driver who confirms it as available moves the end to at least 15 minutes from then; from
  the second confirmation on, to at least 20 minutes.
- At the end the spot becomes `EXPIRED` and leaves the search results. A claim after that is
  refused.

## Vehicle types (vehicle fit)

Two vocabularies describe vehicles, and they stay separate (#811; unifying them would
need migrations in three services):

- **The user's vehicle** (user-service `VehicleType`, the profile's "Vehicle type"):
  `MOTORCYCLE`, `SMALL_CAR`, `SEDAN`, `SUV`, `VAN`, `TRUCK`.
- **A spot's fit** (parking-service `VehicleType`, the share form's "Suitable vehicle
  types"; ai-validation-service keeps the same values): `SEDAN`, `HATCHBACK`, `SUV`, `VAN`,
  `MOTORCYCLE`, `ANY`. The sharer selects every size that fits; `ANY` means no size
  restriction.

A spot fits a user's vehicle when it is marked `ANY`, or when it lists the spot size
that the vehicle maps to:

| User's vehicle | Spot sizes that fit | Why |
|---|---|---|
| `MOTORCYCLE` | `MOTORCYCLE`, `ANY` | Same class in both lists. |
| `SMALL_CAR` | `HATCHBACK`, `ANY` | The profile names the hatchback class "small car"; the share form names it by body type. |
| `SEDAN` | `SEDAN`, `ANY` | Same class in both lists. |
| `SUV` | `SUV`, `ANY` | Same class in both lists. |
| `VAN` | `VAN`, `ANY` | Same class in both lists. |
| `TRUCK` | `ANY` only | The share form has no truck size, so only a spot with no size restriction fits a truck. |

- A larger size does not imply a smaller one: a spot fits the sizes its sharer listed.
  The share form asks for every size that fits, on web and on mobile.
- Every spot size except `ANY` belongs to exactly one user vehicle, so the forms can
  name each option's counterpart in the other list, and the profile warns a truck owner
  that only `ANY` spots fit. The wording lives in the
  [glossary](../../frontend/apps/web/src/i18n/TERMINOLOGY.md#vehicle-types).
- A spot reads as "all vehicles" only when it is marked `ANY`, because a truck fits no
  listed size. A spot that lists sizes shows them: spot details name every one; compact
  views such as mobile cards and the map sheet show two and "+N".
- `SPOT_VEHICLE_TYPES_FOR_VEHICLE` and `spotFitsVehicle` in
  `frontend/packages/types/src/vehicle-fit.ts`, with its tests, are the frontend's single
  copy of this mapping. Its only consumer today is the web app's "Fits your …" badge.
- No backend service compares the two enums yet. parking-service's exposure engine has an
  unused vehicle-match slot (`ExposureVehicleMatch` in `ExposureEngine`, always
  `NOT_REQUESTED` today). Any backend matching must follow this table and keep its own
  copy of it, since services share no domain module
  ([01-architecture-rules.md](01-architecture-rules.md)).

## Parking context

Where the spot is:

`STREET_PARKING`, `OPEN_PARKING_LOT`, `INDOOR_PARKING`, `MALL_PARKING`,
`RESIDENTIAL_AREA`, `OFFICE_AREA`, `UNKNOWN`.

## Legal status & violation-risk reasons

**Legal status**, chosen by the sharer: `LEGAL`, `UNCERTAIN`, `ILLEGAL_OR_RISKY`.

**Violation-risk reasons** (zero or more):
`NO_PARKING_SIGN`, `GARAGE_ENTRANCE`, `BUS_STOP`, `PEDESTRIAN_CROSSING`,
`FIRE_HYDRANT`, `SIDEWALK`, `TRAFFIC_FLOW_BLOCKING`, `PRIVATE_PROPERTY`, `OTHER`.

A spot that its sharer calls `ILLEGAL_OR_RISKY` is refused when it is sent
(`422 ILLEGAL_SPOT_REJECTED`).

A community `ILLEGAL_OR_RISKY` verification is an unconfirmed signal: it lowers
confidence and moves the spot to `SUSPICIOUS`, but does not reject the spot or
penalize its owner. `REJECTED` and the associated penalty require an
authoritative moderator action.

One negative community report does not remove a spot. One `FILLED` or one
`ILLEGAL_OR_RISKY` report makes the spot `SUSPICIOUS`; it stays listed, viewable
and claimable with `communityWarning` `MAYBE_TAKEN` (`FILLED`) or `REPORTED_RISKY`
(`ILLEGAL_OR_RISKY`). One `WRONG_VEHICLE_SIZE` or `INVALID` report only lowers
confidence: the spot keeps its status and shows no warning. Another driver's
`AVAILABLE` confirms a warned spot again (`VERIFIED`, no warning). Negative
signals from two different drivers hide it from everyone but its owner and
moderators; two `FILLED` reports end it as `FILLED`. The kill switch
`parkio.parking.verification.single-report-hides` (default `false`) restores the
visibility rule that one report hides a `SUSPICIOUS` spot; it does not restore the
old verify answers (a hidden spot answers `SPOT_NOT_FOUND` to every report). A spot
that is hidden from a caller,
was never public or was withdrawn answers `SPOT_NOT_FOUND` on detail, photo, verify and claim,
like an unknown id; a spot that was public and has ended otherwise keeps `SPOT_NOT_CLAIMABLE`,
`SPOT_EXPIRED` or `SPOT_NOT_VERIFIABLE`. The driver who claimed a spot can still
open it, as taken, with their parking record.

Leaving within 5 minutes of a claim gives the spot back, whether the driver cancels
the parking record or completes it: the spot is listed again and the rewards of the
claim are reversed. The same driver cannot claim that spot again. An account claims
at most 6 spots in any 60 minutes and 20 in any 24 hours, counted whatever became of
them (`parkio.parking.claim.*`, owner decision 2026-12-24).

The owner can withdraw a spot of their own while it waits for its review or is published and
nobody has taken it (`POST /parking/spots/{id}/withdraw`, owner decision 2026-12-24). From then
on only its owner and moderators see it and its photo, and a review that finishes later does not
publish it. Points already given stay, nobody is told, and the photo stays used: sharing the place
again needs a new one. A claim and a withdrawal at the same moment wait for each other, so exactly
one of them succeeds.

Who pays for a rejected spot (owner decision D-B2, 2026-12-10, refined the same day): the
owner pays the documented penalty when a **human moderator rejects, through a case, a spot
that was published** (visible to other users at some point), whatever opened the case (a
report, a community signal or the automatic check); parking-service reports `wasPublished`
on the applied rejection and gamification charges only then;
moderation-service names the owner from its own `spot_owners` copy and stores it on the
case either way (the owner may appeal the decision). A spot rejected before it was ever
published, an automatic rejection, a rejection in the pre-publication review queue, an
expiry, a "filled" outcome and a failed review cost nothing.

## Scoring

All scoring lives in **`gamification-service`**. Other services emit events; they
never compute another service's scores. The numbers are rows of its tables
`reward_rules`, `penalty_rules`, `trust_rules` and `level_rules`; its
[README](../../services/gamification-service/README.md) says when each one applies.

### Points _(tunable)_
- A shared spot is published: `+5` for its owner.
- Another driver confirms it as available: `+20` for the owner, `+5` for that driver.
- Another driver claims it: `+30` for the owner, `+10` for that driver. A claim that is taken
  back reverses both.
- A moderator rejects a published spot: `-25` for its owner (see "Who pays" above).
- An administrator's `DEDUCT_POINTS`: `-25`, or `-15` for spam.
- The total never goes below zero.

### Level
- Follows from the total of points: level 1 from 0, 2 from 100, 3 from 300, 4 from 700, 5 from
  1500 _(tunable)_. It goes down again when the points do.
- Each level has a search radius, a number of results, a number of views a day and two priorities.
  The apps show them as benefits; no service enforces them today.

### Trust Score
- Range `0–100`, starts at 100. A spot confirmed as available gives its owner `+2`, a claimed one
  `+1`, a rejection by a moderator takes `10`, an administrator's `REDUCE_TRUST` takes `15`
  _(tunable)_.
- user-service keeps a copy with a band for the profile. Nothing is allowed or refused because of
  the score today.

### Contribution Score
- Was planned as the recent value of a contributor, falling with time. It is not computed: the
  event `ContributionScoreUpdated` is no longer sent, and the table `contribution_snapshots`
  only keeps older rows.

## Ranking criteria

The public ranking orders people by their total of points; equal totals by who reached them
first, then by id. Suspended accounts are left out, and nobody sees another person's account id.

## Moderation & penalties

- Users can **report** a spot, with one of these reasons: `FAKE_PHOTO`, `DUPLICATE_PHOTO`,
  `OLD_PHOTO`, `WRONG_LOCATION`, `NOT_A_PARKING_SPOT`, `ILLEGAL_OR_RISKY`,
  `WRONG_VEHICLE_SIZE`, `PRIVATE_PROPERTY`, `SPAM_BEHAVIOR`, `ABUSE_REPORT`.
- Outcomes of a case (`ModerationAction`): `APPROVE` (dismisses it) and `REJECT` for a moderator;
  `REDUCE_TRUST`, `DEDUCT_POINTS`, `SUSPEND_USER` and `RESTORE_USER` for an administrator.
- There is no automatic escalation, no temporary upload limit and no ban: each penalty is one
  person's decision.
- Moderation actions emit events consumed by `gamification`, `user`, and
  `notification` services.
- Appeals (owner decisions D-A3 to D-A6, 2026-12-10): a decision is appealable by the
  person it costs: a suspension, points deduction or trust reduction on a case about the
  account (admin-panel suspensions included, recorded as cases), or a moderator's rejection
  of a spot by the spot's recorded owner (stored `MARK_RISKY` decisions count as
  rejections). One appeal per decision, within `parkio.moderation.appeal.window` (default
  30 days) from the decision. An accepted appeal gives back, once, what the decision cost
  (`ModerationDecisionReversed`: points and trust actually taken, trust capped at 100) and
  lifts a suspension only while it is still the account's current one; the spot is not
  restored.
- `MARK_RISKY` is retired like `MARK_FILLED`: refused for new decisions; stored decisions
  still load, are listed and stay appealable.
- A report case about a spot that ended while published (expired, filled, claimed) stays
  open and decidable, and shows that the spot has ended (D-B6).
- A case about a spot decides about the spot; what a rejection costs its owner is fixed (D-B2,
  above). To suspend that account, or to take more points or trust from it, an **administrator**
  opens a case about the account, from the spot's case or review and with a reason; every such
  step is recorded. The staff's answers about the spot never say whose account it is: only the
  new case names it (PG-18, 2026-12-24).

### Spot review deadline

- A submitted spot is published only while its report is fresh: until
  `max-publishable-age` _(tunable, default 30m from submission)_.
- A spot still waiting on the AI gate or on human review at that age ends in the
  terminal `REVIEW_FAILED` state with reason `STALE_BEFORE_PUBLICATION`, the same
  outcome as an approval that arrives after that age. Exceeding the human review SLA
  _(tunable, default 15m)_ only records a breach (owner decision 2026-12-02, #807).
- `REVIEW_FAILED` is the platform's failure, not a penalty: no points or Trust Score
  are lost, and the owner sees why and may share the spot again.

## Automatic photo check (owner decisions 2026-12-10, D-B4, and 2026-12-12)

- `ai-validation-service` checks each shared photo. A photo in which it sees a parking
  place is **published without a person**, also when the legality is unclear, or at night
  as long as a free space is visible.
- It **may refuse** a photo only when it is clearly not a parking scene or unusable,
  at confidence 0.95 or more _(tunable, `parkio.ai.vision.decision.*`)_.
- A clearly restricted place, a dark or blurry photo without a visible free space, and a
  photo it cannot judge go to a **person** (moderation review). Nobody reviewing
  within 30 minutes ends the spot as `REVIEW_FAILED` (see above).
- An automatic refusal is **never a sanction**: no points, no Trust Score change,
  nothing recorded against the user; the owner is told to share again with a new
  photo.
- The photo of a refused spot stays **single-use**, like every shared photo.
- The check never bans or suspends anyone; account actions belong to moderators.
