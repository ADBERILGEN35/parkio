import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const DRIVER_ID = '0b8f6c3a-0000-4000-8000-0000000000a2';
const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';
const SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000c2';
const DAY = '2026-06-11';
const LONG_EMAIL = 'firstsecondlastname@example.test';

const CASE = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: SPOT_ID,
  reason: 'FAKE_PHOTO',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 0,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: `${DAY}T09:00:00Z`,
  updatedAt: `${DAY}T09:00:00Z`,
  resolvedAt: null,
};

/** One of each kind of work that waits for a decision, and a full page of cases. */
const WAITING_WORK = {
  '/parking/review-queue': [
    {
      id: SPOT_ID,
      mediaId: '0b8f6c3a-0000-4000-8000-0000000000d1',
      latitude: 38.42,
      longitude: 27.14,
      addressText: 'Synthetic Street 1',
      description: null,
      manualLocationEdited: false,
      suitableVehicleTypes: ['SEDAN'],
      parkingContext: 'STREET_PARKING',
      legalStatus: 'UNCERTAIN',
      violationReasons: [],
      status: 'PENDING_REVIEW',
      createdAt: `${DAY}T09:00:00Z`,
      publishableUntil: '2999-01-01T00:00:00Z',
      submittedByYou: false,
    },
  ],
  '/moderation/cases': Array.from({ length: 50 }, (_, index) => ({
    ...CASE,
    id: `0b8f6c3a-0000-4000-8000-0000000001${String(index).padStart(2, '0')}`,
  })),
  '/moderation/appeals': [
    {
      id: '0b8f6c3a-0000-4000-8000-0000000000a1',
      appealUserId: DRIVER_ID,
      caseId: CASE_ID,
      note: 'Synthetic appeal.',
      status: 'OPEN',
      resolverModeratorId: null,
      resolutionNote: null,
      createdAt: `${DAY}T09:30:00Z`,
      resolvedAt: null,
    },
  ],
};

const pageOf = (row: object) => ({ content: [row], page: 0, size: 20, totalElements: 1, totalPages: 1 });

const ANSWERS: Record<string, unknown> = {
  '/admin/dashboard': {
    totalUsers: 1_284_500,
    usersByStatus: { ACTIVE: 1_266_155 },
    verifiedUsers: 1_266_155,
    unverifiedUsers: 18_345,
    registrationsToday: 1_245,
    registrationsLast7Days: 12_845,
    registrationsLast30Days: 84_500,
    verificationConversionRate: 0.98,
    activeSessionCount: 284_500,
  },
  '/admin/security/summary': {
    suspendedUsers: 1_245,
    pendingVerificationUsers: 18_345,
    activeSessionCount: 284_500,
    reuseDetectedSessionCount: 12,
  },
  [`/admin/users/${DRIVER_ID}`]: {
    user: {
      id: DRIVER_ID,
      email: LONG_EMAIL,
      status: 'ACTIVE',
      emailVerified: true,
      roles: ['USER'],
      createdAt: `${DAY}T09:00:00Z`,
      activeSessionCount: 0,
    },
    sessions: [],
    recentAuditEvents: [],
  },
  '/admin/users': { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 },
  '/admin/audit-events': pageOf({
    id: 'event-1',
    occurredAt: `${DAY}T09:00:00Z`,
    actorUserId: USER_ID,
    actorEmail: 'admin@parkio.dev',
    actorRoles: 'ADMIN',
    actionType: 'ADMIN_USER_REACTIVATED',
    targetResourceType: 'AuthUser',
    targetResourceId: DRIVER_ID,
    targetEmail: LONG_EMAIL,
    result: 'SUCCESS',
    reason: 'asked by phone',
    correlationId: 'corr-1',
  }),
  '/waitlist/admin/summary': { pending: 0, confirmed: 1, withdrawn: 0, total: 1 },
  '/waitlist/admin': pageOf({
    id: '0b8f6c3a-0000-4000-8000-0000000000f2',
    email: 'waiting@example.test',
    fullName: null,
    status: 'CONFIRMED',
    locale: 'tr',
    source: 'parkio.dev-landing',
    createdAt: `${DAY}T09:00:00Z`,
    confirmedAt: `${DAY}T09:05:00Z`,
    withdrawnAt: null,
  }),
  '/analytics/overview': {
    totalParkingCreated: 1_284_500,
    totalParkingVerified: 1_184_500,
    totalParkingClaimed: 984_500,
    totalParkingRejected: 84_500,
    totalPointsEarned: 12_284_500,
    totalLevelUps: 84_500,
    totalNotificationsCreated: 2_284_500,
  },
  '/analytics/daily': [{ date: DAY, metricType: 'PARKING_CREATED', eventCount: 12_845, sumValue: 12_845 }],
  '/analytics/points-refunds': [],
  '/analytics/parking': [],
  '/analytics/metrics': [],
  '/moderation/cases': [CASE],
  [`/moderation/cases/${CASE_ID}`]: CASE,
  [`/moderation/cases/${CASE_ID}/reports`]: [],
  [`/moderation/cases/${CASE_ID}/sharer-cases`]: [],
  [`/parking/spots/${SPOT_ID}`]: {
    id: SPOT_ID,
    ownerId: DRIVER_ID,
    latitude: 38.42,
    longitude: 27.14,
    addressText: 'Synthetic Street 1',
    status: 'REJECTED',
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'UNCERTAIN',
    violationReasons: [],
    createdAt: `${DAY}T09:00:00Z`,
    rejection: {
      code: 'LEGACY_POLICY_RESET',
      message: 'Synthetic message.',
      source: 'SYSTEM_MIGRATION',
      rejectedAt: `${DAY}T09:23:42Z`,
      rejectedBy: null,
      policyVersion: 'synthetic-policy',
    },
  },
  '/moderation/appeals': [],
  '/moderation/reports': [],
  '/moderation/spot-reviews': [],
  '/parking/review-queue': [],
  '/notifications/me': [],
  '/notifications/me/unread-count': { count: 0 },
};

