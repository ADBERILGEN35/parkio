import { fireEvent, screen } from '@testing-library/react-native';
import type { AppNotification } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import { notificationsApi } from '@/services/api';
import NotificationsScreen from '../../../../app/(main)/notifications';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: { getMyNotifications: jest.fn(), getMyUnreadCount: jest.fn(async () => ({ count: 0 })) },
}));

const BODY =
  'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Bu nedenle 10 puanınız düşüldü ve güven puanınız azaldı.';

/** MB-27: "Moderasyon" held every notice of the system, the parking reminders too. */
it('finds under "Moderasyon" what the web finds there', async () => {
  const notice = (type: AppNotification['type'], title: string, messageKey: string): AppNotification => ({
    id: title,
    type,
    channel: 'PUSH',
    title,
    body: 'Parkio',
    metadata: { messageKey },
    status: 'READ',
    createdAt: '2026-12-21T09:00:00Z',
    readAt: '2026-12-21T09:30:00Z',
  });
  (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue([
    notice('SYSTEM', 'Hâlâ park hâlinde misiniz?', 'parkingSessionReminder1'),
    notice('SYSTEM', 'Hesabınız yeniden açıldı', 'accountRestored'),
    notice('WARNING', 'Puanınız düşüldü', 'pointsDeducted'),
    notice('POINT_EARNED', 'Puan kazandınız', 'pointEarned'),
  ]);
  renderWithProviders(<NotificationsScreen />);
  expect(await screen.findByText('Hâlâ park hâlinde misiniz?')).toBeOnTheScreen();

  fireEvent.press(screen.getByText('Moderasyon'));

  expect(screen.getByText('Hesabınız yeniden açıldı')).toBeOnTheScreen();
  expect(screen.getByText('Puanınız düşüldü')).toBeOnTheScreen();
  expect(screen.queryByText('Hâlâ park hâlinde misiniz?')).toBeNull();
  expect(screen.queryByText('Puan kazandınız')).toBeNull();
});

/** MC-04: no other screen shows this text, so the row shows all of it and says it. */
it('shows and says the whole text of a notification', async () => {
  const item: AppNotification = {
    id: 'n-1',
    type: 'WARNING',
    channel: 'PUSH',
    title: 'Paylaşımınız reddedildi',
    body: BODY,
    metadata: {},
    status: 'READ',
    createdAt: '2026-12-21T09:00:00Z',
    readAt: '2026-12-21T09:30:00Z',
  };
  (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue([item]);
  renderWithProviders(<NotificationsScreen />);

  expect((await screen.findByText(BODY)).props.numberOfLines).toBeUndefined();
  expect(screen.getByRole('button', { name: `Paylaşımınız reddedildi. ${BODY}` })).toBeOnTheScreen();
});
