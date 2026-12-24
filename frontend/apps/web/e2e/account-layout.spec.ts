import { expect, test, type Page, type Route } from '@playwright/test';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';

/** The API of a signed-in driver, of a suspended one, or (`null`) of a visitor. */
async function mockApi(page: Page, status: 'ACTIVE' | 'SUSPENDED' | null, locale: 'tr' | 'en') {
  const me = { id: USER_ID, email: 'tester@parkio.dev', status, roles: ['USER'] };
  await page.addInitScript((value) => localStorage.setItem('parkio.locale', value), locale);
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, httpStatus = 200) =>
      route.fulfill({ status: httpStatus, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/auth/refresh-token' && status) {
      return json({
        accessToken: 'access-user',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2999-01-01T00:00:00Z',
        refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
        user: me,
      });
    }
    if (path === '/auth/refresh-token') return json({ code: 'INVALID_TOKEN', message: 'No session' }, 401);
    if (path === '/auth/me') return json(me);
    if (path === '/users/me') {
      return json({
        id: USER_ID,
        authUserId: USER_ID,
        email: me.email,
        displayName: 'Tester',
        phoneNumber: null,
        city: null,
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (path === '/users/me/preferences') {
      return json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: locale });
    }
    if (path === '/users/me/stats') {
      return json({ trustScore: 72, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 });
    }
    if (path === '/users/me/smart-return') {
      return json({
        enabled: true,
        homeLatitude: 37.7383,
        homeLongitude: 37.0233,
        homeLabel: 'Onikişubat, Kahramanmaraş',
        defaultReturnTime: '18:30:00',
        reminderLeadMinutes: 15,
        lastPromptDate: null,
        todayStatus: 'UNKNOWN',
        todayExpectedReturnAt: null,
        todayReturnCheckCompletedAt: null,
        todayNotificationSentAt: null,
        todayDate: null,
      });
    }
    if (path === '/notifications/me') {
      return json([
        {
          id: 'n1',
          type: 'POINT_EARNED',
          channel: 'IN_APP',
          title: 'Points',
          body: 'You earned points',
          status: 'READ',
          createdAt: '2026-06-11T09:00:00Z',
          readAt: '2026-06-11T09:05:00Z',
          metadata: { points: '10', totalPoints: '10', messageKey: 'pointEarned' },
        },
      ]);
    }
    if (path === '/notifications/me/unread-count') return json({ count: 0 });
    return json({ code: 'NOT_MOCKED', message: path }, 404);
  });
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** An own spot that the automatic check refused. */
const refusedSpot = () => ({
  id: '0b8f6c3a-0000-4000-8000-000000000013',
  mediaId: '0b8f6c3a-0000-4000-9000-000000000013',
  ownerUserId: USER_ID,
  viewerOwnsSpot: true,
  latitude: 38.4237,
  longitude: 27.1428,
  addressText: 'Cumhuriyet Bulvarı No: 142',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'REJECTED',
  confidenceScore: 50,
  verificationCount: 0,
  filledReportCount: 0,
  communityWarning: null,
  expiresAt: null,
  createdAt: minutesAgo(40),
  updatedAt: minutesAgo(30),
  rejection: {
    code: 'IMAGE_TOO_DARK',
    message: null,
    source: 'AI_POLICY',
    rejectedAt: minutesAgo(30),
    rejectedBy: null,
    policyVersion: null,
    moderatorNote: null,
  },
});

/** A plan of today whose check came too late to look. */
const latePlan = () => {
  const now = new Date();
  return {
    enabled: true,
    homeLatitude: 38.4237,
    homeLongitude: 27.1428,
    homeLabel: 'Konak, İzmir',
    defaultReturnTime: '18:30:00',
    reminderLeadMinutes: 15,
    lastPromptDate: null,
    todayStatus: 'LEFT_BY_CAR',
    todayExpectedReturnAt: minutesAgo(90),
    todayReturnCheckCompletedAt: minutesAgo(5),
    todayNotificationSentAt: null,
    todayDate: [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-'),
  };
};

/** In how many lines a text stands. */
const linesOf = (el: Element) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
};

