import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { ServerError } from '@parkio/api-client';
import { gamificationApi } from '@/services/api';
import { renderWithProviders } from '@/test/renderWithProviders';
import ImpactScreen from '../../../../app/(main)/impact';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  gamificationApi: {
    getMyLevel: jest.fn(),
    getMyPoints: jest.fn(),
    getMyAccessPolicy: jest.fn(),
    getLevels: jest.fn(),
  },
}));

const api = gamificationApi as unknown as Record<string, jest.Mock>;

const down = () =>
  new ServerError(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'English server text',
    traceId: 'trace-1',
    timestamp: '2026-12-24T00:00:00Z',
  });

function answering() {
  api.getMyLevel.mockResolvedValue({
    userId: 'user-1',
    currentLevel: 2,
    totalPoints: 120,
    currentLevelMinPoints: 100,
    nextLevelMinPoints: 250,
    pointsToNextLevel: 130,
  });
  api.getMyPoints.mockResolvedValue({ userId: 'user-1', totalPoints: 120, recentTransactions: [] });
  api.getMyAccessPolicy.mockResolvedValue({
    currentLevel: 2,
    searchRadiusMeters: 1200,
    resultLimit: 20,
    dailyViewLimit: 40,
    verifiedSpotPriority: false,
    notificationPriority: false,
  });
  api.getLevels.mockResolvedValue([]);
}

const TOP_LEVEL = 'En üst seviyedesiniz';
const NO_POINTS = 'Henüz puan hareketi yok.';

/** MB-11: values that have not arrived are not "level 1, top level, no points". */
describe('the impact page without its values', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    answering();
    act(() => onlineManager.setOnline(true));
  });

  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  it('says that there is no connection, and loads by itself when it is back', async () => {
    act(() => onlineManager.setOnline(false));
    renderWithProviders(<ImpactScreen />);

    expect(await screen.findByText('Bağlantı yok')).toBeOnTheScreen();
    expect(screen.queryByText('Seviye 1')).toBeNull();
    expect(screen.queryByText(TOP_LEVEL)).toBeNull();
    expect(screen.queryByText(NO_POINTS)).toBeNull();

    act(() => onlineManager.setOnline(true));

    expect(await screen.findByText('Seviye 2')).toBeOnTheScreen();
  });

  it('says that they could not be loaded, and shows them after another try', async () => {
    for (const read of Object.values(api)) read.mockRejectedValueOnce(down());
    renderWithProviders(<ImpactScreen />);

    expect(await screen.findByText('Katkılarınız yüklenemedi.')).toBeOnTheScreen();
    expect(screen.queryByText('Seviye 1')).toBeNull();
    expect(screen.queryByText(TOP_LEVEL)).toBeNull();

    fireEvent.press(screen.getByLabelText('Tekrar dene'));

    expect(await screen.findByText('Seviye 2')).toBeOnTheScreen();
    expect(await screen.findByText(NO_POINTS)).toBeOnTheScreen();
  });

  it('keeps the level on screen when only the point activity is missing, with a retry of its own', async () => {
    api.getMyPoints.mockRejectedValueOnce(down());
    renderWithProviders(<ImpactScreen />);

    expect(await screen.findByText('Seviye 2')).toBeOnTheScreen();
    expect(await screen.findByText('Puan hareketleriniz yüklenemedi.')).toBeOnTheScreen();
    expect(screen.queryByText(NO_POINTS)).toBeNull();

    fireEvent.press(screen.getByLabelText('Tekrar dene'));

    expect(await screen.findByText(NO_POINTS)).toBeOnTheScreen();
  });

  it('takes the level from the access policy without calling it the top one', async () => {
    api.getMyLevel.mockRejectedValue(down());
    renderWithProviders(<ImpactScreen />);

    expect(await screen.findByText('Seviye 2')).toBeOnTheScreen();
    expect(screen.queryByText(TOP_LEVEL)).toBeNull();
    expect(screen.queryByLabelText('Seviye ilerlemesi')).toBeNull();
  });
});
