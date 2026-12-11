import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { communityWarningText, spotCommunityWarning } from './communityWarning';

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
