import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { ValidationError } from '@parkio/api-client';
import { renderWithProviders } from '@/test/renderWithProviders';
import * as api from '@/services/api';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getSmartReturn: jest.fn(),
    updateSmartReturnSettings: jest.fn(),
    smartReturnLeftByCar: jest.fn(),
    smartReturnNotByCar: jest.fn(),
    updateSmartReturnTime: jest.fn(),
    cancelSmartReturnToday: jest.fn(),
  },
}));

jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef(() => <ReactNative.View testID="map-surface" />),
  };
});

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
}));


const usersApi = api.usersApi as unknown as Record<string, jest.Mock>;

// 08:00 local on the test day, so 18:30 is still ahead in any runner time zone.
const todayAt = (hours: number, minutes: number) => new Date(2026, 10, 30, hours, minutes).toISOString();

const settings = (overrides: Partial<SmartReturnSettings> = {}): SmartReturnSettings => ({
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Ev',
  defaultReturnTime: '18:30:00',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
  ...overrides,
});

async function renderToday(initial: SmartReturnSettings) {
  usersApi.getSmartReturn.mockResolvedValue(initial);
  const view = renderWithProviders(<SmartReturnScreen />);
  const card = await view.findByTestId('smart-return-today');
  return { view, today: () => within(view.getByTestId('smart-return-today')), card };
}

