import type { SmartReturnSettings } from '@parkio/types';
import { describe, expect, it } from 'vitest';
import {
  SMART_RETURN_FORM_MESSAGES_EN,
  buildSmartReturnSettingsSchema,
  buildSmartReturnTodaySchema,
  canonicalPlate,
  hasControlCharacter,
  isAcceptableFieldValue,
  isValidDisplayName,
  isValidPhoneNumber,
  isValidPlate,
  localDayKey,
  normalizePhoneNumber,
  normalizePlate,
  PHONE_NUMBER_PATTERN,
  PLATE_PATTERN,
  preferencesUpdateSchema,
  createProfileUpdateSchema,
  smartReturnSettingsOnDay,
  smartReturnSettingsSchema,
  smartReturnTodaySchema,
  stripDisplayName,
  toSmartReturnTimeInput,
  vehicleUpsertSchema,
  type SmartReturnFormMessages,
} from './user';
import { registerProfileSchema } from './auth';

describe('createProfileUpdateSchema (C22, profile edit)', () => {
  const valid = { displayName: 'Ada', phoneNumber: '', city: '' };

  /** The display name issue of `displayName` against a profile that stores `stored`. */
  function nameIssue(stored: string | null | undefined, displayName: string) {
    const result = createProfileUpdateSchema(stored).safeParse({ ...valid, displayName });
    if (result.success) return null;
    const issue = result.error.issues.find((candidate) => candidate.path[0] === 'displayName');
    return issue ? { code: issue.code, message: issue.message } : null;
  }

  it('accepts a valid profile, with or without a stored name', () => {
    for (const stored of ['Ada', null, undefined, '']) {
      expect(createProfileUpdateSchema(stored).safeParse(valid).success).toBe(true);
    }
  });

  it('refuses a name with a tab inside, with the control-character message of registration', () => {
    const registration = registerProfileSchema.safeParse({
      displayName: 'Ada\tLovelace',
      email: 'driver@parkio.test',
      password: 'Testtest-testtest-1A',
      confirmPassword: 'Testtest-testtest-1A',
      termsAccepted: true,
    });
    const registrationIssue = registration.success
      ? undefined
      : registration.error.issues.find((candidate) => candidate.path[0] === 'displayName');

    expect(nameIssue('Ada', 'Ada\tLovelace')).toEqual({
      code: 'custom',
      message: 'Name must not contain control characters',
    });
    expect(registrationIssue?.message).toBe('Name must not contain control characters');
    expect(nameIssue(null, 'Ada\n')).toMatchObject({ code: 'custom' });
  });

  it('lets an unchanged stored name through as it is stored, even one saved before the rule', () => {
    // Saved under the old rule (Java trim, 2 to 50): one character once stripped, or a control character.
    for (const legacy of ['\u3000A', 'Ada\u0001', 'Ada\u0085Lovelace']) {
      const parsed = createProfileUpdateSchema(legacy).safeParse({ ...valid, displayName: legacy, city: 'Izmir' });
      expect(parsed.success && parsed.data).toEqual({ displayName: legacy, phoneNumber: '', city: 'Izmir' });
    }
    // Compared as user-service does: stripped at both ends.
    const spaced = createProfileUpdateSchema('\u3000A').safeParse({ ...valid, displayName: ' A ' });
    expect(spaced.success && spaced.data.displayName).toBe('\u3000A');
  });

  it('checks a new name with the server rule and gives it as the server stores it', () => {
    const renamed = createProfileUpdateSchema('\u3000A').safeParse({ ...valid, displayName: '\u3000Ada Lovelace ' });
    expect(renamed.success && renamed.data.displayName).toBe('Ada Lovelace');
    expect(nameIssue('\u3000A', 'B')).toEqual({ code: 'too_small', message: 'Display name must be at least 2 characters' });
    expect(nameIssue('Ada', 'a'.repeat(51))).toEqual({
      code: 'too_big',
      message: 'Display name must be at most 50 characters',
    });
  });

  it('reads an empty name as not provided', () => {
    for (const displayName of ['', '   ']) {
      const parsed = createProfileUpdateSchema('Ada').safeParse({ ...valid, displayName });
      expect(parsed.success && parsed.data.displayName).toBe('');
    }
  });

  // Review of #996: JavaScript trim() removes these, Java strip() keeps them (U+3000: the old trim() rule kept it).
  it('keeps an untouched stored name made only of spaces that JavaScript trims', () => {
    for (const stored of ['\u00A0\u00A0', '\u2007\u2007', '\u202F\u202F', '\uFEFF\uFEFF', '\u3000\u3000']) {
      const schema = createProfileUpdateSchema(stored);
      const untouched = schema.safeParse({ ...valid, displayName: stored, city: 'Izmir' });
      expect(untouched.success && untouched.data).toEqual({ displayName: stored, phoneNumber: '', city: 'Izmir' });
      // A field the user cleared is still empty, so the forms can say a name cannot be removed.
      const cleared = schema.safeParse({ ...valid, displayName: '' });
      expect(cleared.success && cleared.data.displayName).toBe('');
    }
  });

  it('keeps the phone and city limits', () => {
    const schema = createProfileUpdateSchema('Ada');
    expect(schema.safeParse({ ...valid, phoneNumber: '1'.repeat(33) }).success).toBe(false);
    expect(schema.safeParse({ ...valid, city: 'c'.repeat(101) }).success).toBe(false);
    expect(schema.safeParse({ ...valid, phoneNumber: ' 0532 ', city: ' Izmir ' })).toMatchObject({
      success: true,
      data: { phoneNumber: '0532', city: 'Izmir' },
    });
  });

  it('leaves no schema with the old name rule', async () => {
    const validation = await import('./index');
    expect('profileUpdateSchema' in validation).toBe(false);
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

  it('checks the length of the upper-cased plate, as the server stores it', () => {
    // 16 characters that become 17: the sharp s upper-cases to "SS".
    const plate = `ß${'P'.repeat(15)}`;
    expect(plate).toHaveLength(16);
    const result = vehicleUpsertSchema.safeParse({ vehicleType: 'SEDAN', plate });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ['plate'], code: 'too_big', maximum: 16 });
  });

  it('ignores surrounding spaces for the length', () => {
    const plate = `  ${'P'.repeat(16)}  `;
    expect(vehicleUpsertSchema.safeParse({ vehicleType: 'SEDAN', plate }).success).toBe(true);
  });
});

