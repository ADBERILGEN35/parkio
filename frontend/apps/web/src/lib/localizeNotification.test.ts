import type { AppNotification } from '@parkio/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { initI18n } from '@/i18n';
import { localizeNotification } from './localizeNotification';

describe('localizeNotification', () => {
  beforeEach(async () => {
    await initI18n('en');
  });

  it('localizes LEVEL_UP from metadata.level', () => {
    const n: AppNotification = {
      id: '1',
      type: 'LEVEL_UP',
      channel: 'IN_APP',
      title: 'Level up!',
      body: 'Congratulations - you reached level 3.',
      metadata: { level: '3', deeplink: '/gamification' },
      status: 'SENT',
      createdAt: '2026-07-14T00:00:00Z',
      readAt: null,
    };

    expect(localizeNotification(n)).toEqual({
      title: 'Level up!',
      body: expect.stringContaining('3'),
    });
  });

  it('localizes SMART_RETURN_PROMPT without metadata', async () => {
    await initI18n('tr');
    const n: AppNotification = {
      id: '2',
      type: 'SMART_RETURN_PROMPT',
      channel: 'IN_APP',
      title: 'Are you driving today?',
      body: 'English body',
      metadata: {},
      status: 'SENT',
      createdAt: '2026-07-14T00:00:00Z',
      readAt: null,
    };

    const copy = localizeNotification(n);
    expect(copy.title).not.toBe('Are you driving today?');
    expect(copy.body).not.toBe('English body');
  });

  it('falls back to stored English for legacy WARNING without messageKey', () => {
    const n: AppNotification = {
      id: '3',
      type: 'WARNING',
      channel: 'IN_APP',
      title: 'Heads up',
      body: 'Legacy free text.',
      metadata: {},
      status: 'SENT',
      createdAt: '2026-07-14T00:00:00Z',
      readAt: null,
    };

    expect(localizeNotification(n)).toEqual({
      title: 'Heads up',
      body: 'Legacy free text.',
    });
  });

  it('localizes accountSuspended WARNING by messageKey', async () => {
    await initI18n('tr');
    const n: AppNotification = {
      id: '4',
      type: 'WARNING',
      channel: 'IN_APP',
      title: 'Heads up',
      body: 'Your account has been suspended by moderation.',
      metadata: { messageKey: 'accountSuspended' },
      status: 'SENT',
      createdAt: '2026-07-14T00:00:00Z',
      readAt: null,
    };

    const copy = localizeNotification(n);
    expect(copy.body).not.toBe(n.body);
    expect(copy.title.length).toBeGreaterThan(0);
  });

  // Rows are stored in the language of the moment they were created; these follow the app's language.
  function stored(type: AppNotification['type'], metadata: Record<string, string>): AppNotification {
    return {
      id: 'stored',
      type,
      channel: 'IN_APP',
      title: 'Stored title',
      body: 'Stored body.',
      metadata,
      status: 'SENT',
      createdAt: '2026-12-09T00:00:00Z',
      readAt: null,
    };
  }

  it('re-renders a trust increase from its scores', () => {
    const copy = localizeNotification(
      stored('POINT_EARNED', {
        messageKey: 'trustIncreased',
        previousScore: '92',
        newScore: '94',
        direction: 'increased',
        deeplink: '/profile',
      }),
    );
    expect(copy).toEqual({
      title: 'Trust score up',
      body: 'Your trust score increased from 92 to 94.',
    });
  });

  it('re-renders a share whose review failed', async () => {
    await initI18n('tr');
    const copy = localizeNotification(
      stored('SYSTEM', { messageKey: 'spotReviewFailed', deeplink: '/my-spots' }),
    );
    expect(copy.title).toBe('Paylaşımınız incelenemedi');
    expect(copy.body).toMatch(/yeniden paylaşabilirsiniz/);
  });

  it('says that a published share is live, and what it earned once the reward has joined', async () => {
    const published = { messageKey: 'spotPublished', parkingSpotId: '0b8f6c3a-0000-0000-0000-000000000001' };
    expect(localizeNotification(stored('SYSTEM', published))).toEqual({
      title: 'Your shared spot is live',
      body: 'The parking spot you shared was published.',
    });
    expect(
      localizeNotification(stored('SYSTEM', { ...published, points: '5', totalPoints: '45' })),
    ).toEqual({
      title: 'Your shared spot is live',
      body: 'The parking spot you shared was published. Points earned: 5.',
    });

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', published))).toEqual({
      title: 'Paylaşımınız yayında',
      body: 'Paylaştığınız park yeri yayınlandı.',
    });
    expect(localizeNotification(stored('SYSTEM', { ...published, points: '5' })).body).toBe(
      'Paylaştığınız park yeri yayınlandı ve 5 puan kazandınız.',
    );
  });

  it.each(['many', '-3', '1e9', ''])(
    'keeps the server text of a published share whose points (%s) it cannot read',
    (points) => {
      expect(localizeNotification(stored('SYSTEM', { messageKey: 'spotPublished', points }))).toEqual({
        title: 'Stored title',
        body: 'Stored body.',
      });
    },
  );

  it('re-renders a rejected share with who decided and the reason', () => {
    const copy = localizeNotification(
      stored('SYSTEM', {
        messageKey: 'spotRejected',
        source: 'AI',
        reasonCode: 'IMAGE_TOO_DARK',
        parkingSpotId: '0b8f6c3a-0000-0000-0000-000000000001',
        deeplink: '/my-spots',
      }),
    );
    expect(copy.title).toBe('Your shared spot was rejected');
    expect(copy.body).toBe(
      'The photo of the parking spot you shared did not pass the automatic check, so the spot was not published. Reason: The photo is too dark to evaluate.',
    );

    const byModerator = localizeNotification(
      stored('SYSTEM', { messageKey: 'spotRejected', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION' }),
    );
    expect(byModerator.body).toBe('The parking spot you shared was rejected by a moderator.');
  });

  it('keeps the server text for a rejection whose decider or reason this build does not know', () => {
    const unknownCode = stored('SYSTEM', { messageKey: 'spotRejected', source: 'AI', reasonCode: 'NEW_CODE' });
    expect(localizeNotification(unknownCode)).toEqual({ title: 'Stored title', body: 'Stored body.' });
    const unknownSource = stored('SYSTEM', { messageKey: 'spotRejected', source: 'ROBOT', reasonCode: 'OTHER' });
    expect(localizeNotification(unknownSource)).toEqual({ title: 'Stored title', body: 'Stored body.' });
  });

  it('re-renders the parking session reminders', async () => {
    await initI18n('tr');
    const copy = localizeNotification(
      stored('SYSTEM', {
        messageKey: 'parkingSessionReminder2',
        stage: 'SECOND',
        action: 'PARKING_SESSION_CONFIRM',
        deeplink: '/map?parkingSession=active',
      }),
    );
    expect(copy.title).toBe('Park oturumu yarın sonlanacak');
  });
});