/** Opens a page with its own fonts in place: they arrive after the first text and change what is measured. */
async function openWithFonts(page: Page, path: string) {
  await page.goto(path);
  const loaded = await page.evaluate(async () => {
    // Not the stand-in: it is a font of the computer (Arial), and the CI runner has none.
    const own = [...document.fonts].filter((font) => !font.family.includes('Fallback'));
    return (await Promise.all(own.map((font) => font.load()))).length;
  });
  expect(loaded).toBeGreaterThan(0);
}

/** An administrator's session in front of made-up answers; what is not listed answers 404. */
async function openStaffPage(page: Page, path: string, width: number, locale: 'tr' | 'en', own: Record<string, unknown> = {}) {
  const me = { id: USER_ID, email: 'admin@parkio.dev', status: 'ACTIVE', roles: ['ADMIN'] };
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript((value) => localStorage.setItem('parkio.locale', value), locale);
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.route('**/api/v1/**', async (route: Route) => {
    const asked = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (asked === '/auth/refresh-token') {
      return json({
        accessToken: 'access-admin',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2999-01-01T00:00:00Z',
        refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
        user: me,
      });
    }
    if (asked === '/auth/me') return json(me);
    if (asked === '/users/me/preferences') {
      return json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: locale });
    }
    // A promise holds the answer back until it settles.
    if (asked in own) return json(await own[asked]);
    if (asked in ANSWERS) return json(ANSWERS[asked]);
    return json({ code: 'NOT_MOCKED', message: asked }, 404);
  });
  await openWithFonts(page, path);
}

/** Whether the middle of the element's first letters shows: `toBeInViewport` also holds under the fixed navigation. */
const isUncovered = (element: Locator) =>
  element.evaluate((el) => {
    const { left, top, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(left + 4, top + height / 2));
  });

/** By how many pixels the page is wider than the window. */
const pageOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The words of the matched elements that stand in more than one line; a hyphen may end a line. */
const brokenWords = (texts: Locator) =>
  texts.evaluateAll((elements) =>
    elements.flatMap((element) => {
      const broken: string[] = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (const word of (node.textContent ?? '').matchAll(/[^\s-]+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) broken.push(word[0]);
        }
      }
      return broken;
    }),
  );

/** The numbers of the tiles that run over the edge of their box. */
const cutNumbers = (page: Page) =>
  page
    .locator('main p')
    .filter({ hasText: /^[\d.,%+]+$/ })
    .evaluateAll((values) => values.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent));

/** How much wider the shown text of a field is than the room for it. */
const hintOverflow = (field: Locator) =>
  field.evaluate((el: HTMLInputElement | HTMLSelectElement) => {
    const style = getComputedStyle(el);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const text = el instanceof HTMLSelectElement ? el.selectedOptions[0]!.text : el.placeholder;
    // The arrow of a select takes about 20 px of its box.
    const arrow = el instanceof HTMLSelectElement ? 20 : 0;
    const room = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - arrow;
    return Math.ceil(context.measureText(text).width - room);
  });