describe('Smart Return screen: today (#682 SHARE-10)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 8, 0, 0) });
    usersApi.smartReturnLeftByCar.mockImplementation(async ({ expectedReturnAt }: { expectedReturnAt: string }) =>
      settings({ todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: expectedReturnAt }),
    );
    usersApi.updateSmartReturnTime.mockImplementation(async ({ expectedReturnAt }: { expectedReturnAt: string }) =>
      settings({ todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: expectedReturnAt }),
    );
    usersApi.smartReturnNotByCar.mockResolvedValue(settings({ todayStatus: 'NOT_BY_CAR' }));
    usersApi.cancelSmartReturnToday.mockResolvedValue(settings({ todayStatus: 'CANCELLED' }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("plans today's return from the saved time", async () => {
    const { today } = await renderToday(settings());

    expect(today().getByText('Bugün araçla mı çıktınız?')).toBeTruthy();
    fireEvent.press(today().getByText('Evet, dönüşü planla'));
    expect(today().getByText('18:30')).toBeTruthy();
    fireEvent.press(today().getByLabelText('15 dakika geç'));
    fireEvent.press(today().getByText('Dönüş saatini kaydet'));

    await waitFor(() => expect(today().getByText('Akıllı Dönüş 18:45')).toBeTruthy());
    expect(usersApi.smartReturnLeftByCar).toHaveBeenCalledWith({ expectedReturnAt: todayAt(18, 45) });
    expect(today().getByText('Saati değiştir')).toBeTruthy();
  });

  // MPROF-10: the steppers say what they do, not "-15" and "+15".
  it('names the time steppers of the default return time', async () => {
    const { view } = await renderToday(settings());

    expect(view.getByLabelText('15 dakika erken')).toBeTruthy();
    expect(view.getByLabelText('15 dakika geç')).toBeTruthy();
    expect(view.queryByLabelText('-15')).toBeNull();
  });

  it('answers "not by car"', async () => {
    const { today } = await renderToday(settings());

    fireEvent.press(today().getByText('Araçla değil'));

    await waitFor(() => expect(today().getByText('Bugün araçla çıkmadığınızı belirttiniz.')).toBeTruthy());
    expect(usersApi.smartReturnNotByCar).toHaveBeenCalledTimes(1);
    expect(today().getByText('Araçla çıktım')).toBeTruthy();
  });

  it("changes today's time with the return-time call", async () => {
    const { today } = await renderToday(
      settings({ todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: todayAt(18, 30) }),
    );

    expect(today().getByText('Akıllı Dönüş 18:30')).toBeTruthy();
    fireEvent.press(today().getByText('Saati değiştir'));
    fireEvent.press(today().getByLabelText('15 dakika geç'));
    fireEvent.press(today().getByText('Dönüş saatini kaydet'));

    await waitFor(() => expect(today().getByText('Akıllı Dönüş 18:45')).toBeTruthy());
    expect(usersApi.updateSmartReturnTime).toHaveBeenCalledWith({ expectedReturnAt: todayAt(18, 45) });
    expect(usersApi.smartReturnLeftByCar).not.toHaveBeenCalled();
  });

  // PG-12
  it('says after the check that nothing was free, instead of announcing a reminder', async () => {
    const { today } = await renderToday(
      settings({
        todayStatus: 'LEFT_BY_CAR',
        todayExpectedReturnAt: todayAt(18, 30),
        todayReturnCheckCompletedAt: todayAt(18, 15),
      }),
    );

    expect(today().getByText('Evinizin çevresine baktık, boş yer yoktu (18:15).')).toBeTruthy();
    expect(today().queryByText(/dk önce/)).toBeNull();
  });

  it("cancels today's plan and offers to plan again", async () => {
    const { today } = await renderToday(
      settings({ todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: todayAt(18, 30) }),
    );

    fireEvent.press(today().getByText('Bugünü iptal et'));

    await waitFor(() => expect(today().getByText('Bugünün planı iptal edildi.')).toBeTruthy());
    expect(usersApi.cancelSmartReturnToday).toHaveBeenCalledTimes(1);
    expect(today().getByText('Evet, dönüşü planla')).toBeTruthy();
  });

  it('plans after all, after "not by car"', async () => {
    const { today } = await renderToday(settings({ todayStatus: 'NOT_BY_CAR' }));

    fireEvent.press(today().getByText('Araçla çıktım'));
    fireEvent.press(today().getByText('Dönüş saatini kaydet'));

    await waitFor(() => expect(today().getByText('Akıllı Dönüş 18:30')).toBeTruthy());
    expect(usersApi.smartReturnLeftByCar).toHaveBeenCalledWith({ expectedReturnAt: todayAt(18, 30) });
  });

  it('shows a refused time in Turkish and keeps the picker open', async () => {
    usersApi.smartReturnLeftByCar.mockRejectedValue(
      new ValidationError(400, {
        code: 'INVALID_REQUEST',
        message: 'expectedReturnAt must be in the future',
        traceId: 't',
        timestamp: '2026-11-30T08:00:00Z',
      }),
    );
    const { today } = await renderToday(settings());

    fireEvent.press(today().getByText('Evet, dönüşü planla'));
    fireEvent.press(today().getByText('Dönüş saatini kaydet'));

    await waitFor(() =>
      expect(today().getByText('Seçtiğiniz saat geçti. İleri bir saat seçin.')).toBeTruthy(),
    );
    expect(today().queryByText(/expectedReturnAt/)).toBeNull();
    expect(today().getByText('Dönüş saatini kaydet')).toBeTruthy();
  });
});

describe('Smart Return screen across the local day boundary (#717)', () => {
  // The plan of the 29th, as fetched that evening. Device-local times throughout.
  const plan29th = settings({
    lastPromptDate: '2026-11-29',
    todayStatus: 'LEFT_BY_CAR',
    todayExpectedReturnAt: new Date(2026, 10, 29, 18, 30).toISOString(),
    todayDate: '2026-11-29',
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("opened by a push the next morning, asks about today instead of showing yesterday's plan", async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 8, 0, 0) });
    // Settings cached before midnight still hold the plan of the 29th.
    const { today } = await renderToday(plan29th);

    expect(today().getByText('Bugün araçla mı çıktınız?')).toBeTruthy();
    expect(today().queryByText('Akıllı Dönüş 18:30')).toBeNull();
  });

  it('rolls an open screen over to the new day at local midnight', async () => {
    jest.useFakeTimers({ now: new Date(2026, 10, 29, 23, 59, 30) });
    const { today } = await renderToday(plan29th);
    expect(today().getByText('Akıllı Dönüş 18:30')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(31_000);
    });

    await waitFor(() => expect(today().getByText('Bugün araçla mı çıktınız?')).toBeTruthy());
    expect(today().queryByText('Akıllı Dönüş 18:30')).toBeNull();
  });
});

describe('Smart Return screen: home label', () => {
  beforeEach(() => jest.clearAllMocks());

  it('clears a stored label that the user emptied', async () => {
    usersApi.getSmartReturn.mockResolvedValue(settings({ homeLabel: 'Synthetic home' }));
    usersApi.updateSmartReturnSettings.mockResolvedValue(settings({ homeLabel: null }));
    const view = renderWithProviders(<SmartReturnScreen />);
    fireEvent.press(await view.findByText('Haritadan seç'));
    fireEvent.changeText(view.getByDisplayValue('Synthetic home'), '   ');
    // The home picker is the last modal on the screen.
    fireEvent.press(view.getAllByText('Kaydet').at(-1)!);
    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1));
    expect(usersApi.updateSmartReturnSettings.mock.calls[0][0]).toMatchObject({ homeLabel: '' });
  });
});
