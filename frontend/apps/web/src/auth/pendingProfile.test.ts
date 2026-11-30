import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PENDING_PROFILE_MAX_AGE_MS,
  claimPendingProfileFor,
  clearPendingProfile,
  getPendingProfile,
  getPendingProfileFor,
  hasPendingProfile,
  pendingProfileStorageContainsPhoneForTests,
  resetPendingProfileMemoryForTests,
  setPendingProfile,
} from './pendingProfile';

const STORAGE_KEY = 'parkio.pendingProfile';
const OWNER = '1a1a1a1a-0000-4000-8000-00000000000a';
const OTHER = '2b2b2b2b-0000-4000-8000-00000000000b';

afterEach(() => {
  clearPendingProfile();
});

describe('pendingProfile', () => {
  it('keeps phoneNumber in memory but never in localStorage', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);

    expect(getPendingProfile()).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      phoneNumber: '5551234567',
    });
    expect(pendingProfileStorageContainsPhoneForTests()).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      needsPhoneReentry: true,
      savedAt: expect.any(Number),
    });
  });

  it('persists displayName alone across a simulated reload and marks phone re-entry', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    // Full page reload: module memory is gone; localStorage remains.
    resetPendingProfileMemoryForTests();

    expect(getPendingProfile()).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      phoneNumber: undefined,
      needsPhoneReentry: true,
    });
    expect(pendingProfileStorageContainsPhoneForTests()).toBe(false);
  });

  it('scrubs a legacy phoneNumber from an owned payload and requests re-entry', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ownerUserId: OWNER,
        displayName: 'Legacy',
        phoneNumber: '5559998888',
        savedAt: Date.now(),
      }),
    );

    expect(getPendingProfile()).toEqual({
      ownerUserId: OWNER,
      displayName: 'Legacy',
      phoneNumber: undefined,
      needsPhoneReentry: true,
    });
    expect(pendingProfileStorageContainsPhoneForTests()).toBe(false);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Legacy',
      needsPhoneReentry: true,
      savedAt: expect.any(Number),
    });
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

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ownerUserId: OWNER, phoneNumber: '555', savedAt: Date.now() }),
    );
    // Legacy phone-only payload → scrubbed to re-entry flag only (no phone value).
    expect(getPendingProfile()).toEqual({
      ownerUserId: OWNER,
      phoneNumber: undefined,
      needsPhoneReentry: true,
    });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      needsPhoneReentry: true,
      savedAt: expect.any(Number),
    });
    clearPendingProfile();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ownerUserId: 42, displayName: 'X' }));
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
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, '  ');
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('clears both memory and storage', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    clearPendingProfile();
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('hasPendingProfile is true for phone-only in-memory state', () => {
    setPendingProfile({ phoneNumber: '5551234567' }, OWNER);
    const pending = getPendingProfile();
    expect(hasPendingProfile(pending)).toBe(true);
    expect(pending?.phoneNumber).toBe('5551234567');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      needsPhoneReentry: true,
      savedAt: expect.any(Number),
    });
  });

  it('setPendingProfile overwrites and does not leave prior phone in storage', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ displayName: 'Old', phoneNumber: '111' }),
    );
    setPendingProfile({ displayName: 'New', phoneNumber: '222' }, OWNER);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      ownerUserId: OWNER,
      displayName: 'New',
      needsPhoneReentry: true,
      savedAt: expect.any(Number),
    });
    expect(getPendingProfile()?.phoneNumber).toBe('222');
  });

  it('getPendingProfileFor returns the owner\'s profile and discards it for another account', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    expect(getPendingProfileFor(OWNER)?.phoneNumber).toBe('5551234567');

    expect(getPendingProfileFor(OTHER)).toBeNull();
    expect(getPendingProfile()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    // The discarded phone cannot resurface for the original owner either.
    expect(getPendingProfileFor(OWNER)).toBeNull();
  });

  it('getPendingProfileFor discards pending data when no identity is known', () => {
    setPendingProfile({ displayName: 'Ada' }, OWNER);
    expect(getPendingProfileFor(null)).toBeNull();
    expect(getPendingProfile()).toBeNull();
  });

  it('claimPendingProfileFor hands the profile out exactly once', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    expect(claimPendingProfileFor(OWNER)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      phoneNumber: '5551234567',
    });
    expect(claimPendingProfileFor(OWNER)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  // #688: the verification email's link usually opens another tab, which starts with an empty
  // sessionStorage and a fresh module memory. The non-sensitive fields must reach it.
  it('keeps the display name for its owner in another tab of this browser', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    sessionStorage.clear();
    resetPendingProfileMemoryForTests();

    expect(getPendingProfileFor(OWNER)).toEqual({
      ownerUserId: OWNER,
      displayName: 'Ada',
      phoneNumber: undefined,
      needsPhoneReentry: true,
    });
    expect(pendingProfileStorageContainsPhoneForTests()).toBe(false);
  });

  it('drops an unclaimed record a week after registration', () => {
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

  it('never pairs an in-memory phone with a different owner\'s persisted record', () => {
    setPendingProfile({ displayName: 'Ada', phoneNumber: '5551234567' }, OWNER);
    // Another tab-state writer (e.g. duplicated tab storage) replaces only storage.
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ownerUserId: OTHER, displayName: 'Other', savedAt: Date.now() }),
    );
    expect(getPendingProfileFor(OTHER)).toEqual({
      ownerUserId: OTHER,
      displayName: 'Other',
      phoneNumber: undefined,
    });
  });
});