test.describe('Staff pages on phones and tablets', () => {
  test('the sessions of an account stay inside the page with text at 200 % at 320 px', async ({ page }) => {
    // Chromium's setting "Font size", which moves the root font size and the rem of the media queries.
    const browser = await page.context().newCDPSession(page);
    await browser.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 32 } });
    await openStaffPage(page, `/admin/users/${DRIVER_ID}`, 320, 'tr', {
      [`/admin/users/${DRIVER_ID}`]: {
        ...(ANSWERS[`/admin/users/${DRIVER_ID}`] as object),
        sessions: ['REUSE_DETECTED', 'PASSWORD_CHANGED', null].map((revokedReason, index) => ({
          sessionId: `0b8f6c3a-0000-4000-8000-0000000000d${index}`,
          createdAt: `${DAY}T09:00:00Z`,
          expiresAt: '2027-06-11T09:00:00Z',
          revoked: revokedReason !== null,
          revokedReason,
        })),
      },
    });
    await expect(page.getByText(/PASSWORD_CHANGED/)).toBeVisible();
    expect(await page.locator('main').last().evaluate((main) => main.scrollWidth - main.clientWidth)).toBeLessThanOrEqual(0);
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
  });

  test('the address of an account wraps in the title', async ({ page }) => {
    await openStaffPage(page, `/admin/users/${DRIVER_ID}`, 360, 'tr');
    const title = page.getByRole('heading', { level: 1, name: LONG_EMAIL });
    await expect(title).toBeVisible();
    expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
  });

  for (const width of [360, 640, 768, 820, 1024, 1280]) {
    test(`the numbers stay inside their tiles at ${width} px`, async ({ page }) => {
      await openStaffPage(page, '/admin', width, 'tr');
      await expect(page.getByText('1.284.500')).toHaveCount(2);
      expect(await cutNumbers(page)).toEqual([]);
      await openWithFonts(page, '/admin/analytics');
      await expect(page.getByText('12.284.500')).toBeVisible();
      expect(await cutNumbers(page)).toEqual([]);
    });
  }

  // A spot in the review queue has half an hour for a person's decision: the number has to reach every screen.
  for (const width of [360, 768, 1280]) {
    test(`the work that waits is seen, and reached with the keyboard, at ${width} px`, async ({ page }) => {
      await openStaffPage(page, '/admin', width, 'tr', WAITING_WORK);
      const menu = page.getByRole('link', { name: 'Moderasyon 52+ karar bekliyor' });
      await expect(menu).toBeVisible();
      const tiles = ['İnceleme bekleyen yerler 1', 'Vakalar 50+', 'İtirazlar 1'].map((name) =>
        page.getByRole('link', { name }),
      );
      for (const tile of tiles) await expect(tile).toBeVisible();
      expect(await cutNumbers(page)).toEqual([]);
      for (const link of [menu, ...tiles]) expect(await brokenWords(link)).toEqual([]);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);

      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
      for (const tile of tiles) {
        await page.keyboard.press('Tab');
        await expect(tile).toBeFocused();
      }
      await page.keyboard.press('Enter');
      // Fifty cases stand above the appeals on a phone.
      const appeals = page.getByRole('heading', { name: 'İtirazlar' });
      await expect(appeals).toBeFocused();
      await expect(appeals).toBeInViewport();
      await expect(page.getByText('Synthetic appeal.')).toBeInViewport();
      expect(await isUncovered(appeals)).toBe(true);
    });

    // With fifty cases below it, this heading goes to the upper edge of the window.
    test(`the cases named by a link start below the navigation at ${width} px`, async ({ page }) => {
      await openStaffPage(page, '/admin/moderation#cases', width, 'tr', WAITING_WORK);
      const cases = page.getByRole('heading', { name: 'Vakalar', exact: true });
      await expect(cases).toBeFocused();
      await expect.poll(async () => (await cases.boundingBox())!.y).toBeLessThan(200);
      expect(await isUncovered(cases)).toBe(true);
    });
  }

  test('somebody who scrolled on is not taken to the list that the link named', async ({ page }) => {
    let answerCases = () => {};
    const cases = new Promise((resolve) => (answerCases = () => resolve(WAITING_WORK['/moderation/cases'])));
    await openStaffPage(page, '/admin/moderation#appeals', 360, 'tr', { ...WAITING_WORK, '/moderation/cases': cases });
    const appeals = page.getByRole('heading', { name: 'İtirazlar' });
    await expect(appeals).toBeFocused();
    await expect(page.getByText('Synthetic appeal.')).toBeVisible();
    await page.mouse.move(180, 500);
    await page.mouse.wheel(0, 60);
    await expect.poll(() => page.locator('#main-content').evaluate((main) => main.scrollTop)).toBeGreaterThan(0);

    answerCases();
    await expect(page.getByRole('button', { name: /Sahte fotoğraf/ })).toHaveCount(50);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(appeals).not.toBeInViewport();
  });

  for (const width of [360, 768, 912, 1024, 1280]) {
    test(`the security tiles keep their words and numbers whole at ${width} px`, async ({ page }) => {
      await openStaffPage(page, '/admin/security', width, 'en');
      await expect(page.getByText('18,345')).toBeVisible();
      expect(await cutNumbers(page)).toEqual([]);
      expect(await brokenWords(page.locator('main p'))).toEqual([]);
    });
  }

  for (const [locale, width] of [
    ['tr', 768],
    ['en', 912],
  ] as const) {
    test(`every waitlist filter is on the screen (${locale}, ${width} px)`, async ({ page }) => {
      await openStaffPage(page, '/admin/waitlist', width, locale);
      const dates = page.locator('input[type="datetime-local"]');
      await expect(dates).toHaveCount(4);
      const edges = await page
        .locator('main input, main select, main button')
        .evaluateAll((fields) => fields.map((field) => field.getBoundingClientRect().right));
      expect(Math.max(...edges)).toBeLessThanOrEqual(width);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    });
  }

  test('someone is taken off the waitlist with the keyboard alone, at 360 px', async ({ page }) => {
    const entry = {
      ...(ANSWERS['/waitlist/admin'] as { content: object[] }).content[0],
      id: '0b8f6c3a-0000-4000-8000-0000000000f3',
      email: 'firstsecondlastname.withaverylongsurname@subdomain.example.test',
    };
    const addresses: string[] = [];
    page.on('request', (request) => addresses.push(request.url()));
    await openStaffPage(page, '/admin/waitlist', 360, 'tr', {
      '/waitlist/admin/search': { entry },
      [`/waitlist/admin/${entry.id}/withdraw`]: { status: 'withdrawn' },
    });
    await page.getByLabel('E-posta adresi').focus();
    await page.keyboard.type(entry.email);
    await page.keyboard.press('Enter');
    const remove = page.getByRole('button', { name: 'Listeden çıkar' });
    await expect(remove).toBeVisible();
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);

    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Bu kişi listeden çıkarılsın mı?' });
    await expect(dialog.getByRole('button', { name: 'İptal' })).toBeFocused();
    await expect(dialog.getByRole('button')).toHaveCount(2);
    for (const button of await dialog.getByRole('button').all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    const done = page.getByText(/^Listeden çıkarıldı\./);
    await expect(done).toBeInViewport();
    await expect(done.locator('..')).toBeFocused();
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    expect([...addresses, page.url()].filter((url) => /firstsecond/i.test(url))).toEqual([]);
  });

  test('the search for users has room for its hint on a tablet', async ({ page }) => {
    await openStaffPage(page, '/admin/users', 768, 'tr');
    const search = page.locator('main input').first();
    await expect(search).toBeVisible();
    expect(await hintOverflow(search)).toBeLessThanOrEqual(0);
  });

  for (const [path, width, field] of [
    ['/admin/moderation', 360, 'main select'],
    ['/admin/audit', 768, 'main input'],
  ] as const) {
    test(`the filter hints of ${path} are not cut at ${width} px`, async ({ page }) => {
      await openStaffPage(page, path, width, 'tr');
      await expect(page.locator(field).first()).toBeVisible();
      for (const each of await page.locator(field).all()) {
        expect(await hintOverflow(each)).toBeLessThanOrEqual(0);
      }
    });
  }

  test('a case about the person who shared a spot is opened with the keyboard alone, at 360 px', async ({ page }) => {
    const accountCase = { ...CASE, id: '0b8f6c3a-0000-4000-8000-0000000000c3', targetType: 'USER', targetId: DRIVER_ID };
    const step = {
      caseId: accountCase.id,
      originCaseId: null,
      parkingSpotId: SPOT_ID,
      reason: 'ILLEGAL_OR_RISKY',
      openedBy: '0b8f6c3a-0000-4000-8000-0000000000a3',
      openedAt: `${DAY}T09:30:00Z`,
    };
    await openStaffPage(page, '/admin/moderation', 360, 'tr', {
      '/parking/review-queue': [
        {
          id: SPOT_ID,
          mediaId: '0b8f6c3a-0000-4000-8000-0000000000d1',
          latitude: 38.42,
          longitude: 27.14,
          addressText: 'Synthetic Street 1',
          description: null,
          manualLocationEdited: false,
          suitableVehicleTypes: ['SEDAN'],
          parkingContext: 'STREET_PARKING',
          legalStatus: 'UNCERTAIN',
          violationReasons: [],
          status: 'PENDING_REVIEW',
          createdAt: `${DAY}T09:00:00Z`,
          publishableUntil: '2999-01-01T00:00:00Z',
          submittedByYou: false,
        },
      ],
      [`/moderation/spot-reviews/${SPOT_ID}/sharer-cases`]: accountCase,
      [`/moderation/cases/${accountCase.id}`]: accountCase,
      [`/moderation/cases/${accountCase.id}/reports`]: [],
      [`/moderation/cases/${accountCase.id}/sharer-cases`]: [step],
      [`/moderation/cases/${CASE_ID}/sharer-cases`]: [{ ...step, originCaseId: CASE_ID }],
    });
    const ask = page.getByRole('button', { name: 'Kişi hakkında vaka aç' });
    await expect(ask).toBeVisible();
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    await ask.focus();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Bu yeri paylaşan kişi hakkında vaka açılsın mı?' });
    await expect(dialog.getByRole('combobox', { name: 'Neden' })).toBeFocused();
    await page.keyboard.type('Spam');
    await expect(dialog.getByRole('combobox')).toHaveValue('SPAM_BEHAVIOR');
    for (const button of await dialog.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Vakayı aç' })).toBeFocused();
    await page.route(
      '**/moderation/spot-reviews/*/sharer-cases',
      (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"SERVICE_UNAVAILABLE"}' }),
      { times: 1 },
    );
    await page.keyboard.press('Enter');

    // It failed. The button that waited, disabled, had lost the keyboard: it goes on at the reason.
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByRole('combobox')).toBeFocused();
    await expect(dialog.getByRole('combobox')).toHaveValue('SPAM_BEHAVIOR');
    for (const button of await dialog.getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');

    const detail = page.getByRole('region', { name: 'Vaka detayı' });
    await expect(detail).toBeFocused();
    await expect(detail.getByText(DRIVER_ID)).toBeInViewport();
    await expect(detail.getByRole('list', { name: 'Bir yer nedeniyle açıldı' })).toBeVisible();
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);

    // The other side: the spot's case, with the same step in its list.
    await page.getByRole('button', { name: /Sahte fotoğraf/ }).click();
    const opened = detail.getByRole('list', { name: 'Paylaşan kişi' });
    await expect(opened).toBeVisible();
    expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    expect(await brokenWords(opened.getByRole('button'))).toEqual([]);
  });

  test('the time of a decision is never broken inside a word', async ({ page }) => {
    await openStaffPage(page, '/admin/moderation', 1366, 'en');
    await page.getByRole('button', { name: /Fake photo/ }).click();
    const time = page.getByTestId('decision-metadata').locator('dd').filter({ hasText: /AM|PM/ });
    await expect(time).toBeVisible();
    // As narrow as its words allow, whatever the time zone and the card make of the line.
    await time.evaluate((el) => (el.style.width = 'min-content'));
    expect(await brokenWords(time)).toEqual([]);
  });

  for (const [path, links] of [
    [`/admin/users/${DRIVER_ID}`, 1],
    ['/admin/audit', 2],
    ['/admin/system', 3],
  ] as const) {
    test(`a link beside other text is underlined at ${path}`, async ({ page }) => {
      await openStaffPage(page, path, 360, 'tr');
      // Its colour alone does not set it apart from the text.
      const besideText = page.locator('main a').and(page.locator('xpath=//*[../text()[normalize-space()]]'));
      await expect(besideText).toHaveCount(links);
      const lines = await besideText.evaluateAll((all) => all.map((el) => getComputedStyle(el).textDecorationLine));
      expect(new Set(lines)).toEqual(new Set(['underline']));
    });
  }

  for (const [path, table] of [
    ['/admin/analytics', 'Günlük anlık görüntüler'],
    ['/admin/waitlist', 'Abonelikler'],
  ] as const) {
    test(`the keyboard scrolls the table at ${path}`, async ({ page }) => {
      await openStaffPage(page, path, 360, 'tr');
      const box = page.getByRole('region', { name: table });
      await expect(box).toBeVisible();
      expect(await box.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
      await box.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => box.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    });
  }

  for (const width of [360, 768]) {
    test(`a day of the daily table stands in one line at ${width} px`, async ({ page }) => {
      await openStaffPage(page, '/admin/analytics', width, 'tr');
      const day = page.getByRole('cell', { name: /2026/ }).first();
      await expect(day).toBeVisible();
      const lines = await day.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
      });
      expect(lines).toBe(1);
      expect(await pageOverflow(page)).toBeLessThanOrEqual(0);
    });
  }
});
