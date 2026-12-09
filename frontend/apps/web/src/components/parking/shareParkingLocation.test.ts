import { afterEach, describe, expect, it, vi } from 'vitest';
import { shareParkingLocation } from './shareParkingLocation';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('shareParkingLocation', () => {
  it('uses the Web Share API when available', async () => {
    const share = vi.fn<typeof navigator.share>(async () => undefined);
    vi.stubGlobal('navigator', { share });

    await expect(
      shareParkingLocation({
        latitude: 38.42,
        longitude: 27.14,
        title: 'Parked location',
        lead: 'My parking location:',
      }),
    ).resolves.toEqual({ ok: true, method: 'share' });

    expect(share).toHaveBeenCalledOnce();
    const [payload] = share.mock.calls[0]!;
    expect(payload?.url).toMatch(/^https:\/\/www\.openstreetmap\.org\//);
    expect(payload?.url).not.toMatch(/aaaaaaaa|session|user/i);
    // Share targets append the url to the text, so the text must not carry it as well.
    expect(payload?.text).toBe('My parking location:');
  });

  it('treats AbortError as cancellation without clipboard fallback', async () => {
    const share = vi.fn(async () => {
      const err = new Error('Share canceled');
      err.name = 'AbortError';
      throw err;
    });
    const writeText = vi.fn();
    vi.stubGlobal('navigator', { share, clipboard: { writeText } });

    await expect(
      shareParkingLocation({
        latitude: 38.42,
        longitude: 27.14,
        title: 'Parked location',
        lead: 'My parking location:',
      }),
    ).resolves.toEqual({ ok: false, reason: 'cancelled' });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to clipboard when share is unavailable', async () => {
    const writeText = vi.fn<typeof navigator.clipboard.writeText>(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    await expect(
      shareParkingLocation({
        latitude: 38.42,
        longitude: 27.14,
        title: 'Parked location',
        lead: 'My parking location:',
      }),
    ).resolves.toEqual({ ok: true, method: 'clipboard' });

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]![0]).toMatch(/^https:\/\/www\.openstreetmap\.org\//);
  });

  it('returns unavailable with the link to copy by hand when clipboard also fails (#811)', async () => {
    const writeText = vi.fn<typeof navigator.clipboard.writeText>(async () => {
      throw new Error('denied');
    });
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const result = await shareParkingLocation({
      latitude: 38.42,
      longitude: 27.14,
      title: 'Parked location',
      lead: 'My parking location:',
    });

    expect(result).toEqual({ ok: false, reason: 'unavailable', url: writeText.mock.calls[0]![0] });
    expect(result.ok === false && result.reason === 'unavailable' && result.url).toMatch(
      /^https:\/\/www\.openstreetmap\.org\//,
    );
  });

  it('returns the link to copy by hand when neither Web Share nor the clipboard exists (#811)', async () => {
    // An embedded browser can offer neither navigator.share nor navigator.clipboard.
    vi.stubGlobal('navigator', {});

    const result = await shareParkingLocation({
      latitude: 38.42,
      longitude: 27.14,
      title: 'Parked location',
      lead: 'My parking location:',
    });

    expect(result).toMatchObject({ ok: false, reason: 'unavailable' });
    const url = result.ok === false && result.reason === 'unavailable' ? result.url : '';
    expect(url).toMatch(/^https:\/\/www\.openstreetmap\.org\//);
    expect(url).not.toMatch(/aaaaaaaa|session|user/i);
  });

  it('rejects invalid coordinates without sharing', async () => {
    const share = vi.fn();
    vi.stubGlobal('navigator', { share });
    await expect(
      shareParkingLocation({
        latitude: Number.NaN,
        longitude: 27.14,
        title: 'Parked location',
        lead: 'My parking location:',
      }),
    ).resolves.toEqual({ ok: false, reason: 'invalid_destination' });
    expect(share).not.toHaveBeenCalled();
  });
});