describe('normalizePlate (the stored form before the phone and plate rule, kept for existing screens)', () => {
  const realToLocaleUpperCase = String.prototype.toLocaleUpperCase;

  it('upper-cases the dotless and the dotted i to "I" under a Turkish default locale', () => {
    // Simulates a device whose language is Turkish: a locale-sensitive rule would give "İ".
    String.prototype.toLocaleUpperCase = function toTurkishUpperCase(this: string) {
      return realToLocaleUpperCase.call(this, 'tr-TR');
    };
    try {
      expect(normalizePlate('34 ıi 123')).toBe('34 II 123');
      expect(normalizePlate('izmir')).toBe('IZMIR');
    } finally {
      String.prototype.toLocaleUpperCase = realToLocaleUpperCase;
    }
  });

  it('maps the sharp s to "SS" and trims surrounding spaces', () => {
    expect(normalizePlate('  straße 1 ')).toBe('STRASSE 1');
  });

  it('keeps a leading or trailing no-break space, as Java trim does, and counts it', () => {
    const nbsp = String.fromCharCode(0xa0);
    expect(normalizePlate(`${nbsp}34 ab 12 `)).toBe(`${nbsp}34 AB 12`);
    expect(normalizePlate(` 34 ab 12${nbsp}`)).toBe(`34 AB 12${nbsp}`);
    expect(normalizePlate(`${nbsp}${'P'.repeat(16)}`)).toHaveLength(17);
    expect(normalizePlate('\t 34 ab 12 \n')).toBe('34 AB 12');
  });

  it('keeps an empty plate empty', () => {
    expect(normalizePlate('   ')).toBe('');
  });
});

