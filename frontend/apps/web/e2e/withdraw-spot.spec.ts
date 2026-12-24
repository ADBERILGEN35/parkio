import { expect, test, type Locator, type Page, type Route } from '@playwright/test';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const SPOT_ID = '0b8f6c3a-0000-4000-8000-000000000021';
const ADDRESS = 'Kültür Mahallesi, Şehit Nevres Bulvarı No: 14/A, Alsancak, 35220 Konak/İzmir';

const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** The API of a driver with one live spot, which it takes back when asked to. */
async function mockApi(page: Page, locale: 'tr' | 'en') {
  const me = { id: USER_ID, email: 'tester@parkio.dev', status: 'ACTIVE', roles: ['USER'] };
  let spot: Record<string, unknown> = {
    id: SPOT_ID,
    mediaId: '0b8f6c3a-0000-4000-9000-000000000021',
    ownerUserId: USER_ID,
    viewerOwnsSpot: true,
    latitude: 38.4237,
    longitude: 27.1428,
    addressText: ADDRESS,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN', 'HATCHBACK'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'LEGAL',
    violationReasons: [],
    status: 'ACTIVE',
    confidenceScore: 50,
    verificationCount: 0,
    filledReportCount: 0,
    communityWarning: null,
    endReason: null,
    expiresAt: minutesFromNow(50),
    createdAt: minutesFromNow(-10),
    updatedAt: minutesFromNow(-9),
  };
  await page.addInitScript((value) => localStorage.setItem('parkio.locale', value), locale);
  await page.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  await page.route('**/api/v1/**', async (route: Route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/auth/refresh-token') {
      return json({
        accessToken: 'access-user',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2999-01-01T00:00:00Z',
        refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
        user: me,
      });
    }
    if (path === '/auth/me') return json(me);
    if (path === '/notifications/me/unread-count') return json({ count: 0 });
    if (path === '/notifications/me' || path === '/moderation/cases/me') return json([]);
    if (path === '/parking/my-spots') return json([spot]);
    if (path === `/parking/spots/${SPOT_ID}` || path === `/parking/my-spots/${SPOT_ID}`) return json(spot);
    if (path === `/parking/spots/${SPOT_ID}/withdraw`) {
      spot = { ...spot, status: 'EXPIRED', endReason: 'WITHDRAWN_BY_OWNER', expiresAt: minutesFromNow(0) };
      return json({ ...spot, viewerOwnsSpot: undefined });
    }
    return json({ code: 'NOT_MOCKED', message: path }, 404);
  });
}

/** Whole on the screen, free to press, large enough for a finger, and with its words unbroken. */
async function expectReachable(control: Locator) {
  await expect(control).toBeVisible();
  const wrong = await control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const middle = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const broken: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of (node.textContent ?? '').matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1) broken.push(word[0]);
      }
    }
    return [
      box.left < 0 || box.right > window.innerWidth ? `reaches from ${box.left} to ${box.right}` : '',
      box.height < 44 ? `only ${box.height} px high` : '',
      element.contains(middle) ? '' : 'under something else',
      broken.length ? `broken: ${broken.join(', ')}` : '',
    ].filter(Boolean);
  });
  expect(wrong, await control.innerText()).toEqual([]);
}

const words = {
  tr: {
    offer: /^Paylaşımı geri çek/,
    yes: 'Geri çek',
    no: 'İptal',
    done: 'Bu paylaşımı geri çektiniz; yer haritada gösterilmiyor.',
  },
  en: {
    offer: /^Withdraw listing/,
    yes: 'Withdraw',
    no: 'Cancel',
    done: 'You withdrew this listing; it is not on the map.',
  },
};

for (const { size, width, text } of [
  { size: 'a phone 360 px wide', width: 360, text: 16 },
  { size: 'a phone 320 px wide with text at 200 %', width: 320, text: 32 },
]) {
  for (const locale of ['tr', 'en'] as const) {
    for (const { from, path } of [
      { from: 'its page', path: `/spots/${SPOT_ID}` },
      { from: 'the own spots', path: '/my-spots' },
    ]) {
      test(`an own spot can be taken back from ${from} on ${size} (${locale}, PG-2)`, async ({ page }) => {
        const { offer, yes, no, done } = words[locale];
        await page.setViewportSize({ width, height: 640 });
        const session = await page.context().newCDPSession(page);
        await session.send('Page.setFontSizes', { fontSizes: { standard: text, fixed: text } });
        await mockApi(page, locale);
        await page.goto(path);

        const button = page.getByRole('button', { name: offer });
        await button.scrollIntoViewIfNeeded();
        await expectReachable(button);
        await button.press('Enter');

        // The keyboard starts at the answer that changes nothing, which has to be in sight.
        const question = page.getByTestId('withdraw-spot-confirm');
        const keep = question.getByRole('button', { name: no });
        await expect(keep).toBeFocused();
        await expectReachable(keep);
        await page.keyboard.press('Shift+Tab');
        const confirm = question.getByRole('button', { name: yes });
        await expect(confirm).toBeFocused();
        await expectReachable(confirm);
        const sideways = () =>
          page.evaluate(() => {
            const main = document.querySelector('main')!;
            return Math.max(main.scrollWidth - main.clientWidth, document.documentElement.scrollWidth - window.innerWidth);
          });
        expect(await sideways()).toBeLessThanOrEqual(0);
        await page.keyboard.press('Enter');

        await expect(page.getByText(done, { exact: true })).toBeVisible();
        await expect(question).toHaveCount(0);
        await expect(button).toHaveCount(0);
        const next = path === '/my-spots' ? page.getByRole('link', { name: ADDRESS }) : page.locator('main h2[tabindex="-1"]');
        await expect(next).toBeFocused();
        expect(await sideways()).toBeLessThanOrEqual(0);
      });
    }
  }
}
