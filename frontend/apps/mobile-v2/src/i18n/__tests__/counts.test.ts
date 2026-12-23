import { countLabel } from '../countLabel';
import { translatorFor } from '../translate';
import { en, tr } from '../translations';

/** MM-24: "1 verifications". Turkish has one form. */
describe('countLabel', () => {
  const english = translatorFor('en');

  it.each([
    ['spot.verifications', '1 verification', '2 verifications'],
    ['publicExplore.summary.nearYou', '1 municipal parking facility near you', '2 municipal parking facilities near you'],
    [
      'publicExplore.summary.inArea',
      '1 municipal parking facility in this area',
      '2 municipal parking facilities in this area',
    ],
    [
      'publicExplore.summary.communitySupport',
      '1 community parking spot is also available',
      '2 community parking spots are also available',
    ],
    ['publicExplore.teaser.municipalHidden', '+1 more parking facility', '+2 more parking facilities'],
    [
      'publicExplore.teaser.community',
      '1 community parking spot in this area',
      '2 community parking spots in this area',
    ],
    ['map.municipal.summary.total', '1 municipal parking facility', '2 municipal parking facilities'],
  ] as const)('%s', (key, one, two) => {
    expect(countLabel(english, key, 1)).toBe(one);
    expect(countLabel(english, key, 2)).toBe(two);
    expect(tr[`${key}One`]).toBe(tr[key]);
  });

  it('names what each button of the cancel question does', () => {
    expect(en['parkingSession.cancel.confirmCta']).toBe('Cancel session');
    expect(en['parkingSession.cancel.keep']).toBe('Keep session');
    expect(tr['parkingSession.cancel.keep']).toBe('Vazgeç');
  });
});