describe('canonicalPlate', () => {
  const realToLocaleUpperCase = String.prototype.toLocaleUpperCase;

  it('upper-cases the dotless and the dotted i to "I" under a Turkish default locale', () => {
    // Simulates a device whose language is Turkish: a locale-sensitive rule would give "İ".
    String.prototype.toLocaleUpperCase = function toTurkishUpperCase(this: string) {
      return realToLocaleUpperCase.call(this, 'tr-TR');
    };
    try {
      expect(canonicalPlate('34 ıi 123')).toBe('34II123');
      expect(canonicalPlate('izmir')).toBe('IZMIR');
    } finally {
      String.prototype.toLocaleUpperCase = realToLocaleUpperCase;
    }
  });

  it('keeps an empty plate empty', () => {
    expect(canonicalPlate('   ')).toBe('');
  });
});

/*
 * The phone and plate rule shared with user-service: each row is (input, normalised form, valid).
 * A server implementation can copy the table; escapes name the characters that are hard to see.
 */
describe('phone and plate rule', () => {
  const nbsp = '\u00a0';
  const ideographicSpace = '\u3000';

  const phones: ReadonlyArray<readonly [string, string, boolean]> = [
    ['0 (532) 111-22-33', '05321112233', true],
    ['+90 532 111 22 33', '+905321112233', true],
    ['0532.111.22.33', '05321112233', true],
    [`  0532${nbsp}111${ideographicSpace}22\t33  `, '05321112233', true],
    ['', '', true],
    ['   ', '', true],
    ['1234567', '1234567', false],
    ['12345678', '12345678', true],
    ['+12345678', '+12345678', true],
    ['123456789012345', '123456789012345', true],
    ['1234567890123456', '1234567890123456', false],
    ['+1234567', '+1234567', false],
    ['++905321112233', '++905321112233', false],
    ['90+5321112233', '90+5321112233', false],
    ['\uff10\uff15\uff13\uff12\uff11\uff11\uff11\uff12\uff12\uff13\uff13', '\uff10\uff15\uff13\uff12\uff11\uff11\uff11\uff12\uff12\uff13\uff13', false],
    ['telefon yok', 'telefonyok', false],
    ['<b>05321112233</b>', '<b>05321112233</b>', false],
    // Every White_Space character goes; a control or format character that is not one stays.
    ['05321112233 ', '05321112233', true],
    ['05321112233', '05321112233', false],
    ['0532​1112233', '0532​1112233', false],
    ['05321112233', '05321112233', false],
  ];

  const plates: ReadonlyArray<readonly [string, string, boolean]> = [
    ['34 abc 123', '34ABC123', true],
    ['35-a-1', '35A1', true],
    ['M-AB.123', 'MAB123', true],
    [`34${nbsp}AB${ideographicSpace}12`, '34AB12', true],
    ['ı', 'I', false],
    ['ıi', 'II', true],
    ['İzmir 35', 'İZMIR35', true],
    ['straße', 'STRASSE', true],
    ['ßßßßß', 'SSSSSSSSSS', true],
    ['ßßßßßß', 'SSSSSSSSSSSS', false],
    ['A', 'A', false],
    ['AB', 'AB', true],
    ['1234567890', '1234567890', true],
    ['12345678901', '12345678901', false],
    ['\uff13\uff14\uff41\uff42\uff11\uff12', '\uff13\uff14\uff21\uff22\uff11\uff12', true],
    ['<b>35A1</b>', '<B>35A1</B>', false],
    ['34_AB', '34_AB', false],
    ['', '', true],
    ['  ', '', true],
    ['34ab12 ', '34AB12', true],
    ['34AB12', '34AB12', false],
    ['34​AB12', '34​AB12', false],
    ['­34AB12', '­34AB12', false],
  ];

  it.each(phones)('phone %j normalises to %j (valid: %s)', (input, normalized, valid) => {
    expect(normalizePhoneNumber(input)).toBe(normalized);
    expect(isValidPhoneNumber(input)).toBe(valid);
    expect(normalized === '' || PHONE_NUMBER_PATTERN.test(normalized)).toBe(valid);
  });

  it.each(plates)('plate %j normalises to %j (valid: %s)', (input, normalized, valid) => {
    expect(canonicalPlate(input)).toBe(normalized);
    expect(isValidPlate(input)).toBe(valid);
    expect(normalized === '' || PLATE_PATTERN.test(normalized)).toBe(valid);
  });

  it('accepts a stored value saved before the rule as it is, and checks a changed one', () => {
    expect(isAcceptableFieldValue(' telefon yok ', 'telefon yok', isValidPhoneNumber)).toBe(true);
    expect(isAcceptableFieldValue('telefon yok!', 'telefon yok', isValidPhoneNumber)).toBe(false);
    expect(isAcceptableFieldValue('0 (532) 111-22-33', 'telefon yok', isValidPhoneNumber)).toBe(true);
    expect(isAcceptableFieldValue('<b>35A1</b>', '<b>35A1</b>', isValidPlate)).toBe(true);
    expect(isAcceptableFieldValue('<i>35A1</i>', null, isValidPlate)).toBe(false);
    expect(isAcceptableFieldValue('', null, isValidPlate)).toBe(true);
  });

  it('compares with the stored value after removing leading and trailing whitespace only', () => {
    expect(isAcceptableFieldValue('telefon yok', `${nbsp}telefon yok${ideographicSpace}`, isValidPhoneNumber)).toBe(true);
    expect(isAcceptableFieldValue(' telefon yok', 'telefon yok', isValidPhoneNumber)).toBe(true);
    // Inner whitespace and other characters count: these differ from the stored value.
    expect(isAcceptableFieldValue('telefon  yok', 'telefon yok', isValidPhoneNumber)).toBe(false);
    expect(isAcceptableFieldValue('telefon yok', 'telefon yok', isValidPhoneNumber)).toBe(false);
    expect(isAcceptableFieldValue('<b>35a1</b>', '<b>35A1</b>', isValidPlate)).toBe(false);
  });
});

