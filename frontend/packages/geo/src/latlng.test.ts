import { describe, expect, it } from 'vitest';
import { wrapLongitude } from './latlng';

describe('wrapLongitude', () => {
  it('brings a world-copy longitude back to the same meridian', () => {
    expect(wrapLongitude(387.1)).toBeCloseTo(27.1, 9);
    expect(wrapLongitude(-332.9)).toBeCloseTo(27.1, 9);
    expect(wrapLongitude(540)).toBe(-180);
  });

  it('leaves in-range and non-finite values unchanged', () => {
    expect(wrapLongitude(27.1)).toBe(27.1);
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(Number.NaN)).toBeNaN();
  });
});
