import { fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { AppNotification } from '@parkio/types';
import NotificationsScreen from '../../../../app/(main)/notifications';
import { localizeNotification } from '@/features/notifications/localizeNotification';
import { interpolate, LocaleProvider, type Translator } from '@/i18n/LocaleProvider';
import { translations } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { notificationsApi } from '@/services/api';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    getMyNotifications: jest.fn(),
    getMyUnreadCount: jest.fn(),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
}));

const api = notificationsApi as unknown as Record<string, jest.Mock>;

const SPOT_ID = '0aaa9b72-a22e-403c-984c-e5bc51a68d80';

function notification(overrides: Partial<AppNotification>): AppNotification {
  return {
    id: 'n-1',
    type: 'SYSTEM',
    channel: 'IN_APP',
    title: 'Stored title',
    body: 'Stored body.',
    metadata: {},
    status: 'READ',
    createdAt: '2026-12-09T10:00:00Z',
    readAt: '2026-12-09T10:05:00Z',
    ...overrides,
  };
}

function renderScreen(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <ToastProvider>
            <QueryClientProvider client={client}>{ui}</QueryClientProvider>
          </ToastProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  api.getMyUnreadCount.mockResolvedValue({ count: 0 });
});

describe('notification links', () => {
  it.each([
    ['/my-spots', '/(main)/(tabs)/my-spots'],
    ['/profile', '/(main)/(tabs)/profile'],
    [`/spots/${SPOT_ID}`, `/(main)/spots/${SPOT_ID}`],
  ])('opens %s at %s', async (deeplink, route) => {
    api.getMyNotifications.mockResolvedValue([
      notification({ title: 'Link test', metadata: { deeplink } }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await screen.findByLabelText('Link test'));

    expect(mockPush).toHaveBeenCalledWith(route);
  });

  it('opens the owner spots for a review that failed, not the reports', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({ metadata: { messageKey: 'spotReviewFailed', deeplink: '/my-spots' } }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await screen.findByLabelText('Paylaşımınız incelenemedi'));

    expect(mockPush).toHaveBeenCalledWith('/(main)/(tabs)/my-spots');
  });

  it('opens the published spot from the notice that says it is live', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        metadata: {
          messageKey: 'spotPublished',
          parkingSpotId: SPOT_ID,
          deeplink: `/spots/${SPOT_ID}`,
        },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await screen.findByLabelText('Paylaşımınız yayında'));

    expect(mockPush).toHaveBeenCalledWith(`/(main)/spots/${SPOT_ID}`);
  });

  it.each<[string, Record<string, string>]>([
    ['no link', {}],
    ['a link that is not a spot of the app', { deeplink: '/spots/../reports' }],
  ])('opens the owner spots from a published share with %s', async (_case, link) => {
    api.getMyNotifications.mockResolvedValue([
      notification({ metadata: { messageKey: 'spotPublished', parkingSpotId: SPOT_ID, ...link } }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await screen.findByLabelText('Paylaşımınız yayında'));

    expect(mockPush).toHaveBeenCalledWith('/(main)/(tabs)/my-spots');
  });
});

describe('notification text in the app language', () => {
  it('renders a trust increase stored in English again in Turkish', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        type: 'POINT_EARNED',
        title: 'Trust score up',
        body: 'Your trust score increased from 50 to 55.',
        metadata: {
          messageKey: 'trustIncreased',
          previousScore: '50',
          newScore: '55',
          direction: 'increased',
          locale: 'en',
          deeplink: '/profile',
        },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Güven puanınız yükseldi')).toBeTruthy();
    expect(screen.getByText('Güven puanınız 50 değerinden 55 değerine yükseldi.')).toBeTruthy();
    expect(screen.queryByText('Trust score up')).toBeNull();
  });

  it('renders a review failure stored in English again in Turkish', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        title: 'Your spot could not be reviewed',
        body: 'The parking spot you shared was not published because it could not be reviewed in time.',
        metadata: { messageKey: 'spotReviewFailed', locale: 'en', deeplink: '/my-spots' },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Paylaşımınız incelenemedi')).toBeTruthy();
  });

  it('says that the share is live, and what it earned once the reward has joined', async () => {
    const published = { messageKey: 'spotPublished', parkingSpotId: SPOT_ID, locale: 'en' };
    api.getMyNotifications.mockResolvedValue([
      notification({
        id: 'n-live',
        title: 'Your shared spot is live',
        body: 'The parking spot you shared was published.',
        metadata: { ...published, deeplink: `/spots/${SPOT_ID}` },
      }),
      notification({
        id: 'n-live-earned',
        title: 'Your shared spot is live',
        body: 'The parking spot you shared was published. Points earned: 5.',
        metadata: { ...published, points: '5', totalPoints: '45', deeplink: `/spots/${SPOT_ID}` },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Paylaştığınız park yeri yayınlandı.')).toBeTruthy();
    expect(screen.getByText('Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.')).toBeTruthy();
    expect(screen.getAllByText('Paylaşımınız yayında')).toHaveLength(2);
    expect(screen.queryByText('Your shared spot is live')).toBeNull();
  });

  it('words the published share in English as the server does', () => {
    const en: Translator = (key, params) => interpolate(translations.en[key] ?? key, params);
    const stored = { title: 'Paylaşımınız yayında', body: 'Paylaştığınız park yeri yayınlandı.' };

    expect(
      localizeNotification(notification({ ...stored, metadata: { messageKey: 'spotPublished' } }), en),
    ).toEqual({
      title: 'Your shared spot is live',
      body: 'The parking spot you shared was published.',
    });
    expect(
      localizeNotification(
        notification({ ...stored, metadata: { messageKey: 'spotPublished', points: '5' } }),
        en,
      ),
    ).toEqual({
      title: 'Your shared spot is live',
      body: 'The parking spot you shared was published. Points earned: 5.',
    });
  });

  it.each(['many', ''])(
    'keeps the server text of a published share whose points (%s) it cannot read',
    async (points) => {
      api.getMyNotifications.mockResolvedValue([
        notification({
          title: 'Server title',
          body: 'Server body.',
          metadata: { messageKey: 'spotPublished', points },
        }),
      ]);
      renderScreen(<NotificationsScreen />);

      expect(await screen.findByText('Server title')).toBeTruthy();
      expect(screen.getByText('Server body.')).toBeTruthy();
    },
  );

  it('says who rejected the share and why, from the reason code', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        title: 'Your shared spot was rejected',
        body: 'The photo of the parking spot you shared did not pass the automatic check.',
        metadata: {
          messageKey: 'spotRejected',
          source: 'AI',
          reasonCode: 'IMAGE_TOO_DARK',
          parkingSpotId: SPOT_ID,
          locale: 'en',
          deeplink: '/my-spots',
        },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Paylaşımınız reddedildi')).toBeTruthy();
    expect(
      screen.getByText(
        'Paylaştığınız park yerinin fotoğrafı otomatik kontrolden geçmediği için park yeri yayınlanmadı. Fotoğraf aşırı karanlık olduğu için değerlendirilemedi.',
      ),
    ).toBeTruthy();
  });

  it('points to My spots when the code only says "rejected"', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        metadata: { messageKey: 'spotRejected', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION' },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(
      await screen.findByText(
        'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Nedenini Yerlerim sayfasında görebilirsiniz.',
      ),
    ).toBeTruthy();
  });

  it.each([
    ['an unknown source', { source: 'ROBOT', reasonCode: 'IMAGE_TOO_DARK' }],
    ['an unknown code', { source: 'AI', reasonCode: 'SOMETHING_NEW' }],
    ['no code', { source: 'MODERATOR' }],
  ])('keeps the server text for %s', async (_label, extra) => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        title: 'Server title',
        body: 'Server body.',
        metadata: { messageKey: 'spotRejected', ...extra },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Server title')).toBeTruthy();
    expect(screen.getByText('Server body.')).toBeTruthy();
  });

  it('keeps the server text of a trust increase without readable scores', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        title: 'Server title',
        body: 'Server body.',
        metadata: { messageKey: 'trustIncreased', previousScore: 'x', newScore: '55' },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Server title')).toBeTruthy();
  });
});

