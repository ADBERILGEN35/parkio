import { NetworkError, ServerError, ValidationError, toParkioError } from '@parkio/api-client';
import { interpolate } from '@/i18n/LocaleProvider';
import { tr, type TranslationKey } from '@/i18n/translations';
import {
  LATEST_RETURN_MINUTES,
  answerErrorMessage,
  earliestReturnMinutes,
  formatReturnMinutes,
  initialReturnMinutes,
  isSelectableReturnMinutes,
  stepReturnMinutes,
} from '../returnTime';

const at = (hours: number, minutes: number, seconds = 0) => new Date(2026, 10, 30, hours, minutes, seconds);
const hm = (hours: number, minutes: number) => hours * 60 + minutes;

describe('returnTime (#682)', () => {
  it('the earliest return is at least one minute ahead', () => {
    expect(earliestReturnMinutes(at(19, 5))).toBe(hm(19, 6));
    expect(earliestReturnMinutes(at(19, 5, 1))).toBe(hm(19, 7));
    expect(earliestReturnMinutes(at(23, 58))).toBe(hm(23, 59));
    expect(earliestReturnMinutes(at(23, 58, 1))).toBeNull();
  });

  it('starts from the saved time while it is ahead, with or without seconds', () => {
    expect(initialReturnMinutes('18:30:00', at(8, 0))).toBe(hm(18, 30));
    expect(initialReturnMinutes('18:30', at(18, 29))).toBe(hm(18, 30));
  });

  it('starts at the next quarter hour once the saved time has passed', () => {
    expect(initialReturnMinutes('18:30:00', at(18, 29, 30))).toBe(hm(18, 45));
    expect(initialReturnMinutes('18:30:00', at(19, 5))).toBe(hm(19, 15));
    expect(initialReturnMinutes(null, at(19, 20))).toBe(hm(19, 30));
    expect(initialReturnMinutes('nonsense', at(19, 20))).toBe(hm(19, 30));
    expect(initialReturnMinutes('18:30:00', at(23, 50))).toBe(LATEST_RETURN_MINUTES);
  });

  it('has no start when no time is left today', () => {
    expect(initialReturnMinutes('18:30:00', at(23, 59, 30))).toBeNull();
  });

  it('steps within the first minute ahead and 23:59', () => {
    expect(stepReturnMinutes(hm(19, 15), -15, at(19, 5))).toBe(hm(19, 6));
    expect(stepReturnMinutes(hm(19, 15), 15, at(19, 5))).toBe(hm(19, 30));
    expect(stepReturnMinutes(hm(23, 50), 15, at(19, 5))).toBe(LATEST_RETURN_MINUTES);
  });

  it('a chosen time stops being selectable once it is not ahead', () => {
    expect(isSelectableReturnMinutes(hm(19, 15), at(19, 5))).toBe(true);
    expect(isSelectableReturnMinutes(hm(19, 15), at(19, 14, 30))).toBe(false);
    expect(isSelectableReturnMinutes(hm(19, 15), at(23, 59, 30))).toBe(false);
  });

  it('formats minutes as HH:mm', () => {
    expect(formatReturnMinutes(hm(7, 5))).toBe('07:05');
    expect(formatReturnMinutes(LATEST_RETURN_MINUTES)).toBe('23:59');
  });

  // CT-5: a refusal from the server must not send the driver to look for a connection fault.
  it('says a 400 is about the time, and why anything else failed', () => {
    const t = (key: TranslationKey, params?: Record<string, string | number>) => interpolate(tr[key], params);
    const envelope = { code: 'INVALID_REQUEST', message: 'x', traceId: 't', timestamp: '2026-11-30T08:00:00Z' };
    const message = (error: unknown) => answerErrorMessage(error, t);
    expect(message(new ValidationError(400, envelope))).toBe(tr['smartReturn.answer.pastTime']);
    expect(message(new ServerError(503, { ...envelope, code: 'SERVICE_UNAVAILABLE' }))).toBe(
      tr['apiError.SERVICE_UNAVAILABLE'],
    );
    expect(message(toParkioError(502, ''))).toBe(tr['apiError.SERVICE_UNAVAILABLE']);
    expect(message(new NetworkError('lost'))).toBe(tr['common.error.network']);
    expect(message(new Error('boom'))).toBe(tr['common.error.generic']);
  });
});
