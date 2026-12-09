/**
 * Transient store for profile details captured during registration that the
 * backend's `POST /auth/register` does not accept (`displayName`, `phoneNumber`).
 * They are applied via `PATCH /users/me` from the preparing screen, then cleared.
 *
 * Ownership policy:
 * - Every pending profile is bound to the `user.id` returned by
 *   `POST /auth/register` (the authoritative identity; no client-side email
 *   equivalence rules). It may only be read back for that same user id via
 *   {@link getPendingProfileFor} / {@link claimPendingProfileFor}.
 * - A payload without an owner (written by a pre-ownership build), or one read
 *   for a different user id, is cleared and never applied.
 *
 * Persistence policy:
 * - `displayName`, the owner id and the `needsPhoneReentry` flag are kept in
 *   `localStorage`, so that a reload, or another tab of this browser, can still
 *   complete the non-sensitive profile field for its owner. The verification
 *   email's link usually opens a new tab, which `sessionStorage` never reaches
 *   (#688). The record expires {@link PENDING_PROFILE_MAX_AGE_MS} after it was
 *   written, and every page load drops an expired record
 *   ({@link prunePendingProfile}), so it does not stay on a browser where
 *   nobody signs in again.
 * - `phoneNumber` is held in module memory only for the current JS realm, tagged
 *   with its owner. It is never written to sessionStorage, localStorage,
 *   IndexedDB, cookies, URLs, or logs. A full page reload, or another tab, drops
 *   the phone; the non-sensitive `needsPhoneReentry` flag remains so the
 *   preparing screen can ask the owner to re-enter the phone from Profile.
 *   Legacy payloads that still contain `phoneNumber` are scrubbed on every
 *   read/write (and set the re-entry flag).
 */
const STORAGE_KEY = 'parkio.pendingProfile';

/**
 * An unclaimed record lives as long as the verification link it waits for:
 * `PARKIO_EMAIL_VERIFICATION_TTL` defaults to 24 hours (auth-service `application.yml`).
 */
export const PENDING_PROFILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Persisted shape — never include phoneNumber. */
interface PersistedPendingProfile {
  ownerUserId?: string;
  displayName?: string;
  /** True when a phone was captured (or scrubbed from legacy storage) but is not in memory. */
  needsPhoneReentry?: boolean;
  /** When the record was written (epoch ms). */
  savedAt?: number;
}

export interface PendingProfileInput {
  displayName?: string;
  /** In-memory only for the current page session; not browser-persisted. */
  phoneNumber?: string;
  /** Non-sensitive hint that phone must be re-entered (e.g. after reload). */
  needsPhoneReentry?: boolean;
}

export interface PendingProfile extends PendingProfileInput {
  /** `user.id` of the account that registered these fields. */
  ownerUserId: string;
}

let memoryPhone: { ownerUserId: string; phoneNumber: string } | undefined;

function sanitizeText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Write only non-sensitive fields; drop any legacy phone key. */
function writePersisted(persisted: PersistedPendingProfile): void {
  try {
    if (!persisted.ownerUserId || (!persisted.displayName && !persisted.needsPhoneReentry)) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const payload: PersistedPendingProfile = { ownerUserId: persisted.ownerUserId };
    if (persisted.displayName) payload.displayName = persisted.displayName;
    if (persisted.needsPhoneReentry) payload.needsPhoneReentry = true;
    payload.savedAt = persisted.savedAt ?? Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Non-fatal: registration still succeeds without the deferred profile save.
  }
}

/** Within the record's lifetime; a missing, malformed or far-off time is not. */
function isCurrent(savedAt: unknown): savedAt is number {
  return (
    typeof savedAt === 'number' &&
    Number.isFinite(savedAt) &&
    Math.abs(Date.now() - savedAt) <= PENDING_PROFILE_MAX_AGE_MS
  );
}

/**
 * Read localStorage, strip legacy phoneNumber (and other unknown keys), and
 * rewrite a clean payload when scrubbing was needed. Ownerless and expired
 * payloads are removed: they cannot be attributed to an account, or have
 * outlived the registration they belong to.
 */
function readAndScrubPersisted(): PersistedPendingProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const ownerUserId = sanitizeText(record.ownerUserId);
    const displayName = sanitizeText(record.displayName);
    const hadLegacyPhone = Object.prototype.hasOwnProperty.call(record, 'phoneNumber');
    const needsPhoneReentry = record.needsPhoneReentry === true || hadLegacyPhone;
    const allowed = new Set(['ownerUserId', 'displayName', 'needsPhoneReentry', 'savedAt']);
    const extraKeys = Object.keys(record).filter((k) => !allowed.has(k));

    if (!ownerUserId || (!displayName && !needsPhoneReentry) || !isCurrent(record.savedAt)) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }

    const clean: PersistedPendingProfile = { ownerUserId, savedAt: record.savedAt };
    if (displayName) clean.displayName = displayName;
    if (needsPhoneReentry) clean.needsPhoneReentry = true;

    if (hadLegacyPhone || extraKeys.length > 0) {
      // Rewrite so phone (and any stray keys) do not remain on disk.
      writePersisted(clean);
    }
    return clean;
  } catch {
    return null;
  }
}

/**
 * Store registration-captured fields for the account identified by
 * `ownerUserId` (the `user.id` from the register response). Replaces any
 * previous pending profile, including an in-memory phone. Without an owner
 * nothing is stored.
 */