/** #987: an accepted suspension appeal that lifted nothing; this build showed the stored text only. */
describe('appealAcceptedNotRestored', () => {
  const facts = { messageKey: 'appealAcceptedNotRestored', outcome: 'accepted', points: '5', previousScore: '40', newScore: '45' };
  const storedEn = {
    title: 'Appeal update',
    body: 'Your appeal was accepted and the suspension decision was reversed. 5 points were given back. Your trust score went up from 40 to 45. If a later decision has suspended your account, that suspension stays in force.',
  };

  it('words it in English as the server does', () => {
    const en: Translator = (key, params) => interpolate(translations.en[key] ?? key, params);
    expect(localizeNotification(notification({ title: 'x', body: 'y', metadata: facts }), en)).toEqual(storedEn);
    expect(
      localizeNotification(
        notification({ title: 'x', body: 'y', metadata: { messageKey: 'appealAcceptedNotRestored', outcome: 'accepted' } }),
        en,
      ),
    ).toEqual({
      title: 'Appeal update',
      body: 'Your appeal was accepted and the suspension decision was reversed. If a later decision has suspended your account, that suspension stays in force.',
    });
  });

  it('renders a notice stored in English again in Turkish, under Moderation, and opens the reports', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({ ...storedEn, metadata: { ...facts, deeplink: '/reports' } }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(
      await screen.findByText(
        'İtirazınız kabul edildi ve askıya alma kararı geri alındı. 5 puanınız iade edildi. Güven puanınız 40 değerinden 45 değerine yükseldi. Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar geçerliliğini koruyor.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(storedEn.body)).toBeNull();
    fireEvent.press(screen.getByText('Moderasyon'));
    fireEvent.press(await screen.findByLabelText('İtiraz güncellemesi'));
    expect(mockPush).toHaveBeenCalledWith('/(main)/reports');
  });

  it.each<[string, Record<string, string>]>([
    ['unreadable points', { points: 'many' }],
    ['a new score without the old one', { previousScore: '', newScore: '45' }],
  ])('keeps the server text with %s', async (_case, extra) => {
    api.getMyNotifications.mockResolvedValue([
      notification({
        title: 'Server title',
        body: 'Server body.',
        metadata: { messageKey: 'appealAcceptedNotRestored', outcome: 'accepted', ...extra },
      }),
    ]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Server title')).toBeTruthy();
    expect(screen.getByText('Server body.')).toBeTruthy();
  });
});
