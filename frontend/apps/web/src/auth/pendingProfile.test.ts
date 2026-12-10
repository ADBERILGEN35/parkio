import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PENDING_PROFILE_MAX_AGE_MS,
  claimPendingProfileFor,
  clearPendingProfile,
  clearPendingProfileOf,
  getPendingProfile,
  getPendingProfileFor,
  hasPendingProfile,
  isDefaultDisplayName,
  setPendingProfile,
} from './pendingProfile';

const STORAGE_KEY = 'parkio.pendingProfile';
const OWNER = '1a1a1a1a-0000-4000-8000-00000000000a';
const OTHER = '2b2b2b2b-0000-4000-8000-00000000000b';

afterEach(() => {
  clearPendingProfile();
});

describe('pendingProfile', () => {
  it('keeps the owner, the name and the write time in localStorage, nothing else', () => {
    setPendingProfile({ displayName: '  Ada  ' }, OWNER);

    expect(getPendingProfile()).toEqual({ ownerUserId: OWNER, displayName: 'Ada' });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      savedAt: expect.any(Number),
    });
  });

  // D-D5: registration no longer asks for a phone number; a record from before keeps only the name.
  it('scrubs the phone number and its re-entry flag from a record an older build wrote', () => {
    const savedAt = Date.now();
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ownerUserId: OWNER,
        displayName: 'Legacy',
        phoneNumber: '5559998888',
        needsPhoneReentry: true,
        savedAt,
      }),
    );

    expect(getPendingProfile()).toEqual({ ownerUserId: OWNER, displayName: 'Legacy' });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Legacy',
      savedAt,
    });
  });

  it.each([
    ['a phone number', { phoneNumber: '555' }],
    ['the phone re-entry flag', { needsPhoneReentry: true }],
  ])('drops a record an older build wrote with %s but no name', (_what, legacy) => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ownerUserId: OWNER, ...legacy, savedAt: Date.now() }),
    );

    expect(getPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('removes ownerless legacy payloads instead of attributing them to anyone', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ displayName: 'Legacy', phoneNumber: '5559998888' }),
    );
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ displayName: 'Legacy' }));
    expect(getPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('removes malformed and empty payloads safely', () => {
    localStorage.setItem(STORAGE_KEY, '{not-json');
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ownerUserId: 42, displayName: 'X' }));
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ownerUserId: OWNER, displayName: '   ', savedAt: Date.now() }),
    );
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify([]));
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('removes an owned record without a usable write time', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ownerUserId: OWNER, displayName: 'Ada' }));
    expect(getPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ownerUserId: OWNER, displayName: 'Ada', savedAt: 'yesterday' }),
    );
    expect(getPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('stores nothing when the registration identity is missing', () => {
    setPendingProfile({ displayName: 'Ada' }, '  ');
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('stores nothing without a name, and drops the record it replaces', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    setPendingProfile({ displayName: '  ' }, OTHER);
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('clears the stored record', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    clearPendingProfile();
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('hasPendingProfile is true for a stored name only', () => {
    expect(hasPendingProfile(getPendingProfile())).toBe(false);
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    expect(hasPendingProfile(getPendingProfile())).toBe(true);
  });

  it('setPendingProfile overwrites a previous record, leaving no phone number in storage', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ displayName: 'Old', phoneNumber: '111' }),
    );
    setPendingProfile({ displayName: 'New' }, OWNER);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'New',
      savedAt: expect.any(Number),
    });
  });

  it('getPendingProfileFor returns the owner\'s profile and discards it for another account', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    expect(getPendingProfileFor(OWNER)?.displayName).toBe('Ada');

    expect(getPendingProfileFor(OTHER)).toBeNull();
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    // The discarded name cannot resurface for the original owner either.
    expect(getPendingProfileFor(OWNER)).toBeNull();
  });

  it('getPendingProfileFor discards pending data when no identity is known', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    expect(getPendingProfileFor(null)).toBeNull();
    expect(getPendingProfile()).toBeNull();
  });

  it('claimPendingProfileFor hands the profile out exactly once', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    expect(claimPendingProfileFor(OWNER)).toEqual({ ownerUserId: OWNER, displayName: 'Ada' });
    expect(claimPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  // #688: the verification email's link usually opens another tab, which starts with an empty
  // sessionStorage. The name must reach it.
  it('keeps the display name for its owner in another tab of this browser', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    sessionStorage.clear();

    expect(getPendingProfileFor(OWNER)).toEqual({ ownerUserId: OWNER, displayName: 'Ada' });
  });

  it('drops an unclaimed record a day after registration', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-30T10:00:00Z'));
      setPendingProfile({ displayName: 'Ada' }, OWNER);

      vi.setSystemTime(new Date('2026-11-30T10:00:00Z').getTime() + PENDING_PROFILE_MAX_AGE_MS);
      expect(getPendingProfileFor(OWNER)?.displayName).toBe('Ada');

      vi.setSystemTime(new Date('2026-11-30T10:00:00Z').getTime() + PENDING_PROFILE_MAX_AGE_MS + 1);
      expect(getPendingProfileFor(OWNER)).toBeNull();
      expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('clearPendingProfileOf', () => {
  it('clears the record of the account whose session ended', () => {
    setPendingProfile({ displayName: 'Driver A' }, OWNER);

    clearPendingProfileOf(OWNER);

    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps another account's record", () => {
    setPendingProfile({ displayName: 'Driver B' }, OTHER);

    clearPendingProfileOf(OWNER);

    expect(getPendingProfile()).toEqual({ ownerUserId: OTHER, displayName: 'Driver B' });
  });
});

describe('isDefaultDisplayName', () => {
  it('accepts the names user-service gives a new profile', () => {
    expect(isDefaultDisplayName('wa-pp1', 'wa-pp1@example.test', OWNER)).toBe(true);
    expect(isDefaultDisplayName('Sürücü 1A1A', 'x@example.test', OWNER)).toBe(true);
    expect(isDefaultDisplayName('Driver 1A1A', 'x@example.test', OWNER)).toBe(true);
    expect(isDefaultDisplayName('user', 'a@example.test', OWNER)).toBe(true);
    expect(isDefaultDisplayName(null, 'x@example.test', OWNER)).toBe(true);
  });

  it('refuses a name the user chose', () => {
    expect(isDefaultDisplayName('Sonradan Degisen', 'wa-pp1@example.test', OWNER)).toBe(false);
    expect(isDefaultDisplayName('Driver 2B2B', 'x@example.test', OWNER)).toBe(false);
    expect(isDefaultDisplayName('WA-PP1', 'wa-pp1@example.test', OWNER)).toBe(false);
  });
});
