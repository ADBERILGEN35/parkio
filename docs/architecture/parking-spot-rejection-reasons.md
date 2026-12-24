# Parking spot rejection reasons

Ownership model for structured rejection metadata on `parking_spots` and related APIs.

## Fields

| Field | Role |
|---|---|
| `rejection_reason_code` / API `rejection.code` | **Canonical product/business reason.** Machine-readable, provider-agnostic. |
| `rejection_source` / API `rejection.source` | **Actor/source of the decision:** `AI_POLICY`, `MODERATOR`, `SYSTEM_MIGRATION`. |
| Provider / vision reason (`reason_code:…` findings) | **Technical AI evidence only.** Mapped explicitly into a product code before persistence. Never a product API contract. |
| `rejection_reason_text` / API `rejection.message` | **Audit snapshot:** the Turkish catalog text of the code at the time of the rejection, also when a moderator rejected. Not the canonical localization authority for known codes. |
| Frontend i18n `parking:rejection.codes.*` | **Canonical UI copy** for known product reason codes. |
| API `rejection.moderatorNote` | `null`: no moderator's words reach parking-service, see [The moderator's note](#the-moderators-note). The field stays for the clients that read it. |

## Product vs provider reasons

`ModerationDecisionPolicy.mapRejectionReasonCode` maps provider/vision codes to product codes, for example:

- `UNRELATED_SUBJECT` → `CLEARLY_UNRELATED_CONTENT`
- `SCREENSHOT_OR_SYNTHETIC` → `SCREENSHOT_OR_DOCUMENT`
- unknown provider code → controlled fallback (`CLEARLY_UNRELATED_CONTENT`), never arbitrary propagation

Parking domain and frontend reason catalogs must not depend on Gemini-specific naming.
Raw provider payloads / prompts must not be shown to end users.

## `LEGACY_POLICY_RESET`

System migration classification (`source=SYSTEM_MIGRATION`), **not** an AI image-quality judgment.
Domain status remains `REJECTED`; UI uses a distinct display status and section title
(“Sistem politika geçişi”) so migration rows cannot be read as AI rejections.

## UI resolution order

1. Known `code` → localized i18n message
2. Else non-blank server `message` → fallback
3. Else generic `rejection.codes.UNKNOWN`

## The moderator's note

What staff type with a decision is for staff. moderation-service keeps it (`moderation_decisions.note`,
`moderation_cases.resolution_note`, for an appeal `appeals.resolution_note`) and returns it only to staff:
with the case (`GET /moderation/cases`, `GET /moderation/cases/{id}`) and with the appeal
(`GET /moderation/appeals`).

The person concerned never gets it, because it may hold internal words:

- `ParkingSpotRejectedByModerator` and `ParkingSpotRejectionApplied` carry no note
  ([event-contracts.md](event-contracts.md)), so parking-service stores the catalog text for a moderator's
  rejection.
- `GET /moderation/cases/me` gives the owner the reason of the case, the decision and the appeal's state
  without it.

The forms in which staff type the note should say who reads it. Telling the owner more than the reason of the
case needs a text of its own that staff know the owner will read, not this note.
