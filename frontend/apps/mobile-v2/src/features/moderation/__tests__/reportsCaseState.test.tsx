import { render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ModerationReport } from '@parkio/types';
import ReportsScreen from '../../../../app/(main)/reports';
import { en, tr } from '@/i18n/translations';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi } from '@/services/api';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  moderationApi: {
    getMyReports: jest.fn(),
    getCasesAboutMe: jest.fn(),
    createAppeal: jest.fn(),
  },
}));

const getMyReports = moderationApi.getMyReports as jest.Mock;
const getCasesAboutMe = moderationApi.getCasesAboutMe as jest.Mock;

function report(id: string, description: string, fields: Partial<ModerationReport>): ModerationReport {
  return {
    id,
    reporterUserId: 'user-r',
    targetType: 'PARKING_SPOT',
    targetId: '0b8f6c3a-0000-4000-8000-0000000000f1',
    reason: 'FAKE_PHOTO',
    description,
    caseId: '0b8f6c3a-0000-4000-8000-0000000000c1',
    createdAt: '2026-12-09T10:00:00Z',
    ...fields,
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

/**
 * C24: a sent report says whether the case it opened is closed. Only "CLOSED" reads as closed; an
 * open case, a state this build does not know and an older server's answer without the field read
 * as "case opened", and a report without a case as recorded. Nothing about the outcome.
 */
describe('sent reports: case state', () => {
  beforeEach(() => {
    getCasesAboutMe.mockResolvedValue([]);
  });

  const LABELS = [tr['reports.sent.caseClosed'], tr['reports.sent.caseOpened'], tr['reports.sent.noCase']];

  it.each([
    ['a closed case', { caseState: 'CLOSED' }, tr['reports.sent.caseClosed']],
    ['an open case', { caseState: 'OPEN' }, tr['reports.sent.caseOpened']],
    ['a state this build does not know', { caseState: 'ARCHIVED' }, tr['reports.sent.caseOpened']],
    ['an older server without the state', {}, tr['reports.sent.caseOpened']],
    ['no case', { caseId: null, caseState: null }, tr['reports.sent.noCase']],
  ] as const)('labels a report with %s', async (_name, fields, label) => {
    getMyReports.mockResolvedValue([report('r1', 'Fotoğraf eski', fields)]);
    renderScreen(<ReportsScreen />);

    expect(await screen.findByText(label)).toBeTruthy();
    for (const other of LABELS.filter((text) => text !== label)) {
      expect(screen.queryByText(other)).toBeNull();
    }
  });

  it('names the closed case in both languages', () => {
    expect(tr['reports.sent.caseClosed']).toBe('Vaka kapandı');
    expect(en['reports.sent.caseClosed']).toBe('Case closed');
  });
});