describe('display name rule', () => {
  it.each([
    ['A', false],
    [' A ', false],
    ['Ad', true],
    ['  Ada  ', true],
    ['a'.repeat(50), true],
    ['a'.repeat(51), false],
  ])('%j -> valid=%s', (value, valid) => {
    expect(isValidDisplayName(value)).toBe(valid);
  });

  // C22: a control character (Unicode Cc) anywhere is refused as sent, never trimmed away.
  it.each([
    ['Ada\n', 'a trailing newline'],
    ['\tAda', 'a leading tab'],
    ['Ada\r\n', 'a trailing CR LF'],
    ['A\u0000da', 'U+0000 inside'],
    ['Ada\u001F', 'U+001F'],
    ['Ada\u007F', 'DEL'],
    ['Ada\u0085', 'NEL (U+0085)'],
    ['Ada\u009F', 'U+009F'],
  ])('refuses %j (%s)', (value) => {
    expect(isValidDisplayName(value)).toBe(false);
  });

  // The server strips what Java's String.strip() removes: it keeps the no-break spaces and U+FEFF.
  it.each([
    ['\u00A0A\u00A0', true, 'no-break spaces are kept: 3 characters'],
    ['\u2007A', true, 'a figure space is kept'],
    ['\u202FA', true, 'a narrow no-break space is kept'],
    ['\uFEFFA', true, 'U+FEFF is kept'],
    ['\u3000A\u3000', false, 'ideographic spaces are stripped: 1 character'],
    ['A\u2028', false, 'a line separator is stripped'],
    ['\u2003A\u205F', false, 'an em space and a medium mathematical space are stripped'],
    [` ${'a'.repeat(50)} `, true, '50 characters once stripped'],
    [`\u3000${'a'.repeat(51)}`, false, '51 characters once stripped'],
    ['\u{1F600}'.repeat(25), true, '50 UTF-16 units, as Java counts them'],
    ['\u{1F600}'.repeat(26), false, '52 UTF-16 units'],
  ])('%j -> valid=%s (%s)', (value, valid) => {
    expect(isValidDisplayName(value)).toBe(valid);
  });

  it('strips the edges the way the server stores the name', () => {
    expect(stripDisplayName('\u3000 Ada\u2028 ')).toBe('Ada');
    expect(stripDisplayName('\u00A0Ada\uFEFF')).toBe('\u00A0Ada\uFEFF');
    expect(stripDisplayName('A d a')).toBe('A d a');
    expect(hasControlCharacter('Ada\n')).toBe(true);
    expect(hasControlCharacter('Ada\u00A0')).toBe(false);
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

describe('Smart Return today state across the local day boundary (#717)', () => {
  const plan: SmartReturnSettings = {
    enabled: true,
    homeLatitude: 38.4237,
    homeLongitude: 27.1428,
    homeLabel: 'Konak',
    defaultReturnTime: '18:30:00',
    reminderLeadMinutes: 15,
    lastPromptDate: '2026-11-29',
    todayStatus: 'LEFT_BY_CAR',
    todayExpectedReturnAt: '2026-11-29T15:30:00Z',
    todayReturnCheckCompletedAt: null,
    todayNotificationSentAt: null,
    todayDate: '2026-11-29',
  };
  // Device-local times: Date's local constructor, so the keys do not depend on the runner's zone.
  const lastSecondOf29th = new Date(2026, 10, 29, 23, 59, 59);
  const midnightOf30th = new Date(2026, 10, 30, 0, 0, 0);

  it('gives the device-local calendar day', () => {
    expect(localDayKey(lastSecondOf29th)).toBe('2026-11-29');
    expect(localDayKey(midnightOf30th)).toBe('2026-11-30');
    expect(localDayKey(new Date(2027, 0, 5, 12, 0, 0))).toBe('2027-01-05');
  });

  it("keeps the day's plan until local midnight and drops it from then on", () => {
    expect(smartReturnSettingsOnDay(plan, localDayKey(lastSecondOf29th))).toBe(plan);
    expect(smartReturnSettingsOnDay(plan, localDayKey(midnightOf30th))).toEqual({
      ...plan,
      todayStatus: 'UNKNOWN',
      todayExpectedReturnAt: null,
      todayReturnCheckCompletedAt: null,
      todayNotificationSentAt: null,
      todayDate: null,
    });
  });

  it("counts an earlier day's checked plan, or its other answers, as not answered", () => {
    const checked: SmartReturnSettings = {
      ...plan,
      todayStatus: 'RETURN_CHECK_IN_PROGRESS',
      todayReturnCheckCompletedAt: '2026-11-29T15:15:00Z',
      todayNotificationSentAt: '2026-11-29T15:15:01Z',
    };
    for (const earlier of [
      checked,
      { ...plan, todayStatus: 'NOT_BY_CAR', todayExpectedReturnAt: null },
      { ...plan, todayStatus: 'CANCELLED', todayExpectedReturnAt: null },
    ] satisfies SmartReturnSettings[]) {
      expect(smartReturnSettingsOnDay(earlier, '2026-11-30')).toMatchObject({
        todayStatus: 'UNKNOWN',
        todayExpectedReturnAt: null,
        todayReturnCheckCompletedAt: null,
        todayNotificationSentAt: null,
        todayDate: null,
      });
    }
  });

  it('keeps a plan for a later day, and a response from a user-service without the day', () => {
    // A plan saved before midnight for a return after it belongs to the day of the return.
    const afterMidnight = { ...plan, todayExpectedReturnAt: '2026-11-29T21:30:00Z', todayDate: '2026-11-30' };
    expect(smartReturnSettingsOnDay(afterMidnight, '2026-11-29')).toBe(afterMidnight);
    const withoutDay: SmartReturnSettings = { ...plan };
    delete withoutDay.todayDate;
    expect(smartReturnSettingsOnDay(withoutDay, '2026-11-30')).toBe(withoutDay);
  });
});
