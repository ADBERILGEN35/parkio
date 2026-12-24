import type { AppNotification } from '@parkio/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { initI18n } from '@/i18n';
import { isModerationNotification, localizeNotification } from './localizeNotification';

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

    expect(localizeNotification(n)).toEqual({
      title: 'Hesabınız askıya alındı',
      body: 'Kararı Raporlarım sayfasında görebilirsiniz.',
    });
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
      'The photo of the parking spot you shared did not pass the automatic check, so the spot was not published. Reason: The photo is too dark to evaluate. You can share the same place again with a new photo.',
    );

    const byModerator = localizeNotification(
      stored('SYSTEM', { messageKey: 'spotRejected', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION' }),
    );
    // A refusal in the review queue: the spot was never live, so there is nothing to appeal.
    expect(byModerator.body).toBe('The parking spot you shared was rejected by a moderator.');
  });

  // The sentences of the server's push, word for word (PG-3, PG-11).
  it('says what the driver can do after a refusal: a new photo, or the appeal', async () => {
    const refused = { messageKey: 'spotRejected', source: 'AI', reasonCode: 'IMAGE_TOO_DARK' };
    const takenDown = {
      messageKey: 'spotRejected',
      source: 'MODERATOR',
      reasonCode: 'MANUAL_MODERATOR_REJECTION',
      wasPublished: 'true',
    };
    expect(localizeNotification(stored('SYSTEM', takenDown)).body).toBe(
      'The parking spot you shared was rejected by a moderator. You can see the reason in My reports and appeal the decision there.',
    );
    // "Other" names no reason, and the next sentence says where it stands.
    expect(localizeNotification(stored('SYSTEM', { ...takenDown, reasonCode: 'OTHER' })).body).toBe(
      'The parking spot you shared was rejected by a moderator. You can see the reason in My reports and appeal the decision there.',
    );

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', refused)).body).toMatch(
      / Aynı yeri yeni bir fotoğrafla yeniden paylaşabilirsiniz\.$/,
    );
    expect(localizeNotification(stored('SYSTEM', takenDown)).body).toBe(
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.',
    );
  });

  it('keeps the server text for a rejection whose decider or reason this build does not know', () => {
    const unknownCode = stored('SYSTEM', { messageKey: 'spotRejected', source: 'AI', reasonCode: 'NEW_CODE' });
    expect(localizeNotification(unknownCode)).toEqual({ title: 'Stored title', body: 'Stored body.' });
    const unknownSource = stored('SYSTEM', { messageKey: 'spotRejected', source: 'ROBOT', reasonCode: 'OTHER' });
    expect(localizeNotification(unknownSource)).toEqual({ title: 'Stored title', body: 'Stored body.' });
  });

  it("adds that a moderator's rejection was applied after the share had ended", async () => {
    const afterEnd = {
      messageKey: 'spotRejected',
      source: 'MODERATOR',
      reasonCode: 'MANUAL_MODERATOR_REJECTION',
      appliedAfterEnd: 'true',
    };
    expect(localizeNotification(stored('SYSTEM', afterEnd)).body).toBe(
      'The parking spot you shared was rejected by a moderator. The decision was applied after your share had ended.',
    );
    expect(
      localizeNotification(stored('SYSTEM', { ...afterEnd, reasonCode: 'LEGALITY_CONCERN' })).body,
    ).toBe(
      'The parking spot you shared was rejected by a moderator. The decision was applied after your share had ended. Reason: The spot was not published because parking there looks prohibited or risky.',
    );

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', afterEnd)).body).toBe(
      'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Karar, paylaşımınız sona erdikten sonra uygulandı.',
    );
  });

  it('names the points and the trust a rejection with a penalty took', async () => {
    const base = {
      messageKey: 'spotRejectedPenalty',
      source: 'MODERATOR',
      reasonCode: 'MANUAL_MODERATOR_REJECTION',
      parkingSpotId: '0b8f6c3a-0000-0000-0000-000000000001',
      points: '10',
      deeplink: '/my-spots',
    };
    const penalty = { ...base, previousScore: '80', newScore: '72' };
    expect(localizeNotification(stored('WARNING', penalty))).toEqual({
      title: 'Your shared spot was rejected',
      body: 'The parking spot you shared was rejected by a moderator. 10 points were deducted for it. Your trust score decreased from 80 to 72. You can see the reason in My reports and appeal the decision there.',
    });
    expect(
      localizeNotification(
        stored('WARNING', { ...base, appliedAfterEnd: 'true', reasonCode: 'LEGALITY_CONCERN' }),
      ).body,
    ).toBe(
      'The parking spot you shared was rejected by a moderator. The decision was applied after your share had ended. 10 points were deducted for it. Reason: The spot was not published because parking there looks prohibited or risky. You can see the reason in My reports and appeal the decision there.',
    );

    await initI18n('tr');
    expect(localizeNotification(stored('WARNING', penalty))).toEqual({
      title: 'Paylaşımınız reddedildi',
      body: 'Paylaştığınız park yeri bir moderatör tarafından reddedildi. Bu nedenle 10 puan düşüldü. Güven puanınız 80 değerinden 72 değerine düştü. Gerekçesini Raporlarım sayfasında görebilir, karara oradan itiraz edebilirsiniz.',
    });
  });

  it('names what a moderation decision about the account took', async () => {
    const penalty = {
      messageKey: 'moderationPenalty',
      action: 'WARN_USER',
      caseId: '0b8f6c3a-0000-4000-8000-000000000009',
      points: '15',
      previousScore: '60',
      newScore: '50',
      deeplink: '/reports',
    };
    expect(localizeNotification(stored('WARNING', penalty))).toEqual({
      title: 'Moderation decision',
      body: '15 points were deducted. Your trust score decreased from 60 to 50. You can see the decision in My reports.',
    });

    await initI18n('tr');
    expect(localizeNotification(stored('WARNING', penalty))).toEqual({
      title: 'Moderasyon kararı',
      body: '15 puan düşüldü. Güven puanınız 60 değerinden 50 değerine düştü. Kararı Raporlarım sayfasında görebilirsiniz.',
    });
  });

  it('says in the title what happened, as the list and a push show it first', async () => {
    const titles = () =>
      (
        [
          ['SYSTEM', { messageKey: 'moderationCaseResolved' }],
          ['WARNING', { messageKey: 'accountSuspended' }],
          ['SYSTEM', { messageKey: 'accountRestored' }],
          ['WARNING', { messageKey: 'pointsDeducted', points: '5' }],
          ['WARNING', { messageKey: 'trustChanged', previousScore: '80', newScore: '72', direction: 'decreased' }],
          ['WARNING', { messageKey: 'trustChanged', previousScore: '72', newScore: '80', direction: 'increased' }],
        ] as const
      ).map(([type, metadata]) => localizeNotification(stored(type, metadata)).title);
    expect(titles()).toEqual([
      'The review of your account is over',
      'Your account was suspended',
      'Your account is open again',
      'You lost points',
      'Trust score down',
      'Trust score up',
    ]);

    await initI18n('tr');
    expect(titles()).toEqual([
      'Hesabınızla ilgili inceleme bitti',
      'Hesabınız askıya alındı',
      'Hesabınız yeniden açık',
      'Puanınız düştü',
      'Güven puanınız düştü',
      'Güven puanınız yükseldi',
    ]);
  });

  it('names what an accepted appeal gave back', async () => {
    const accepted = {
      messageKey: 'appealAccepted',
      outcome: 'accepted',
      accountRestored: 'true',
      points: '15',
      previousScore: '50',
      newScore: '60',
      deeplink: '/reports',
    };
    expect(localizeNotification(stored('SYSTEM', accepted))).toEqual({
      title: 'Appeal update',
      body: 'Your appeal was accepted. Your account has been restored. 15 points were given back. Your trust score increased from 50 to 60.',
    });
    expect(
      localizeNotification(stored('SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', points: '15' })).body,
    ).toBe('Your appeal was accepted. 15 points were given back.');

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', accepted))).toEqual({
      title: 'İtiraz güncellemesi',
      body: 'İtirazınız kabul edildi. Hesabınız yeniden etkinleştirildi. 15 puanınız iade edildi. Güven puanınız 50 değerinden 60 değerine yükseldi.',
    });
  });

  it('says of an accepted suspension appeal that lifted nothing what was reversed and what still applies', async () => {
    const accepted = {
      messageKey: 'appealAcceptedNotRestored',
      outcome: 'accepted',
      deeplink: '/reports',
    };
    const givenBack = { ...accepted, points: '15', previousScore: '50', newScore: '60' };
    expect(localizeNotification(stored('SYSTEM', accepted))).toEqual({
      title: 'Appeal update',
      body: 'Your appeal was accepted and the suspension decision was reversed. If a later decision has suspended your account, that suspension stays in force.',
    });
    expect(localizeNotification(stored('SYSTEM', givenBack)).body).toBe(
      'Your appeal was accepted and the suspension decision was reversed. 15 points were given back. Your trust score increased from 50 to 60. If a later decision has suspended your account, that suspension stays in force.',
    );

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', accepted))).toEqual({
      title: 'İtiraz güncellemesi',
      body: 'İtirazınız kabul edildi ve askıya alma kararı geri alındı. Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar geçerliliğini koruyor.',
    });
    expect(localizeNotification(stored('SYSTEM', givenBack)).body).toBe(
      'İtirazınız kabul edildi ve askıya alma kararı geri alındı. 15 puanınız iade edildi. Güven puanınız 50 değerinden 60 değerine yükseldi. Hesabınız daha sonra verilmiş başka bir kararla askıya alındıysa, o karar geçerliliğini koruyor.',
    );
  });

  it("says that a claim of the user's spot was taken back, and what it had earned", async () => {
    const undone = {
      messageKey: 'spotClaimUndone',
      parkingSpotId: '0b8f6c3a-0000-0000-0000-000000000001',
      points: '5',
      deeplink: '/spots/0b8f6c3a-0000-0000-0000-000000000001',
    };
    expect(localizeNotification(stored('SYSTEM', undone))).toEqual({
      title: 'Your spot is listed again',
      body: 'The driver who claimed your spot took the claim back, so your spot is listed again. The 5 points you earned for that claim were taken back.',
    });

    await initI18n('tr');
    expect(localizeNotification(stored('SYSTEM', { ...undone, previousScore: '70', newScore: '68' }))).toEqual({
      title: 'Park yeriniz yeniden listelendi',
      body: 'Park yerinizi alan sürücü vazgeçti, park yeriniz yeniden listelendi. Bu alım için kazandığınız 5 puan geri alındı. Güven puanınız 70 değerinden 68 değerine düştü.',
    });
  });

  it.each([
    ['WARNING', { messageKey: 'moderationPenalty', points: 'many' }],
    ['WARNING', { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'OTHER', newScore: '1000', previousScore: '9' }],
    ['WARNING', { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'NEW_CODE', points: '5' }],
    ['SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', newScore: '60' }],
    ['SYSTEM', { messageKey: 'appealAcceptedNotRestored', outcome: 'accepted', points: 'many' }],
    ['SYSTEM', { messageKey: 'appealAcceptedNotRestored', outcome: 'accepted', newScore: '60' }],
    ['SYSTEM', { messageKey: 'spotClaimUndone', points: '-5' }],
  ] as const)('keeps the server text of a %s notice whose facts it cannot read (%o)', (type, metadata) => {
    expect(localizeNotification(stored(type, metadata as Record<string, string>))).toEqual({
      title: 'Stored title',
      body: 'Stored body.',
    });
  });

  it('says "1 point" when a decision took or gave one point', async () => {
    const one = { points: '1' };
    expect(localizeNotification(stored('WARNING', { messageKey: 'moderationPenalty', ...one })).body).toBe(
      '1 point was deducted. You can see the decision in My reports.',
    );
    expect(
      localizeNotification(
        stored('WARNING', {
          messageKey: 'spotRejectedPenalty',
          source: 'MODERATOR',
          reasonCode: 'MANUAL_MODERATOR_REJECTION',
          ...one,
        }),
      ).body,
    ).toBe(
      'The parking spot you shared was rejected by a moderator. 1 point was deducted for it. You can see the reason in My reports and appeal the decision there.',
    );
    expect(
      localizeNotification(stored('SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted', ...one })).body,
    ).toBe('Your appeal was accepted. 1 point was given back.');
    expect(localizeNotification(stored('SYSTEM', { messageKey: 'spotClaimUndone', ...one })).body).toBe(
      'The driver who claimed your spot took the claim back, so your spot is listed again. The 1 point you earned for that claim was taken back.',
    );

    await initI18n('tr');
    expect(localizeNotification(stored('WARNING', { messageKey: 'moderationPenalty', ...one })).body).toBe(
      '1 puan düşüldü. Kararı Raporlarım sayfasında görebilirsiniz.',
    );
  });

  it.each([
    ['en', '1,234', '12,345'],
    ['tr', '1.234', '12.345'],
  ] as const)('groups the digits of points as the app does everywhere (%s)', async (language, points, total) => {
    await initI18n(language);
    const many = { points: '1234' };
    const penalty = { messageKey: 'spotRejectedPenalty', source: 'MODERATOR', reasonCode: 'MANUAL_MODERATOR_REJECTION' };
    const rows = [
      ['POINT_EARNED', { messageKey: 'pointEarned', totalPoints: '12345' }],
      ['WARNING', { messageKey: 'pointsDeducted' }],
      ['WARNING', { messageKey: 'moderationPenalty' }],
      ['WARNING', penalty],
      ['SYSTEM', { messageKey: 'appealAccepted', outcome: 'accepted' }],
      ['SYSTEM', { messageKey: 'spotClaimUndone' }],
      ['SYSTEM', { messageKey: 'spotPublished' }],
    ] as const;
    for (const [type, metadata] of rows) {
      const { body } = localizeNotification(stored(type, { ...metadata, ...many }));
      expect(body, metadata.messageKey).toContain(points);
      expect(body, metadata.messageKey).not.toMatch(/1234|12345/);
    }
    expect(localizeNotification(stored('POINT_EARNED', { ...many, totalPoints: '12345' })).body).toContain(total);
    // Without a total the points earned are the total.
    expect(localizeNotification(stored('POINT_EARNED', many)).body.split(points)).toHaveLength(3);
  });

  it('keeps points it cannot read as the server wrote them', () => {
    expect(localizeNotification(stored('POINT_EARNED', { points: '+1234', totalPoints: 'n/a' })).body).toBe(
      'Points earned: +1234. Total: n/a.',
    );
    expect(localizeNotification(stored('WARNING', { messageKey: 'pointsDeducted', points: '-1234' })).body).toBe(
      'Points deducted: -1234. Your point history shows why.',
    );
  });

  it('files an accepted appeal under Moderation, and a claim taken back not', () => {
    expect(isModerationNotification(stored('SYSTEM', { messageKey: 'appealAccepted' }))).toBe(true);
    expect(isModerationNotification(stored('SYSTEM', { messageKey: 'appealAcceptedNotRestored' }))).toBe(true);
    expect(isModerationNotification(stored('SYSTEM', { messageKey: 'spotClaimUndone' }))).toBe(false);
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

  it('speaks of the home area in the words of the push, with its ending in Turkish (AY-24)', async () => {
    await initI18n('tr');
    expect(localizeNotification(stored('SMART_RETURN_AVAILABLE', {})).body).toBe(
      'Kayıtlı ev alanınızın yakınında park yeri şu an müsait olabilir.',
    );
  });
});
