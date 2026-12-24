import { fireEvent, render, screen } from '@testing-library/react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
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

/** The row's label is its title and its text (MC-04). */
const rowOf = (title: string) => screen.findByLabelText(new RegExp(`^${title}\\. .`));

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

    fireEvent.press(await rowOf('Link test'));

    expect(mockPush).toHaveBeenCalledWith(route);
  });

  // MC-13: an installed app meets types the server learns later.
  it('opens a screen for a type this version does not know', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({ type: 'NEW_KIND' as AppNotification['type'], title: 'Yeni tür', metadata: {} }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await rowOf('Yeni tür'));

    expect(mockPush).toHaveBeenCalledWith('/(main)/(tabs)/map');
    expect(screen.UNSAFE_getAllByType(MaterialCommunityIcons).every((icon) => Boolean(icon.props.name))).toBe(true);
  });

  it('opens the owner spots for a review that failed, not the reports', async () => {
    api.getMyNotifications.mockResolvedValue([
      notification({ metadata: { messageKey: 'spotReviewFailed', deeplink: '/my-spots' } }),
    ]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await rowOf('Paylaşımınız incelenemedi'));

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

    fireEvent.press(await rowOf('Paylaşımınız yayında'));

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

    fireEvent.press(await rowOf('Paylaşımınız yayında'));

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
        'Paylaştığınız park yerinin fotoğrafı otomatik kontrolden geçmediği için park yeri yayınlanmadı. Fotoğraf aşırı karanlık olduğu için değerlendirilemedi. Aynı yeri yeni bir fotoğrafla yeniden paylaşabilirsiniz.',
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

/** Decision notices that name what they took or gave (#987), rendered from their facts. */
describe('decision notices in the app language', () => {
  const en: Translator = (key, params) => interpolate(translations.en[key] ?? key, params);
  const tr: Translator = (key, params) => interpolate(translations.tr[key] ?? key, params);
  const copy = (type: AppNotification['type'], metadata: Record<string, string>, t: Translator) =>
    localizeNotification(notification({ type, metadata }), t);

  it("adds that a moderator's rejection was applied after the share had ended", () => {
    const metadata = {
      messageKey: 'spotRejected',
      source: 'MODERATOR',
      reasonCode: 'MANUAL_MODERATOR_REJECTION',
      appliedAfterEnd: 'true',
    };
    expect(copy('SYSTEM', metadata, en).body).toBe(
      'The parking spot you shared was rejected by a moderator. The decision was applied after your share had ended. You can see why in My spots.',
    );
    expect(copy('SYSTEM', metadata, tr).body).toBe(
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Karar, paylaşımınız sona erdikten sonra uygulandı. Nedenini Yerlerim sayfasında görebilirsiniz.',
    );
  });

  it('names the points and the trust a rejection with a penalty took', () => {
    const metadata = {
      messageKey: 'spotRejectedPenalty',
      source: 'MODERATOR',
      reasonCode: 'MANUAL_MODERATOR_REJECTION',
      parkingSpotId: SPOT_ID,
      points: '10',
      previousScore: '80',
      newScore: '72',
      deeplink: '/my-spots',
    };
    expect(copy('WARNING', metadata, tr)).toEqual({
      title: 'Paylaşımınız reddedildi',
      body: 'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Bu nedenle 10 puan düşüldü. Güven puanınız 80 değerinden 72 değerine düştü. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.',
    });
    expect(copy('WARNING', { ...metadata, appliedAfterEnd: 'true' }, en)).toEqual({
      title: 'Your shared spot was rejected',
      body: 'The parking spot you shared was rejected by a moderator. The decision was applied after your share had ended. 10 points were deducted for it. Your trust score went down from 80 to 72. You can see the reason in My reports and appeal the decision there.',
    });
  });

  // PG-11: only the decision about a spot that was live names its sharer, so only that can be appealed.
  it.each<[string, Record<string, string>, string]>([
    [
      'the reason and the appeal of a spot taken off the map',
      { wasPublished: 'true' },
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.',
    ],
    [
      'no appeal of a spot that was never live',
      {},
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Nedenini Yerlerim sayfasında görebilirsiniz.',
    ],
    [
      'the sentence of a code before the appeal',
      { wasPublished: 'true', reasonCode: 'DUPLICATE_SUBMISSION' },
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Kayıt yinelenen bir gönderim olduğu için reddedildi. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.',
    ],
  ])('names %s', (_case, extra, body) => {
    const metadata = { messageKey: 'spotRejected', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION', ...extra };
    expect(copy('SYSTEM', metadata, tr).body).toBe(body);
  });

  it('tells the driver after the automatic check to share again with a new photo (PG-3)', () => {
    const metadata = { messageKey: 'spotRejected', source: 'AI', reasonCode: 'IMAGE_TOO_BLURRY' };
    expect(copy('SYSTEM', metadata, en).body).toMatch(/ You can share the same place again with a new photo\.$/);
    // A code without a sentence of its own still says where the reason is.
    expect(copy('SYSTEM', { ...metadata, reasonCode: 'OTHER' }, en).body).toBe(
      'The photo of the parking spot you shared did not pass the automatic check, so the spot was not published. You can see why in My spots. You can share the same place again with a new photo.',
    );
  });

  it('names what a moderation decision about the account took', () => {
    const metadata = { messageKey: 'moderationPenalty', points: '15', previousScore: '60', newScore: '50' };
    expect(copy('WARNING', metadata, tr)).toEqual({
      title: 'Moderasyon kararı',
      body: '15 puan düşüldü. Güven puanınız 60 değerinden 50 değerine düştü. Kararı Raporlarım sayfasında görebilirsiniz.',
    });
    expect(copy('WARNING', { messageKey: 'moderationPenalty', points: '15' }, en)).toEqual({
      title: 'Moderation decision',
      body: '15 points were deducted. You can see the decision in My reports.',
    });
  });

  it('names what an accepted appeal gave back', () => {
    const metadata = {
      messageKey: 'appealAccepted',
      outcome: 'accepted',
      accountRestored: 'true',
      points: '15',
      previousScore: '50',
      newScore: '60',
    };
    expect(copy('SYSTEM', metadata, tr)).toEqual({
      title: 'İtiraz güncellemesi',
      body: 'İtirazınız kabul edildi. Hesabınız yeniden etkinleştirildi. 15 puanınız iade edildi. Güven puanınız 50 değerinden 60 değerine yükseldi.',
    });
    expect(copy('SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted' }, en)).toEqual({
      title: 'Appeal update',
      body: 'Your appeal was accepted.',
    });
  });

  it.each<[AppNotification['type'], Record<string, string>, [string, string], [string, string]]>([
    [
      'SYSTEM',
      { messageKey: 'moderationCaseResolved' },
      ['Hesabınızla ilgili inceleme bitti', 'Kararı Raporlarım sayfasında görebilirsiniz.'],
      ['The review of your account is over', 'You can see the decision in My reports.'],
    ],
    [
      'WARNING',
      { messageKey: 'accountSuspended', caseId: '0b8f6c3a-0000-4000-8000-000000000009' },
      ['Hesabınız askıya alındı', 'Kararı Raporlarım sayfasında görebilirsiniz.'],
      ['Your account was suspended', 'You can see the decision in My reports.'],
    ],
    [
      'SYSTEM',
      { messageKey: 'accountRestored' },
      ['Hesabınız yeniden açık', 'Hesabınız yeniden etkinleştirildi.'],
      ['Your account is open again', 'Your account has been restored.'],
    ],
    [
      'WARNING',
      { messageKey: 'pointsDeducted', points: '20' },
      ['Puanınız düştü', '20 puan düşüldü. Nedenini Katkılarım sayfasında görebilirsiniz.'],
      ['You lost points', '20 points were deducted. You can see why on the Impact page.'],
    ],
    [
      'WARNING',
      { messageKey: 'trustChanged', direction: 'decreased', previousScore: '60', newScore: '50' },
      ['Güven puanınız düştü', 'Güven puanınız 60 değerinden 50 değerine düştü.'],
      ['Trust score down', 'Your trust score went down from 60 to 50.'],
    ],
    [
      'WARNING',
      { messageKey: 'trustChanged', direction: 'increased', previousScore: '50', newScore: '52' },
      ['Güven puanınız yükseldi', 'Güven puanınız 50 değerinden 52 değerine yükseldi.'],
      ['Trust score up', 'Your trust score increased from 50 to 52.'],
    ],
    [
      'SMART_RETURN_PROMPT',
      { messageKey: 'smartReturnPrompt' },
      [
        'Bugün araç kullanacak mısınız?',
        'Araçla çıkıyorsanız dönüş saatinizi seçin; o saatten kısa süre önce evinizin çevresine bakalım.',
      ],
      [
        'Are you driving today?',
        "If you are, choose when you will be back; we'll look around your home shortly before that.",
      ],
    ],
  ])('says in a %s notice with %o what happened and where to look', (type, metadata, inTurkish, inEnglish) => {
    expect(copy(type, metadata, tr)).toEqual({ title: inTurkish[0], body: inTurkish[1] });
    expect(copy(type, metadata, en)).toEqual({ title: inEnglish[0], body: inEnglish[1] });
  });

  it("says that a claim of the user's spot was taken back, and what it had earned", () => {
    const metadata = { messageKey: 'spotClaimUndone', parkingSpotId: SPOT_ID, points: '5' };
    expect(copy('SYSTEM', metadata, tr)).toEqual({
      title: 'Park yeriniz yeniden listelendi',
      body: 'Park yerinizi alan sürücü vazgeçti, park yeriniz yeniden listelendi. Bu alım için kazandığınız 5 puan geri alındı.',
    });
    expect(copy('SYSTEM', { ...metadata, previousScore: '70', newScore: '68' }, en)).toEqual({
      title: 'Your spot is listed again',
      body: 'The driver who claimed your spot took the claim back, so your spot is listed again. The 5 points you earned for that claim were taken back. Your trust score went down from 70 to 68.',
    });
  });

  it('says "1 point" when a decision took or gave one point', () => {
    const one = { points: '1' };
    expect(copy('WARNING', { messageKey: 'moderationPenalty', ...one }, en).body).toBe(
      '1 point was deducted. You can see the decision in My reports.',
    );
    expect(
      copy(
        'WARNING',
        { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION', ...one },
        en,
      ).body,
    ).toBe('The parking spot you shared was rejected by a moderator. 1 point was deducted for it. You can see the reason in My reports and appeal the decision there.');
    expect(copy('SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', ...one }, en).body).toBe(
      'Your appeal was accepted. 1 point was given back.',
    );
    expect(copy('SYSTEM', { messageKey: 'spotClaimUndone', ...one }, en).body).toBe(
      'The driver who claimed your spot took the claim back, so your spot is listed again. The 1 point you earned for that claim was taken back.',
    );
    expect(copy('WARNING', { messageKey: 'moderationPenalty', ...one }, tr).body).toBe(
      '1 puan düşüldü. Kararı Raporlarım sayfasında görebilirsiniz.',
    );
  });

  it.each<[AppNotification['type'], Record<string, string>]>([
    ['WARNING', { messageKey: 'moderationPenalty', points: 'many' }],
    ['WARNING', { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'OTHER', newScore: '1000', previousScore: '9' }],
    ['WARNING', { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'SOMETHING_NEW', points: '5' }],
    ['SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', newScore: '60' }],
    ['SYSTEM', { messageKey: 'spotClaimUndone', points: '-5' }],
    ['WARNING', { messageKey: 'accountSuspended' }],
    ['WARNING', { messageKey: 'pointsDeducted' }],
    ['WARNING', { messageKey: 'pointsDeducted', points: 'many' }],
    ['WARNING', { messageKey: 'trustChanged', previousScore: '60', newScore: '50' }],
    ['WARNING', { messageKey: 'trustChanged', direction: 'decreased', previousScore: '60' }],
  ])('keeps the server text of a %s notice whose facts it cannot read (%o)', (type, metadata) => {
    expect(copy(type, metadata, en)).toEqual({ title: 'Stored title', body: 'Stored body.' });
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
    fireEvent.press(await rowOf('İtiraz güncellemesi'));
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

/** Where the decision notices of #987 lead (app/(main)/notifications.tsx routeFor). */
describe('decision notice links', () => {
  const CASE_ID = '0b8f6c3a-0000-4000-8000-000000000009';

  it.each<[string, AppNotification['type'], Record<string, string>, string, string]>([
    ['a rejection that cost points', 'WARNING', { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'OTHER', deeplink: '/my-spots' }, 'Paylaşımınız reddedildi', '/(main)/(tabs)/my-spots'],
    ['a penalty that names its case', 'WARNING', { messageKey: 'moderationPenalty', caseId: CASE_ID, deeplink: '/reports' }, 'Moderasyon kararı', `/(main)/reports?caseId=${CASE_ID}`],
    ['a penalty without a case', 'WARNING', { messageKey: 'moderationPenalty', deeplink: '/reports' }, 'Moderasyon kararı', '/(main)/reports'],
    ['a loss of points', 'WARNING', { messageKey: 'pointsDeducted', points: '20', deeplink: '/reports' }, 'Puanınız düştü', '/(main)/impact'],
    ['an accepted appeal', 'SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', deeplink: '/reports' }, 'İtiraz güncellemesi', '/(main)/reports'],
    ['a claim taken back', 'SYSTEM', { messageKey: 'spotClaimUndone', parkingSpotId: SPOT_ID, deeplink: `/spots/${SPOT_ID}` }, 'Park yeriniz yeniden listelendi', `/(main)/spots/${SPOT_ID}`],
    ['a claim taken back without its spot', 'SYSTEM', { messageKey: 'spotClaimUndone', deeplink: '/my-spots' }, 'Park yeriniz yeniden listelendi', '/(main)/(tabs)/my-spots'],
  ])('opens %s where it leads', async (_case, type, metadata, title, route) => {
    api.getMyNotifications.mockResolvedValue([notification({ type, metadata })]);
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await rowOf(title));

    expect(mockPush).toHaveBeenCalledWith(route);
  });
});
