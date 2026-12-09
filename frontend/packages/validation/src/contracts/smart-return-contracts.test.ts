import { describe, expect, it } from 'vitest';
import { updateSmartReturnSettingsRequestSchema } from './user';

describe('update smart return settings request', () => {
  const accepts = (payload: unknown) => updateSmartReturnSettingsRequestSchema.safeParse(payload).success;

  it('accepts clearing the home while turning the feature off', () => {
    expect(accepts({ enabled: false, clearHome: true })).toBe(true);
    expect(accepts({ clearHome: true })).toBe(true);
    expect(accepts({ clearHome: false, homeLatitude: 38.4, homeLongitude: 27.1 })).toBe(true);
    expect(accepts({ clearHome: null, homeLabel: 'Ev' })).toBe(true);
  });

  it('refuses clearing the home together with home values or turning the feature on', () => {
    expect(accepts({ clearHome: true, homeLatitude: 38.4 })).toBe(false);
    expect(accepts({ clearHome: true, homeLongitude: 27.1 })).toBe(false);
    expect(accepts({ clearHome: true, homeLabel: 'Ev' })).toBe(false);
    expect(accepts({ clearHome: true, enabled: true })).toBe(false);
  });

  it('allows other settings next to clearing the home', () => {
    expect(
      accepts({ clearHome: true, enabled: false, defaultReturnTime: '18:00', reminderLeadMinutes: 30 }),
    ).toBe(true);
    expect(accepts({ clearHome: true, homeLatitude: null, homeLabel: null })).toBe(true);
  });

  it('still refuses unknown fields', () => {
    expect(accepts({ clearHome: true, removeHome: true })).toBe(false);
    expect(accepts({ clearHome: 'yes' })).toBe(false);
  });
});
