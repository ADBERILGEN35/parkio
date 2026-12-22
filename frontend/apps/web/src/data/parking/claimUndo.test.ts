import { describe, expect, it } from 'vitest';
import { claimUndoTime } from './claimUndo';

describe('claimUndoTime', () => {
  const until = '2026-07-25T10:05:00.000Z';

  it('gives the time of day while it is ahead', () => {
    expect(claimUndoTime(until, Date.parse(until) - 1)).toMatch(/\d{1,2}[:.]05/);
  });

  it('gives nothing once it is over, or when it was never possible', () => {
    expect(claimUndoTime(until, Date.parse(until))).toBeNull();
    expect(claimUndoTime(null, 0)).toBeNull();
    expect(claimUndoTime(undefined, 0)).toBeNull();
    expect(claimUndoTime('soon', 0)).toBeNull();
  });
});
