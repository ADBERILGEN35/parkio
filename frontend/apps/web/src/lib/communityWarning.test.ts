import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { communityWarningText, isListedSpot, spotCommunityWarning } from './communityWarning';

describe('spotCommunityWarning (C4 / D-B1)', () => {
  it('reads the warnings this build knows', () => {
    expect(spotCommunityWarning({ communityWarning: 'MAYBE_TAKEN' })).toBe('MAYBE_TAKEN');
    expect(spotCommunityWarning({ communityWarning: 'REPORTED_RISKY' })).toBe('REPORTED_RISKY');
  });

  it('treats none, an older server and a value a newer server added as no warning', () => {
    expect(spotCommunityWarning({ communityWarning: null })).toBeNull();
    expect(spotCommunityWarning({})).toBeNull();
    expect(spotCommunityWarning({ communityWarning: 'SOMETHING_NEWER' })).toBeNull();
    expect(spotCommunityWarning({ communityWarning: '' })).toBeNull();
  });
});

describe('isListedSpot', () => {
  it('follows the status, and the warning of a suspicious spot', () => {
    expect(isListedSpot({ status: 'ACTIVE' })).toBe(true);
    expect(isListedSpot({ status: 'VERIFIED' })).toBe(true);
    expect(isListedSpot({ status: 'SUSPICIOUS', communityWarning: 'MAYBE_TAKEN' })).toBe(true);
    expect(isListedSpot({ status: 'SUSPICIOUS', communityWarning: 'SOMETHING_NEWER' })).toBe(true);
    expect(isListedSpot({ status: 'SUSPICIOUS', communityWarning: null })).toBe(false);
    // An answer that cannot say it, such as the owner's own list: nothing says that it left the map.
    expect(isListedSpot({ status: 'SUSPICIOUS' })).toBe(true);
    for (const status of ['FILLED', 'EXPIRED', 'REJECTED', 'REVIEW_FAILED', 'PENDING_REVIEW', 'PENDING_VALIDATION'] as const) {
      expect(isListedSpot({ status })).toBe(false);
    }
  });
});

describe('communityWarningText', () => {
  it('says each warning short and as a sentence, in English and Turkish', async () => {
    await i18n.changeLanguage('en');
    const en = i18n.getFixedT('en');
    expect(communityWarningText('MAYBE_TAKEN', en)).toBe('May be taken');
    expect(communityWarningText('REPORTED_RISKY', en)).toBe('Problem reported');
    expect(communityWarningText('MAYBE_TAKEN', en, 'sentence')).toBe('A driver reported that this spot may be taken.');
    expect(communityWarningText('REPORTED_RISKY', en, 'sentence')).toBe(
      'A driver reported a problem with this spot. Check before you park.',
    );

    const tr = i18n.getFixedT('tr');
    expect(communityWarningText('MAYBE_TAKEN', tr)).toBe('Dolu olabilir');
    expect(communityWarningText('REPORTED_RISKY', tr)).toBe('Sorun bildirildi');
    expect(communityWarningText('MAYBE_TAKEN', tr, 'sentence')).toBe('Bir sürücü bu yerin dolu olabileceğini bildirdi.');
    expect(communityWarningText('REPORTED_RISKY', tr, 'sentence')).toBe(
      'Bir sürücü bu yerle ilgili bir sorun bildirdi. Park etmeden önce kontrol edin.',
    );
  });
});
