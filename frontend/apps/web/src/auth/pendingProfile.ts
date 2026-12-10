/**
 * Transient store for the display name typed at registration. Registration sends the name along
 * (D-D5, `displayName` in `POST /auth/register`), and user-service creates the profile with it. An
 * auth-service older than that ignores the field, so the name is also kept here and applied via
 * `PATCH /users/me` from the preparing screen, then cleared; the screen only writes it over the
 * default name user-service gives a profile ({@link isDefaultDisplayName}), so a name the server
 * already took is never sent twice.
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
 * - `displayName` and the owner id are kept in `localStorage`, so that a reload,
 *   or another tab of this browser, can still complete the profile field for its
 *   owner. The verification email's link usually opens a new tab, which
 *   `sessionStorage` never reaches (#688). The record expires
 *   {@link PENDING_PROFILE_MAX_AGE_MS} after it was written, and every page load
 *   drops an expired record ({@link prunePendingProfile}), so it does not stay on
 *   a browser where nobody signs in again.
 * - Registration no longer asks for a phone number (D-D5). Records written by
 *   builds that did may still hold `phoneNumber` or `needsPhoneReentry`: every
 *   read rewrites the record without them.
 */
const STORAGE_KEY = 'parkio.pendingProfile';

/**
 * An unclaimed record lives as long as the verification link it waits for:
 * `PARKIO_EMAIL_VERIFICATION_TTL` defaults to 24 hours (auth-service `application.yml`).
 */
export const PENDING_PROFILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Persisted shape. */
interface PersistedPendingProfile {
  ownerUserId?: string;
  displayName?: string;
  /** When the record was written (epoch ms). */
  savedAt?: number;
}

export interface PendingProfileInput {
  displayName?: string;
}

export interface PendingProfile {
  /** `user.id` of the account that registered the name. */
  ownerUserId: string;
  displayName: string;
}

function sanitizeText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Write the owner, the name and the write time, nothing else. */
function writePersisted(persisted: PersistedPendingProfile): void {
  try {
    if (!persisted.ownerUserId || !persisted.displayName) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    const payload: PersistedPendingProfile = {
      ownerUserId: persisted.ownerUserId,
      displayName: persisted.displayName,
      savedAt: persisted.savedAt ?? Date.now(),
    };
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
 * Read localStorage, strip the phone keys of older builds (and other unknown keys), and
 * rewrite a clean payload when scrubbing was needed. Ownerless, nameless and expired
 * payloads are removed: they cannot be attributed to an account, hold nothing to apply,
 * or have outlived the registration they belong to.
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
    const allowed = new Set(['ownerUserId', 'displayName', 'savedAt']);
    const extraKeys = Object.keys(record).filter((k) => !allowed.has(k));

    if (!ownerUserId || !displayName || !isCurrent(record.savedAt)) {
      localStorage.removeItem(STORAGE_KEY);
      return null;
    }

    const clean: PersistedPendingProfile = { ownerUserId, displayName, savedAt: record.savedAt };
    if (extraKeys.length > 0) {
      // Rewrite so a phone number (and any stray keys) do not remain on disk.
      writePersisted(clean);
    }
    return clean;
  } catch {
    return null;
  }
}

/**
 * Store the name typed at registration for the account identified by
 * `ownerUserId` (the `user.id` from the register response). Replaces any
 * previous pending profile. Without an owner or a name nothing is stored.
 */
export function setPendingProfile(profile: PendingProfileInput, ownerUserId: string): void {
  const owner = sanitizeText(ownerUserId);
  if (!owner) {
    clearPendingProfile();
    return;
  }
  writePersisted({ ownerUserId: owner, displayName: sanitizeText(profile.displayName) });
}

/** Current owned pending profile, regardless of which account is signed in. */
export function getPendingProfile(): PendingProfile | null {
  const persisted = readAndScrubPersisted();
  if (!persisted?.ownerUserId || !persisted.displayName) return null;
  return { ownerUserId: persisted.ownerUserId, displayName: persisted.displayName };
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
 * user, or taken from the registration, and is never written over.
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
  return Boolean(profile?.displayName);
}

export function clearPendingProfile(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  removeLegacyTabCopy();
}

/**
 * Clears the pending profile of `userId`, whose session ended. Another account's record stays for
 * that account (#778).
 */
export function clearPendingProfileOf(userId: string): void {
  if (readAndScrubPersisted()?.ownerUserId === userId) {
    clearPendingProfile();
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
