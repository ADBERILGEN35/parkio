import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NetworkError } from '@parkio/api-client';
import type { AppNotification, CaseAboutMe } from '@parkio/types';
import ReportsScreen from '../../../../app/(main)/reports';
import NotificationsScreen from '../../../../app/(main)/notifications';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi, notificationsApi } from '@/services/api';

const DECISION_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d1';
const APPEALED_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d2';

const mockParams: { caseId?: string } = {};
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  moderationApi: {
    getMyReports: jest.fn(),
    getCasesAboutMe: jest.fn(),
    createAppeal: jest.fn(),
  },
  notificationsApi: {
    getMyNotifications: jest.fn(),
    markRead: jest.fn(),
  },
}));

const getMyReports = moderationApi.getMyReports as jest.Mock;
const getCasesAboutMe = moderationApi.getCasesAboutMe as jest.Mock;
const createAppeal = moderationApi.createAppeal as jest.Mock;
const getMyNotifications = notificationsApi.getMyNotifications as jest.Mock;
const markRead = notificationsApi.markRead as jest.Mock;

const appealable: CaseAboutMe = {
  id: DECISION_CASE_ID,
  reason: 'SPAM_BEHAVIOR',
  resolutionAction: 'DEDUCT_POINTS',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
};

const appealed: CaseAboutMe = {
  id: APPEALED_CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'REDUCE_TRUST',
  resolvedAt: '2026-06-12T11:00:00Z',
  appealable: false,
  appealStatus: 'OPEN',
};

const PLACEHOLDER = 'Kararın neden hatalı olduğunu açıklayın…';

function renderScreen(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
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
  return client;
}

