// jest.mock calls are hoisted above the imports.
import { addNotificationTapListener } from '@/services/pushNotifications';
jest.mock('@/services/api', () => ({ notificationsApi: {} }));

// The tap that started the app is read with the current, synchronous API (#686).
jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: jest.fn(),
  clearLastNotificationResponse: jest.fn(),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
}));

const Notifications = jest.requireMock('expo-notifications') as {
  getLastNotificationResponse: jest.Mock;
};

describe('Smart Return prompt push (#682)', () => {
  it('opens the Smart Return screen, where today can be planned, changed or answered', async () => {
    // The data notification-service sends for SMART_RETURN_PROMPT: the web deeplink plus the
    // mobile route that NotificationPushPayloadBuilder derives from it.
    Notifications.getLastNotificationResponse.mockReturnValue({
      notification: {
        request: {
          content: {
            data: {
              notificationType: 'SMART_RETURN_PROMPT',
              deeplink: '/profile?section=smart-return',
              route: '/(main)/smart-return',
            },
          },
        },
      },
    });
    const onRoute = jest.fn();

    const unsubscribe = addNotificationTapListener(onRoute);
    await Promise.resolve();
    await Promise.resolve();

    expect(onRoute).toHaveBeenCalledWith('/(main)/smart-return');
    unsubscribe();
  });
});