test.describe('Texts and forms of the account pages on narrow screens', () => {
  test('Smart Return keeps its form inside the card with a long home label', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mockApi(page, 'ACTIVE', 'tr');
    await page.goto('/profile?section=smart-return');
    await page.getByRole('button', { name: /ayarları/i }).click();
    const form = page.locator('fieldset');
    await expect(form).toContainText('Onikişubat, Kahramanmaraş');

    const { width, room } = await form.evaluate((el) => {
      const { paddingLeft, paddingRight } = getComputedStyle(el.parentElement!);
      return {
        width: el.getBoundingClientRect().width,
        room: el.parentElement!.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight),
      };
    });
    expect(width).toBeLessThanOrEqual(room);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  });

  for (const [locale, width] of [
    ['tr', 360],
    ['en', 360],
    ['en', 768],
  ] as const) {
    test(`the link for a forgotten password stays in one line (${locale}, ${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page, null, locale);
      await page.goto('/login');
      const link = page.locator('a[href="/forgot-password"]');
      await expect(link).toBeVisible();
      expect(await link.evaluate(linesOf)).toBe(1);
      // The page cuts off what is too wide and the form grows with its row, so neither width says anything here.
      const past = await link.evaluate((el) => {
        const section = el.closest('section')!;
        const end = section.parentElement!.getBoundingClientRect().right;
        return el.getBoundingClientRect().right - (end - parseFloat(getComputedStyle(section).paddingRight));
      });
      expect(past).toBeLessThanOrEqual(0.5);
    });
  }

  for (const width of [360, 390]) {
    test(`every filter of the notifications is in sight at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page, 'ACTIVE', 'en');
      await page.goto('/notifications');
      const filters = page.getByRole('group', { name: 'Filter notifications' }).getByRole('button');
      await expect(filters).toHaveCount(4);
      const rightEdges = await filters.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().right));
      expect(Math.max(...rightEdges)).toBeLessThanOrEqual(width);
    });
  }

  // With text at 200 % (LK-8) a heading and its badge no longer fit into one row of a phone.
  for (const { of, path, card, heading, badge } of [
    {
      of: 'a decision on an own spot',
      path: `/spots/${refusedSpot().id}`,
      card: '[data-testid="moderation-decision-card"]',
      heading: 'header p > span:last-child',
      badge: '[data-testid^="decision-badge-"]',
    },
    {
      of: "today's Smart Return",
      path: '/profile?section=smart-return',
      card: 'section[aria-label*="Akıllı Dönüş"]',
      heading: 'h3',
      badge: 'h3 + span',
    },
  ]) {
    test(`the badge of ${of} covers no heading and stays inside its card with text at 200 %`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 800 });
      const session = await page.context().newCDPSession(page);
      await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
      await mockApi(page, 'ACTIVE', 'tr');
      const json = (data: unknown) => ({ contentType: 'application/json', body: JSON.stringify(data) });
      await page.route(/\/api\/v1\/parking\/(my-)?spots\/[^/]+$/, (route) => route.fulfill(json(refusedSpot())));
      await page.route('**/api/v1/users/me/smart-return', (route) => route.fulfill(json(latePlan())));
      await page.goto(path);
      const shown = page.locator(card);
      await expect(shown.locator(badge)).toBeVisible();

      const place = await shown.evaluate(
        (element, [headingOf, badgeOf]) => {
          const text = element.querySelector(headingOf)!.getBoundingClientRect();
          const mark = element.querySelector(badgeOf)!.getBoundingClientRect();
          const end = element.getBoundingClientRect().right - parseFloat(getComputedStyle(element).paddingRight);
          return {
            coversHeading:
              Math.min(text.right, mark.right) - Math.max(text.left, mark.left) > 0.5 &&
              Math.min(text.bottom, mark.bottom) - Math.max(text.top, mark.top) > 0.5,
            overTheEdge: mark.right > end + 0.5,
          };
        },
        [heading, badge] as const,
      );
      expect(place).toEqual({ coversHeading: false, overTheEdge: false });
    });
  }

  test('the address on the suspended page is not broken in the middle', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await mockApi(page, 'SUSPENDED', 'tr');
    await page.goto('/profile');
    const address = page.locator('a[href^="mailto:"]');
    await expect(address).toBeVisible();
    expect(await address.evaluate(linesOf)).toBe(1);
  });

  test('the mark of the sign-in pages stands on white, not blue on blue', async ({ page }) => {
    await mockApi(page, null, 'en');
    await page.goto('/login');
    const mark = page.locator('aside img');
    await expect(mark).toBeVisible();
    expect(await mark.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
  });
});