export function setPendingProfile(profile: PendingProfileInput, ownerUserId: string): void {
  const owner = sanitizeText(ownerUserId);
  if (!owner) {
    clearPendingProfile();
    return;
  }
  const displayName = sanitizeText(profile.displayName);
  const phoneNumber = sanitizeText(profile.phoneNumber);
  memoryPhone = phoneNumber ? { ownerUserId: owner, phoneNumber } : undefined;
  const needsPhoneReentry = Boolean(phoneNumber) || profile.needsPhoneReentry === true;
  writePersisted({
    ownerUserId: owner,
    displayName,
    needsPhoneReentry: needsPhoneReentry || undefined,
  });
}

/** Current owned pending profile, regardless of which account is signed in. */
export function getPendingProfile(): PendingProfile | null {
  const persisted = readAndScrubPersisted();
  if (!persisted?.ownerUserId) {
    // Nothing attributable on disk; a stray in-memory phone must not survive.
    memoryPhone = undefined;
    return null;
  }
  const phoneNumber =
    memoryPhone?.ownerUserId === persisted.ownerUserId ? memoryPhone.phoneNumber : undefined;
  if (!persisted.displayName && !phoneNumber && !persisted.needsPhoneReentry) {
    return null;
  }
  return {
    ownerUserId: persisted.ownerUserId,
    displayName: persisted.displayName,
    phoneNumber,
    // If phone is still in memory, re-entry is not needed yet.
    ...(Boolean(persisted.needsPhoneReentry) && !phoneNumber
      ? { needsPhoneReentry: true as const }
      : {}),
  };
}

/**
 * Pending profile owned by `userId`. A pending profile owned by any other
 * account is cleared (it can no longer be applied safely in this tab).
 */
export function getPendingProfileFor(userId: string | null | undefined): PendingProfile | null {
  const pending = getPendingProfile();
  if (!pending) return null;
  if (!userId || pending.ownerUserId !== userId) {
    clearPendingProfile();
    return null;
  }
  return pending;
}

/**
 * Atomically take (read and clear) the pending profile owned by `userId`, so a
 * duplicate preparation run cannot apply it a second time.
 */
export function claimPendingProfileFor(userId: string | null | undefined): PendingProfile | null {
  const pending = getPendingProfileFor(userId);
  clearPendingProfile();
  return pending;
}

/**
 * Whether `displayName` is still the name user-service gave the profile when it created it, so a
 * name typed at registration may replace it. The profile answer has no update time, so the name
 * itself is the signal: the e-mail's local part (as user-service derives it), or "Sürücü XXXX" /
 * "Driver XXXX" with the first four hex digits of the account id. Any other name was chosen by the
 * user and is never written over.
 */
export function isDefaultDisplayName(
  displayName: string | null | undefined,
  email: string | null | undefined,
  userId: string,
): boolean {
  const name = displayName?.trim() ?? '';
  if (!name) return true;
  const shortId = userId.replace(/-/g, '').slice(0, 4).toUpperCase();
  if (name === `Sürücü ${shortId}` || name === `Driver ${shortId}`) return true;
  const address = email?.trim() ?? '';
  const at = address.indexOf('@');
  const local = at > 0 ? address.slice(0, at) : address;
  const derived = local.length < 2 ? 'user' : local.slice(0, 50);
  return name === derived;
}

export function hasPendingProfile(profile: PendingProfile | null): profile is PendingProfile {
  return Boolean(
    profile && (profile.displayName || profile.phoneNumber || profile.needsPhoneReentry),
  );
}

export function clearPendingProfile(): void {
  memoryPhone = undefined;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  removeLegacyTabCopy();
}

/**
 * Clears the pending profile of `userId`, whose session ended: its record, and its phone in this
 * tab's memory. Another account's record stays for that account, even when this tab still holds
 * the ended account's phone because another tab replaced the record (#778).
 */
export function clearPendingProfileOf(userId: string): void {
  if (readAndScrubPersisted()?.ownerUserId === userId) {
    clearPendingProfile();
    return;
  }
  if (memoryPhone?.ownerUserId === userId) {
    memoryPhone = undefined;
  }
}

/**
 * Drops an expired, ownerless or malformed record. The web app runs this on every page load
 * (`AuthSession.bootstrap`), so the record ends with its expiry even when nobody signs in on this
 * browser again, for example after the account was verified on another device (#688).
 */
export function prunePendingProfile(): void {
  readAndScrubPersisted();
  removeLegacyTabCopy();
}

/**
 * Builds before #688 kept the record in the tab's sessionStorage, which nothing reads any more.
 * This removal can go once those tabs are gone, a release after #688.
 */
function removeLegacyTabCopy(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Test-only: drop in-memory phone without touching localStorage (reload sim). */
export function resetPendingProfileMemoryForTests(): void {
  memoryPhone = undefined;
}

/** Test-only: whether localStorage or sessionStorage holds a phoneNumber key for this record. */
export function pendingProfileStorageContainsPhoneForTests(): boolean {
  return [localStorage, sessionStorage].some((storage) => {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return (
        parsed != null &&
        typeof parsed === 'object' &&
        Object.prototype.hasOwnProperty.call(parsed, 'phoneNumber')
      );
    } catch {
      return false;
    }
  });
}
