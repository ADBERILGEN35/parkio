import { screen } from '@testing-library/react-native';
import webTr from '../../../../../web/src/i18n/locales/tr/parking.json';
import webEn from '../../../../../web/src/i18n/locales/en/parking.json';
import { en, tr } from '@/i18n/translations';
import { gamificationApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import ImpactScreen from '../../../../app/(main)/impact';

jest.mock('@/services/api', () => ({
  gamificationApi: {
    getMyLevel: jest.fn(),
    getMyPoints: jest.fn(),
    getMyAccessPolicy: jest.fn(),
    getLevels: jest.fn(),
  },
}));
const api = gamificationApi as unknown as Record<string, jest.Mock>;

/** EN-4, MM-8 and MC-15: no service applies the limits and priorities of a level. */
describe('what a level gives', () => {
  it('is named as not applied yet, in the words of the web, wherever it is listed', async () => {
    expect(tr['impact.limitsNotApplied']).toBe(webTr.gamification.limitsNotApplied);
    expect(en['impact.limitsNotApplied']).toBe(webEn.gamification.limitsNotApplied);
    const rule = {
      level: 4,
      minPoints: 700,
      maxPoints: 1499,
      searchRadiusMeters: 1500,
      resultLimit: 15,
      dailyViewLimit: 150,
      verifiedSpotPriority: true,
      notificationPriority: false,
    };
    api.getMyLevel.mockResolvedValue({
      userId: 'user-1',
      currentLevel: 4,
      totalPoints: 800,
      currentLevelMinPoints: 700,
      nextLevelMinPoints: 1500,
      pointsToNextLevel: 700,
    });
    api.getMyPoints.mockResolvedValue({ userId: 'user-1', totalPoints: 800, recentTransactions: [] });
    api.getMyAccessPolicy.mockResolvedValue({ currentLevel: 4, ...rule });
    api.getLevels.mockResolvedValue([rule, { ...rule, level: 5, minPoints: 1500, searchRadiusMeters: 2500 }]);
    renderWithProviders(<ImpactScreen />);

    // Once under the benefits, once in the roadmap.
    expect(await screen.findAllByText(tr['impact.limitsNotApplied'])).toHaveLength(2);
    expect(screen.queryByText(/görüyorsunuz|menzildesiniz/)).toBeNull();
  });

  it('is not promised in the introduction', () => {
    for (const texts of [tr, en]) {
      const slide = `${texts['onboarding.slide3.title']} ${texts['onboarding.slide3.body']}`;
      expect(slide).not.toMatch(/yarıçap|metre|uzağı|radius|further|\d/i);
    }
  });
});