describe('#667 decisions about the user and their appeals', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete mockParams.caseId;
    getMyReports.mockResolvedValue([]);
    createAppeal.mockImplementation(async ({ caseId }: { caseId: string }) => ({
      id: '0b8f6c3a-0000-4000-8000-0000000000a1',
      appealUserId: '0b8f6c3a-0000-4000-8000-0000000000u1',
      caseId,
      note: null,
      status: 'OPEN',
      resolverModeratorId: null,
      resolutionNote: null,
      createdAt: '2026-06-13T12:00:00Z',
      resolvedAt: null,
    }));
  });

  it('lists the decisions and offers an appeal only where one is possible', async () => {
    getCasesAboutMe.mockResolvedValue([appealable, appealed]);
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));

    expect(await screen.findByText('Puanlarınızdan kesinti yapıldı')).toBeTruthy();
    expect(screen.getByText('Güven puanınız düşürüldü')).toBeTruthy();
    expect(screen.getByText('İtiraz açık')).toBeTruthy();
    expect(screen.getAllByLabelText('İtiraz et')).toHaveLength(1);
  });

  it('opens the appeal of the chosen decision with its case filled in, and submits it', async () => {
    getCasesAboutMe.mockResolvedValue([appealable]);
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));
    fireEvent.press(await screen.findByLabelText('İtiraz et'));

    expect(screen.getByTestId('appeal-case-id')).toHaveTextContent(DECISION_CASE_ID);
    fireEvent.press(screen.getByLabelText('İtirazı gönder'));

    await waitFor(() => expect(createAppeal).toHaveBeenCalledWith({ caseId: DECISION_CASE_ID }));
  });

  it('keeps a typed appeal when the sheet is closed before it is sent, and limits it to 1000 characters', async () => {
    getCasesAboutMe.mockResolvedValue([appealable]);
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));
    fireEvent.press(await screen.findByLabelText('İtiraz et'));
    const field = screen.getByPlaceholderText(PLACEHOLDER);
    expect(field.props.maxLength).toBe(1000);
    fireEvent.changeText(field, 'Fotoğraf o gün çekildi.');
    fireEvent.press(screen.getByTestId('sheet-backdrop'));
    await waitFor(() => expect(screen.queryByTestId('appeal-case-id')).not.toBeOnTheScreen());

    fireEvent.press(screen.getByLabelText('İtiraz et'));
    expect(await screen.findByDisplayValue('Fotoğraf o gün çekildi.')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('İtirazı gönder'));
    await waitFor(() =>
      expect(createAppeal).toHaveBeenCalledWith({ caseId: DECISION_CASE_ID, note: 'Fotoğraf o gün çekildi.' }),
    );
  });

  // MC-08: closed meanwhile, a failure would be said nowhere and the appeal would look sent.
  it('stays open while the appeal is being sent, so that a failure is said', async () => {
    getCasesAboutMe.mockResolvedValue([appealable]);
    let fail: (reason: Error) => void = () => undefined;
    createAppeal.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));
    fireEvent.press(await screen.findByLabelText('İtiraz et'));
    fireEvent.press(screen.getByLabelText('İtirazı gönder'));
    await waitFor(() => expect(createAppeal).toHaveBeenCalledTimes(1));
    fireEvent.press(screen.getByTestId('sheet-backdrop'));
    await act(async () => fail(new NetworkError('offline')));

    expect(screen.getByTestId('appeal-case-id')).toBeTruthy();
    expect(screen.getByText(tr['common.error.network'])).toBeTruthy();
    fireEvent.press(screen.getByTestId('sheet-backdrop'));
    await waitFor(() => expect(screen.queryByTestId('appeal-case-id')).not.toBeOnTheScreen());
  });

  it('shows the error of the decisions list with a retry, not an empty state', async () => {
    getCasesAboutMe.mockRejectedValueOnce(new Error('Network Error'));
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));

    expect(await screen.findByText('Hakkınızdaki kararlar yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText(/Hesabınız veya paylaştığınız park yerleri hakkında/)).toBeNull();
    getCasesAboutMe.mockResolvedValue([appealable]);
    fireEvent.press(screen.getByLabelText('Tekrar dene'));
    expect(await screen.findByText('Puanlarınızdan kesinti yapıldı')).toBeTruthy();
  });

  describe('from a sanction notification to a submitted appeal', () => {
    const decision: AppNotification = {
      id: 'n-decision',
      type: 'SYSTEM',
      channel: 'IN_APP',
      title: 'Güncelleme',
      body: 'Hesabınızla ilgili bir moderasyon vakası sonuçlandırıldı.',
      metadata: { messageKey: 'moderationCaseResolved', caseId: DECISION_CASE_ID, deeplink: '/reports' },
      status: 'SENT',
      createdAt: '2026-06-13T11:00:00Z',
      readAt: null,
    };

    it('the notification opens the appeal of its case', async () => {
      getMyNotifications.mockResolvedValue([decision]);
      markRead.mockResolvedValue({ ...decision, status: 'READ' });
      renderScreen(<NotificationsScreen />);

      fireEvent.press(await screen.findByLabelText(/^Hesabınızla ilgili inceleme bitti\. /));

      expect(mockPush).toHaveBeenCalledWith(`/(main)/reports?caseId=${DECISION_CASE_ID}`);
    });

    it('the notified case opens its appeal, filled in, and the appeal is filed', async () => {
      mockParams.caseId = DECISION_CASE_ID;
      getCasesAboutMe.mockResolvedValue([appealed, appealable]);
      renderScreen(<ReportsScreen />);

      expect(await screen.findByTestId('appeal-case-id')).toHaveTextContent(DECISION_CASE_ID);
      fireEvent.changeText(
        screen.getByPlaceholderText('Kararın neden hatalı olduğunu açıklayın…'),
        'Spam yapmadım',
      );
      fireEvent.press(screen.getByLabelText('İtirazı gönder'));

      await waitFor(() =>
        expect(createAppeal).toHaveBeenCalledWith({ caseId: DECISION_CASE_ID, note: 'Spam yapmadım' }),
      );
    });

    // RVP-6: the list can say meanwhile that no appeal is possible any more.
    it('keeps the form it opened, and the note, when the list is read again', async () => {
      mockParams.caseId = DECISION_CASE_ID;
      getCasesAboutMe.mockResolvedValue([appealable]);
      const client = renderScreen(<ReportsScreen />);
      fireEvent.changeText(
        await screen.findByPlaceholderText('Kararın neden hatalı olduğunu açıklayın…'),
        'Spam yapmadım',
      );

      getCasesAboutMe.mockResolvedValue([{ ...appealable, appealable: false }]);
      const offer = () => screen.queryAllByLabelText('İtiraz et', { includeHiddenElements: true });
      expect(offer()).toHaveLength(1);
      await act(async () => {
        await client.invalidateQueries();
      });
      await waitFor(() => expect(offer()).toHaveLength(0));

      expect(screen.getByTestId('appeal-case-id')).toHaveTextContent(DECISION_CASE_ID);
      expect(screen.getByDisplayValue('Spam yapmadım')).toBeTruthy();
    });

    it('a notified case that was already appealed opens no appeal', async () => {
      mockParams.caseId = APPEALED_CASE_ID;
      getCasesAboutMe.mockResolvedValue([appealed]);
      renderScreen(<ReportsScreen />);

      expect(await screen.findByText('İtiraz açık')).toBeTruthy();
      expect(screen.queryByTestId('appeal-case-id')).toBeNull();
    });
  });
});
