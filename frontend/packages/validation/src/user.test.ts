import { describe, expect, it } from 'vitest';
import {
  SMART_RETURN_FORM_MESSAGES_EN,
  buildSmartReturnSettingsSchema,
  buildSmartReturnTodaySchema,
  preferencesUpdateSchema,
  profileUpdateSchema,
  smartReturnSettingsSchema,
  smartReturnTodaySchema,
  toSmartReturnTimeInput,
  vehicleUpsertSchema,
  type SmartReturnFormMessages,
} from './user';

describe('profileUpdateSchema', () => {
  const valid = { displayName: 'Ada', phoneNumber: '', city: '' };

  it('accepts a valid profile', () => {
    expect(profileUpdateSchema.safeParse(valid).success).toBe(true);
  });

  it('allows an empty displayName (means "not provided")', () => {
    expect(profileUpdateSchema.safeParse({ ...valid, displayName: '' }).success).toBe(true);
  });

  it('rejects a 1-character displayName', () => {
    expect(profileUpdateSchema.safeParse({ ...valid, displayName: 'A' }).success).toBe(false);
  });

  it('rejects a displayName over 50 characters', () => {
    expect(
      profileUpdateSchema.safeParse({ ...valid, displayName: 'a'.repeat(51) }).success,
    ).toBe(false);
  });
});

describe('preferencesUpdateSchema', () => {
  it.each([
    ['100', true],
    ['99', false],
    ['50000', true],
    ['50001', false],
    ['1000.5', false],
  ])('preferredRadiusMeters=%s -> valid=%s', (radius, ok) => {
    expect(
      preferencesUpdateSchema.safeParse({
        preferredRadiusMeters: radius,
        notificationsEnabled: true,
      }).success,
    ).toBe(ok);
  });
});

describe('vehicleUpsertSchema', () => {
  it('accepts a known vehicle type', () => {
    expect(vehicleUpsertSchema.safeParse({ vehicleType: 'SEDAN', plate: '34AB123' }).success).toBe(
      true,
    );
  });

  it('accepts empty vehicle type/plate (clears the stored value)', () => {
    expect(vehicleUpsertSchema.safeParse({ vehicleType: '', plate: '' }).success).toBe(true);
  });

  it('rejects unknown vehicle types', () => {
    expect(vehicleUpsertSchema.safeParse({ vehicleType: 'SPACESHIP', plate: '' }).success).toBe(
      false,
    );
  });

  it('rejects plates over 16 characters', () => {
    expect(
      vehicleUpsertSchema.safeParse({ vehicleType: 'SEDAN', plate: 'P'.repeat(17) }).success,
    ).toBe(false);
  });
});

describe('Smart Return forms (#675)', () => {
  const valid = {
    enabled: true,
    homeLatitude: 38.4237,
    homeLongitude: 27.1428,
    homeLabel: 'Konak',
    defaultReturnTime: '18:30',
    reminderLeadMinutes: 15,
  };

  function messagesOf(result: { success: boolean; error?: { issues: { message: string }[] } }) {
    return result.success ? [] : (result.error?.issues ?? []).map((issue) => issue.message);
  }

  it.each([
    ['18:30:00', '18:30'],
    ['07:05:59', '07:05'],
    ['18:30:00.5', '18:30'],
    ['18:30', '18:30'],
    ['23:59:00', '23:59'],
  ])('turns the server time %s into the input value %s', (server, input) => {
    expect(toSmartReturnTimeInput(server)).toBe(input);
  });

  it.each([null, undefined, '', '24:00:00', '18:60:00', '6:30', '18:30:00Z', 'soon'])(
    'gives no input value for %s',
    (server) => {
      expect(toSmartReturnTimeInput(server)).toBeNull();
    },
  );

  it('accepts the converted server time, and keeps its English messages by default', () => {
    const converted = toSmartReturnTimeInput('18:30:00');
    expect(smartReturnSettingsSchema.safeParse({ ...valid, defaultReturnTime: converted }).success).toBe(true);
    expect(smartReturnTodaySchema.safeParse({ returnTime: converted }).success).toBe(true);
    expect(
      messagesOf(
        smartReturnSettingsSchema.safeParse({ ...valid, homeLatitude: null, defaultReturnTime: '' }),
      ),
    ).toEqual(['Use HH:mm time', 'Choose a saved home area before enabling Smart Return']);
  });

  it('builds the same rules with the messages it is given', () => {
    const messages = Object.fromEntries(
      Object.keys(SMART_RETURN_FORM_MESSAGES_EN).map((key) => [key, `msg:${key}`]),
    ) as unknown as SmartReturnFormMessages;
    const settings = buildSmartReturnSettingsSchema(messages);
    const today = buildSmartReturnTodaySchema(messages);

    expect(settings.safeParse(valid).success).toBe(true);
    expect(
      messagesOf(
        settings.safeParse({
          ...valid,
          homeLatitude: 91,
          homeLongitude: 181,
          homeLabel: 'h'.repeat(161),
          defaultReturnTime: '18:30:00',
          reminderLeadMinutes: 4,
        }),
      ),
    ).toEqual([
      'msg:latitudeRange',
      'msg:longitudeRange',
      'msg:homeLabelMax',
      'msg:timeFormat',
      'msg:leadMinutesMin',
    ]);
    expect(messagesOf(settings.safeParse({ ...valid, reminderLeadMinutes: 121 }))).toEqual([
      'msg:leadMinutesMax',
    ]);
    expect(messagesOf(settings.safeParse({ ...valid, reminderLeadMinutes: 7.5 }))).toEqual([
      'msg:leadMinutesInteger',
    ]);
    expect(messagesOf(settings.safeParse({ ...valid, homeLatitude: null, homeLongitude: null }))).toEqual([
      'msg:homeRequired',
    ]);
    expect(messagesOf(today.safeParse({ returnTime: '25:00' }))).toEqual(['msg:timeFormat']);
  });
});
