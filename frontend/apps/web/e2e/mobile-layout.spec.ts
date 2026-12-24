import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { E2E_PASSWORD } from './fixtures/credentials';

const PASSWORD = E2E_PASSWORD;
const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';

const user = {
  id: USER_ID,
  email: 'tester@parkio.dev',
  status: 'ACTIVE',
  roles: ['USER'],
};

function authResponse() {
  return {
    accessToken: 'access-user',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    refreshTokenExpiresAt: '2999-01-01T00:00:00Z',
    user,
  };
}

async function installMocks(page: Page) {
  // A fresh browser holds no session: the refresh answers 401 until the test signs in. A session
  // here would send the visitor on from the sign-in page (D-D6), and the test signs in there.
  let signedIn = false;
  await page.route(/openstreetmap\.org|api\.maptiler\.com|fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );

  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname.replace(/^\/api\/v1/, '');
    const json = (data: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

    if (method === 'POST' && path === '/auth/refresh-token') {
      if (signedIn) return json(authResponse());
      return json({ code: 'INVALID_TOKEN', message: 'No session', traceId: 'e2e-mobile-layout' }, 401);
    }
    if (method === 'POST' && path === '/auth/login') {
      signedIn = true;
      return json(authResponse());
    }
    if (method === 'GET' && path === '/auth/me') return json(user);
    if (method === 'GET' && path === '/notifications/me') {
      return json([
        {
          id: 'n1',
          type: 'POINT_EARNED',
          channel: 'IN_APP',
          title: 'Points',
          body: 'You earned points',
          status: 'UNREAD',
          createdAt: '2026-06-11T09:00:00Z',
          readAt: null,
          metadata: { points: '10', totalPoints: '10', messageKey: 'pointEarned' },
        },
      ]);
    }
    if (method === 'GET' && path === '/notifications/me/unread-count') return json({ count: 1 });
    if (method === 'GET' && path === '/users/me/vehicle') {
      return json({ vehicleType: 'SEDAN', plate: '35PK123' });
    }
    if (method === 'GET' && path === '/parking/spots/nearby') return json([]);
    if (method === 'GET' && path === '/parking/spots/mine') return json([]);
    if (method === 'GET' && path === '/geocoding/search') return json({ results: [] });
    if (method === 'GET' && path === '/users/me') {
      return json({
        id: USER_ID,
        authUserId: USER_ID,
        email: 'tester@parkio.dev',
        displayName: 'Very Long Display Name For Overflow Checks',
        phoneNumber: null,
        city: 'Istanbul',
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      });
    }
    if (method === 'GET' && path === '/users/me/stats') {
      return json({ trustScore: 72, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 });
    }
    if (method === 'GET' && path === '/users/me/preferences') {
      return json({ preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: null });
    }
    if (method === 'GET' && path === '/gamification/leaderboard') {
      return json([{ rank: 1, userId: USER_ID, totalPoints: 10, currentLevel: 1 }]);
    }
    if (method === 'GET' && path === '/gamification/me/progress') {
      return json({
        userId: USER_ID,
        totalPoints: 10,
        currentLevel: 1,
        updatedAt: '2026-06-11T09:00:00Z',
      });
    }
    if (method === 'GET' && path === '/gamification/me/level') {
      return json({
        userId: USER_ID,
        currentLevel: 1,
        totalPoints: 10,
        currentLevelMinPoints: 0,
        nextLevelMinPoints: 100,
        pointsToNextLevel: 90,
      });
    }
    if (method === 'GET' && path === '/gamification/me/points') {
      return json({ userId: USER_ID, totalPoints: 10, recentTransactions: [] });
    }
    if (method === 'GET' && path === '/gamification/me/access-policy') {
      return json({
        userId: USER_ID,
        currentLevel: 1,
        searchRadiusMeters: 1000,
        resultLimit: 10,
        dailyViewLimit: 50,
        verifiedSpotPriority: false,
        notificationPriority: false,
      });
    }
    if (method === 'GET' && path === '/gamification/levels') {
      return json([
        {
          level: 1,
          minPoints: 0,
          maxPoints: 99,
          searchRadiusMeters: 1000,
          resultLimit: 10,
          dailyViewLimit: 50,
          verifiedSpotPriority: false,
          notificationPriority: false,
        },
      ]);
    }
    if (method === 'GET' && /^\/users\/[^/]+\/public-profile$/.test(path)) {
      return json({
        userId: USER_ID,
        displayName: 'Test Driver',
        city: 'Izmir',
        trustBand: 'TRUSTED',
        currentLevel: 1,
        memberSince: '2026-01-01T00:00:00Z',
      });
    }

    return json({ code: 'NOT_MOCKED', message: `Unmocked ${method} ${path}` }, 500);
  });
}

async function login(page: Page) {
  await page.goto('/login');
  await page.evaluate(() => localStorage.clear());
  await page.locator('input[autocomplete="email"]').fill(user.email);
  await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /Giriş yap|Sign in/i }).click();
  await expect(page).toHaveURL(/\/map$/);
}

async function assertNoDocumentOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
    };
  });
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function assertNoIconTokenLeak(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(/(?:\+)?__[A-Z0-9]+(?:__[A-Z0-9]+)*__/);
  expect(text).not.toMatch(/\bADD_LOCATION_ALT\b|\bPERSON_PIN_CIRCLE\b/);
  // An icon's ligature name shows as upper-case text when a label's text-transform reaches it.
  // Check the icons themselves: the copy may be upper-case by design (the "Settings" eyebrow).
  const transformedIcons = await page
    .locator('.material-symbols-outlined')
    .evaluateAll((icons) =>
      icons
        .filter((icon) => getComputedStyle(icon).textTransform !== 'none')
        .map((icon) => icon.textContent),
    );
  expect(transformedIcons).toEqual([]);
}

async function assertCompactTopOffset(page: Page) {
  await expect(page.locator('main h1').first()).toBeVisible();
  const metrics = await page.evaluate(() => {
    const main = document.querySelector('main');
    const heading = document.querySelector('main h1');
    if (!main || !heading) return null;
    const mainStyles = getComputedStyle(main);
    const headingTop = heading.getBoundingClientRect().top;
    return {
      paddingTop: parseFloat(mainStyles.paddingTop || '0'),
      headingTop,
    };
  });
  expect(metrics).not.toBeNull();
  // Mobile must not reserve the desktop header (64px) as unused padding.
  expect(metrics!.paddingTop).toBeLessThan(8);
  // Content should start near the top of the shell (allow compact page py-lg).
  expect(metrics!.headingTop).toBeLessThan(120);
}

const MOBILE_VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
] as const;

test.describe('Mobile layout integrity', () => {
  test.beforeEach(async ({ page }) => {
    await installMocks(page);
  });

  for (const viewport of MOBILE_VIEWPORTS) {
    test(`critical routes stay in-bounds at ${viewport.width}x${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await login(page);

      const routes = ['/my-spots', '/upload', '/leaderboard', '/profile', '/notifications', '/gamification'];
      for (const path of routes) {
        await page.goto(path);
        await expect(page).toHaveURL(new RegExp(`${path}$`));
        await assertCompactTopOffset(page);
        await assertNoDocumentOverflow(page);
        await assertNoIconTokenLeak(page);
      }
    });
  }

  test('profile tabs stay reachable and heading has intentional focus style', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page);
    await page.goto('/profile');

    const tablist = page.getByRole('tablist');
    await expect(tablist).toBeVisible();
    await expect(page.getByRole('tab').first()).toBeVisible();
    await assertNoDocumentOverflow(page);

    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toBeVisible();
    // RouteAccessibility focuses h1 briefly; assert intentional non-keyboard style.
    const focusStyles = await heading.evaluate((el) => {
      el.classList.add('parkio-route-focus');
      el.setAttribute('tabindex', '-1');
      el.focus({ preventScroll: true });
      const cs = getComputedStyle(el);
      return { style: cs.outlineStyle, color: cs.outlineColor, width: cs.outlineWidth };
    });
    // Chromium treats scripted focus as :focus-visible; ensure we never keep UA black.
    const isBlack =
      focusStyles.color === 'rgb(0, 0, 0)' || focusStyles.color.startsWith('rgba(0, 0, 0');
    expect(isBlack).toBe(false);
  });

  test('profile does not move when its data arrives', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page);
    // Sum of layout shifts not caused by input, from the first paint of the next load.
    await page.addInitScript(() => {
      const w = window as unknown as { __shift: number };
      w.__shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) {
          if (!entry.hadRecentInput) w.__shift += entry.value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    // The profile and the numbers arrive well after the page has painted.
    const late = (body: unknown) => async (route: Route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    };
    await page.route(
      '**/api/v1/users/me',
      late({
        id: USER_ID,
        authUserId: USER_ID,
        email: user.email,
        displayName: 'Test Driver',
        phoneNumber: null,
        city: 'Istanbul',
        status: 'ACTIVE',
        createdAt: '2026-01-01T09:00:00Z',
      }),
    );
    await page.route(
      '**/api/v1/users/me/stats',
      late({ trustScore: 72, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 }),
    );

    await page.goto('/profile');
    await expect(page.getByRole('heading', { level: 2, name: 'Test Driver' })).toBeVisible();
    await expect(page.getByLabel(/Görünen ad|Display name/)).toHaveValue('Test Driver');
    await page.waitForTimeout(300);

    const shift = await page.evaluate(() => (window as unknown as { __shift: number }).__shift);
    expect(shift).toBeLessThan(0.02);
  });

  test('every profile tab and the gamification hero fit uncut at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page);
    await page.goto('/profile');

    const tabs = page.getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    const tabBoxes = await tabs.evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        const label = el.lastElementChild as HTMLElement;
        return {
          inView: box.left >= 0 && box.right <= window.innerWidth,
          cut: label.scrollWidth > label.clientWidth + 1 || label.scrollHeight > label.clientHeight + 1,
        };
      }),
    );
    expect(tabBoxes.length).toBeGreaterThan(3);
    expect(tabBoxes.filter((tab) => !tab.inView || tab.cut)).toEqual([]);

    await page.goto('/gamification');
    const tileLabel = page.getByText(/^(Sonraki seviyeye kalan puan|Points to next)$/);
    await expect(tileLabel).toBeVisible();
    expect(await tileLabel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // The level text beside the circle keeps room for whole words instead of one word per line.
    const levelColumn = page.getByRole('heading', { level: 2, name: /^(Seviye|Level) 1$/ }).locator('..');
    expect((await levelColumn.boundingBox())!.width).toBeGreaterThanOrEqual(150);
    await assertNoDocumentOverflow(page);
  });

  test('profile buttons are a 44 px touch target at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page);

    const sections = [
      { id: 'account', ready: /Şifreyi değiştir|Change password/ },
      { id: 'vehicle', ready: /Aracı kaydet|Save vehicle/ },
      { id: 'notifications', ready: /Tercihleri kaydet|Save preferences/ },
    ];
    const short: string[] = [];
    let measured = 0;
    for (const section of sections) {
      await page.goto(`/profile?section=${section.id}`);
      await expect(page.getByRole('button', { name: section.ready })).toBeVisible();
      // The shared pill Button, not the tabs, chips or the icons inside fields.
      const boxes = await page.locator('main button.rounded-full.px-lg.py-sm').evaluateAll((els) =>
        els
          .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
          .map((el) => ({ name: el.textContent?.trim() ?? '', height: el.getBoundingClientRect().height })),
      );
      measured += boxes.length;
      short.push(...boxes.filter((box) => box.height < 43.5).map((box) => `${section.id}: ${box.name} ${box.height}px`));
    }
    expect(measured).toBeGreaterThanOrEqual(5);
    expect(short).toEqual([]);
  });

  test('the buttons of a parking history row keep their words in one line, inside the button', async ({ page }) => {
    await page.route('**/api/v1/parking/sessions/history**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [
            {
              id: '0b8f6c3a-0000-0000-0000-0000000000a1',
              status: 'COMPLETED',
              parkingSource: 'MANUAL',
              latitude: 38.42,
              longitude: 27.14,
              startedAt: '2026-06-11T09:00:00Z',
              endedAt: '2026-06-11T10:00:00Z',
              estimatedFee: null,
              lastConfirmedAt: null,
              completionType: 'MANUAL',
            },
          ],
          nextCursor: null,
        }),
      }),
    );
    await login(page);
    await page.goto('/profile?section=parking-history');
    const row = page.getByTestId('parking-history-open-maps').locator('..');
    await expect(row).toBeVisible();
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 740 });
      const wrong = await row.getByRole('button').evaluateAll((buttons) =>
        buttons
          .map((button) => {
            const words = document.createRange();
            words.selectNodeContents(button);
            const inside = words.getBoundingClientRect();
            const box = button.getBoundingClientRect();
            return { name: button.textContent, lines: inside.height, left: inside.left - box.left, right: box.right - inside.right };
          })
          .filter(({ lines, left, right }) => lines > 24 || left < 8 || right < 8),
      );
      expect(wrong, `${width} px`).toEqual([]);
      await assertNoDocumentOverflow(page);
    }
  });

  test('the text links of the own spots are at least 24 px high', async ({ page }) => {
    const spot = {
      id: '0b8f6c3a-0000-0000-0000-000000000010',
      ownerUserId: USER_ID,
      latitude: 38.42,
      longitude: 27.14,
      addressText: 'Test Street 1',
      suitableVehicleTypes: ['ANY'],
      parkingContext: 'STREET_PARKING',
      legalStatus: 'LEGAL',
      createdAt: '2026-06-11T09:00:00Z',
      updatedAt: '2026-06-11T09:00:00Z',
      expiresAt: '2999-01-01T00:00:00Z',
    };
    await page.route('**/api/v1/parking/my-spots**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { ...spot, status: 'ACTIVE' },
          { ...spot, id: '0b8f6c3a-0000-0000-0000-000000000012', status: 'REVIEW_FAILED', expiresAt: null },
        ]),
      }),
    );
    await login(page);
    await page.goto('/my-spots');
    const links = page.locator('main li a');
    await expect(links).toHaveCount(4);
    const heights = await links.evaluateAll((all) => all.map((link) => link.getBoundingClientRect().height));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(24);
  });

  test('both ways back from a spot that is gone are at least 24 px high', async ({ page }) => {
    await page.route('**/api/v1/parking/spots/0b8f6c3a-0000-0000-0000-000000000010**', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'SPOT_NOT_FOUND', message: 'Gone', traceId: 'e2e-mobile-layout' }),
      }),
    );
    await login(page);
    await page.goto('/spots/0b8f6c3a-0000-0000-0000-000000000010');
    const links = page.locator('main a[href="/map"]');
    await expect(links).toHaveCount(2);
    const heights = await links.evaluateAll((all) => all.map((link) => link.getBoundingClientRect().height));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(24);
  });

  test('notification filters stay in sight without widening the document', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await login(page);
    await page.goto('/notifications');
    await expect(page.getByRole('group', { name: /filtre|filter/i })).toBeVisible();
    await assertNoDocumentOverflow(page);
    const chips = page.getByRole('group', { name: /filtre|filter/i }).locator('button');
    await expect(chips.first()).toBeVisible();
    await expect(chips.last()).toBeVisible();
    const rightEdges = await chips.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().right));
    expect(Math.max(...rightEdges)).toBeLessThanOrEqual(320);
  });

  test('leaderboard summary uses a compact three-column row', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page);
    await page.goto('/leaderboard');
    await expect(page.locator('main h1')).toHaveText(/Sıralama|Leaderboard/i);
    await expect(page.locator('main').getByText(/^Sıra$|^Rank$/).first()).toBeVisible();

    const metrics = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('main .grid')].find((grid) =>
        grid.querySelectorAll(':scope > *').length === 3,
      );
      if (!cards) return null;
      const kids = [...cards.children].map((el) => el.getBoundingClientRect());
      return {
        tops: kids.map((k) => Math.round(k.top)),
        widths: kids.map((k) => Math.round(k.width)),
      };
    });
    expect(metrics).not.toBeNull();
    expect(Math.max(...metrics!.tops) - Math.min(...metrics!.tops)).toBeLessThan(8);
    expect(Math.min(...metrics!.widths)).toBeGreaterThan(60);
  });

  test('upload wizard final CTA clears the bottom nav', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);
    await page.goto('/upload');
    await expect(page.locator('main h1')).toBeVisible();
    await assertCompactTopOffset(page);

    const mainPaddingBottom = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('main')!).paddingBottom),
    );
    expect(mainPaddingBottom).toBeGreaterThanOrEqual(64);

    const continueBtn = page.getByRole('button', { name: /Devam et|Continue/i }).first();
    await expect(continueBtn).toBeVisible();
    await continueBtn.scrollIntoViewIfNeeded();
    const box = await continueBtn.boundingBox();
    const nav = page.getByRole('navigation', { name: /Ana menü|Primary/i });
    const navBox = await nav.boundingBox();
    expect(box).not.toBeNull();
    expect(navBox).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(navBox!.y + 2);
  });

  for (const locale of ['tr', 'en']) {
    test(`every tab of the bar stands on one line inside a narrow screen, ${locale} (LK-7)`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await login(page);
      await page.evaluate((next) => localStorage.setItem('parkio.locale', next), locale);
      await page.goto('/my-spots');
      const bar = page.getByRole('navigation', { name: /Ana menü|Primary/i });
      await expect(bar.locator('[aria-current="page"]')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);

      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 740 });
        const { barTop, tabs } = await bar.evaluate((nav) => ({
          barTop: nav.getBoundingClientRect().top,
          tabs: [...nav.querySelectorAll(':scope > a, :scope > button')].map((tab) => {
            const box = tab.getBoundingClientRect();
            const label = tab.querySelector(':scope > span:not(.relative):not(.sr-only):not(.material-symbols-outlined)')!;
            const text = document.createRange();
            text.selectNodeContents(label);
            const lines = new Set([...text.getClientRects()].map((line) => Math.round(line.top)));
            return { name: label.textContent, left: box.left, right: box.right, top: box.top, lines: lines.size };
          }),
        }));
        expect(tabs).toHaveLength(6);
        for (const [index, tab] of tabs.entries()) {
          const place = `${tab.name} at ${width} px`;
          expect(tab.lines, `${place}: lines`).toBe(1);
          expect(tab.top, `${place}: top`).toBeGreaterThanOrEqual(barTop);
          expect(tab.left, `${place}: left`).toBeGreaterThanOrEqual(index === 0 ? 0 : tabs[index - 1].right - 0.5);
          expect(tab.right, `${place}: right`).toBeLessThanOrEqual(width);
        }
      }
    });
  }

  test('English locale preserves compact mobile shell on profile', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await login(page);
    await page.goto('/profile');
    await page.evaluate(() => localStorage.setItem('parkio.locale', 'en'));
    await page.reload();
    // The profile itself, not its loading placeholder ("…").
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();
    await assertCompactTopOffset(page);
    await assertNoDocumentOverflow(page);
    await assertNoIconTokenLeak(page);
  });

  // Right after sign-in, sonner stretched "Signed in successfully." across the top at phone widths:
  // for 4.5 s it covered the map's search and filter row, and a tap there hit the toast (a hovered
  // toast never closes). In CI the first click on the filter button was lost that way (muni09-360).
  test('the sign-in toast leaves the map top controls free at 360 px', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/login');
    await page.evaluate(() => localStorage.clear());
    await page.locator('input[autocomplete="email"]').fill(user.email);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.getByRole('button', { name: /Giriş yap|Sign in/i }).click();

    // The toast lives 4 s, the map may take longer on a slow machine: rest the pointer on the
    // toast as soon as it has settled, which keeps it open (sonner pauses a hovered toast).
    const toast = page.locator('[data-sonner-toast][data-type="success"]');
    await toast.hover();
    await expect(page).toHaveURL(/\/map$/);

    const filters = page.getByRole('button', {
      name: /Search options|Arama seçenekleri/i,
    });
    await expect(filters).toBeVisible({ timeout: 15_000 });
    await expect(toast).toBeVisible();
    const toastBox = (await toast.boundingBox())!;
    const filtersBox = (await filters.boundingBox())!;
    expect(toastBox.y).toBeGreaterThanOrEqual(filtersBox.y + filtersBox.height);

    // The tap reaches the button, not the toast.
    await filters.click({ timeout: 3_000 });
    await expect(filters).toHaveAttribute('aria-expanded', 'true');
  });

  test('map uses full-bleed top on mobile (no desktop-header inset)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await login(page);
    await page.goto('/map');
    const mapRoot = page.locator('main div.fixed').first();
    await expect(mapRoot).toBeVisible({ timeout: 15_000 });
    const top = await mapRoot.evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeLessThan(4);
    const mainPad = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('main')!).paddingTop),
    );
    expect(mainPad).toBeLessThan(8);
  });

  test('desktop content pages still clear the top nav', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await login(page);
    await page.goto('/profile');
    await expect(page.locator('main h1')).toBeVisible();
    const paddingTop = await page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('main')!).paddingTop),
    );
    expect(paddingTop).toBeGreaterThanOrEqual(60);
    const headingTop = await page.evaluate(
      () => document.querySelector('main h1')!.getBoundingClientRect().top,
    );
    expect(headingTop).toBeGreaterThan(64);
  });
});

/**
 * The reader's own text size: Chromium's setting "Font size", which moves the root font size and the
 * rem of the media queries. Kept through navigations of the page.
 */
async function setBrowserTextSize(page: Page, px: number) {
  const session = await page.context().newCDPSession(page);
  await session.send('Page.setFontSizes', { fontSizes: { standard: px, fixed: px } });
}

/** The page's own fonts are in place: they arrive after the first text and change what is measured. */
async function fontsLoaded(page: Page) {
  const loaded = await page.evaluate(async () => {
    // Not the stand-in: it is a font of the computer (Arial), and the CI runner has none.
    const own = [...document.fonts].filter((font) => !font.family.includes('Fallback'));
    return (await Promise.all(own.map((font) => font.load()))).length;
  });
  expect(loaded).toBeGreaterThan(0);
}

/** By how many pixels the content is wider than its box: the content scrolls, not the document. */
const sidewaysScroll = (page: Page) =>
  page.locator('main').first().evaluate((main) => main.scrollWidth - main.clientWidth);

/** The words of the matched elements that stand in more than one line; a hyphen may end a line. */
const brokenWords = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((elements) =>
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

/** Text and list entries of the page whose content is cut or runs over their edge. */
const widerThanTheirBox = (page: Page) =>
  page.locator('main').evaluate((main) =>
    [...main.querySelectorAll('p, span, li')]
      .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
      .filter((element) => getComputedStyle(element).display !== 'inline' && !element.closest('.sr-only'))
      .map((element) => element.textContent),
  );

/** Controls and headings of the page that reach over the right or left edge of the window. */
async function outsideTheWindow(page: Page): Promise<string[]> {
  return page.locator('main :is(a, button, input, select, textarea, h1, h2, h3)').evaluateAll((elements) =>
    elements
      .filter((element) => element.getClientRects().length > 0 && !element.closest('.sr-only') && !element.matches('.sr-only'))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.left < -1 || box.right > window.innerWidth + 1)
      .map(({ element, box }) => `${element.tagName} "${element.textContent?.trim()}" ${box.left}..${box.right}`),
  );
}

/** WCAG 1.4.4 on the narrowest phone: text at 200 %, and nothing out of reach (LK-8). */
test.describe('text at twice its size on a 320 px phone', () => {
  const LONG_ADDRESS = 'Kültür Mahallesi, Şehit Nevres Bulvarı No: 14/A, Alsancak, 35220 Konak/İzmir';

  for (const locale of ['tr', 'en'] as const) {
    test.describe(locale, () => {
      test.beforeEach(async ({ page }) => {
        await installMocks(page);
        await page.route('**/api/v1/gamification/leaderboard**', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(
              [1, 2, 3, 4, 5].map((rank) => ({
                rank,
                handle: `A${rank}B2C${rank}`,
                userId: rank === 5 ? USER_ID : `0b8f6c3a-0000-0000-0000-00000000000${rank}`,
                totalPoints: 128_400 - rank * 6_100,
                currentLevel: 5,
              })),
            ),
          }),
        );
        // The level rules of the service, and points of a reader who has some.
        const levels = [
          [0, 99, 300, 3, 20],
          [100, 299, 500, 5, 40],
          [300, 699, 1000, 10, 75],
          [700, 1499, 1500, 15, 150],
          [1500, null, 2500, 25, 300],
        ].map(([minPoints, maxPoints, searchRadiusMeters, resultLimit, dailyViewLimit], index) => ({
          level: index + 1,
          minPoints,
          maxPoints,
          searchRadiusMeters,
          resultLimit,
          dailyViewLimit,
          verifiedSpotPriority: index > 2,
          notificationPriority: index > 3,
        }));
        const answers: Record<string, unknown> = {
          '/gamification/levels': levels,
          '/gamification/me/points': { userId: USER_ID, totalPoints: 1_284, recentTransactions: [] },
          '/gamification/me/level': {
            userId: USER_ID,
            currentLevel: 4,
            totalPoints: 1_284,
            currentLevelMinPoints: 700,
            nextLevelMinPoints: 1500,
            pointsToNextLevel: 216,
          },
          // A decision about the reader: /reports then offers the appeal.
          '/moderation/cases/me': [
            {
              id: '0b8f6c3a-0000-0000-0000-0000000000c1',
              reason: 'SPAM_BEHAVIOR',
              resolutionAction: 'DEDUCT_POINTS',
              resolvedAt: '2026-06-11T10:00:00Z',
              appealable: true,
              appealStatus: null,
              targetType: 'USER',
              spotId: null,
              appealDeadline: '2999-01-01T00:00:00Z',
            },
          ],
          '/moderation/reports/me': [],
        };
        for (const [path, answer] of Object.entries(answers)) {
          await page.route(`**/api/v1${path}`, (route) =>
            route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) }),
          );
        }
        await page.route('**/api/v1/parking/my-spots**', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([
              {
                id: '0b8f6c3a-0000-0000-0000-000000000010',
                ownerUserId: USER_ID,
                latitude: 38.42,
                longitude: 27.14,
                addressText: LONG_ADDRESS,
                suitableVehicleTypes: ['SEDAN', 'HATCHBACK'],
                parkingContext: 'STREET_PARKING',
                legalStatus: 'LEGAL',
                status: 'VERIFIED',
                createdAt: '2026-06-11T09:00:00Z',
                updatedAt: '2026-06-11T09:00:00Z',
                expiresAt: '2999-01-01T00:00:00Z',
              },
            ]),
          }),
        );
        await page.setViewportSize({ width: 320, height: 640 });
        await setBrowserTextSize(page, 32);
        await login(page);
        await page.evaluate((value) => localStorage.setItem('parkio.locale', value), locale);
      });

      test('text doubles, and every tab of the bar can be pressed', async ({ page }) => {
        await page.goto('/leaderboard');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(locale === 'tr' ? 'Sıralama' : 'Leaderboard');
        const lead = page.locator('main header p').last();
        expect(await lead.evaluate((element) => getComputedStyle(element).fontSize)).toBe('28px');

        const tabs = await page
          .getByRole('navigation')
          .locator('visible=true')
          .last()
          .locator('a, button')
          .evaluateAll((all) =>
            all.map((tab) => {
              const box = tab.getBoundingClientRect();
              const label = [...tab.children].filter((part) => !part.matches('.sr-only')).pop()!;
              const words = document.createRange();
              words.selectNodeContents(label);
              const inside = words.getBoundingClientRect();
              // Pressed near its left edge, in the middle and near its right edge.
              const pressed = [box.left + 3, (box.left + box.right) / 2, box.right - 3].every((x) =>
                tab.contains(document.elementFromPoint(x, (box.top + box.bottom) / 2)),
              );
              return {
                name: tab.textContent,
                whole: box.left >= 0 && box.right <= window.innerWidth && inside.left >= box.left && inside.right <= box.right,
                pressed,
                tall: box.height >= 43.5,
              };
            }),
          );
        expect(tabs).toHaveLength(6);
        expect(tabs.filter((tab) => !tab.whole || !tab.pressed || !tab.tall)).toEqual([]);
      });

      test('the pages keep their controls and headings inside the window', async ({ page }) => {
        // Each page with a part that comes with its data, so that no placeholder is measured.
        const main = page.locator('main');
        const routes: [string, Locator][] = [
          ['/leaderboard', main.locator('ol > li').first()],
          ['/gamification', main.getByText(/^1[.,]500\+/)],
          ['/profile', main.getByRole('heading', { name: /^Very Long Display Name/ }).first()],
          ['/profile?section=vehicle', main.locator('fieldset').first()],
          ['/profile?section=notifications', main.getByRole('checkbox').first()],
          ['/upload', main.getByRole('button').first()],
          ['/my-spots', main.getByRole('link', { name: LONG_ADDRESS }).first()],
          ['/notifications', main.getByRole('heading', { level: 1 })],
          ['/reports', main.getByRole('heading', { name: /itiraz|appeal/i }).first()],
        ];
        for (const [path, own] of routes) {
          await page.goto(path);
          await expect(page.locator('main h1').first()).toBeVisible();
          await expect(own, path).toBeVisible();
          await expect(page.locator('main [aria-busy="true"], main .animate-pulse')).toHaveCount(0);
          await fontsLoaded(page);
          await assertNoDocumentOverflow(page);
          expect(await sidewaysScroll(page), path).toBeLessThanOrEqual(0);
          expect(await outsideTheWindow(page), path).toEqual([]);
        }
      });

      test('names and tiles of the leaderboard have room for whole words', async ({ page }) => {
        await page.goto('/leaderboard');
        const rows = page.locator('main ol > li');
        await expect(rows).toHaveCount(2);
        await fontsLoaded(page);
        expect(await widerThanTheirBox(page)).toEqual([]);
        // "Sürücü A4B2C4" / "Driver A4B2C4": two or three lines, not one letter in each.
        const name = rows.first().getByText(/A4B2C4/);
        expect((await name.boundingBox())!.width).toBeGreaterThan(100);
        expect(await brokenWords(page, 'main section p, main section span')).toEqual([]);
        await page.goto('/gamification');
        await expect(page.getByText(/^1[.,]500\+/)).toBeVisible();
        await fontsLoaded(page);
        expect(await brokenWords(page, 'main p, main li span')).toEqual([]);
        expect(await widerThanTheirBox(page)).toEqual([]);
      });

      test('the title of a spot card has its own row, above its status', async ({ page }) => {
        await page.goto('/my-spots');
        const title = page.getByRole('link', { name: LONG_ADDRESS }).first();
        await expect(title).toBeVisible();
        const card = (await title.locator('xpath=ancestor::li[1]').boundingBox())!;
        expect((await title.boundingBox())!.width).toBeGreaterThan(card.width * 0.7);
      });

      test('the More menu scrolls to its last entry', async ({ page }) => {
        await page.goto('/leaderboard');
        await page.setViewportSize({ width: 320, height: 400 });
        await page.getByRole('button', { name: locale === 'tr' ? /^Daha fazla/ : /^More/ }).click();
        const menu = page.locator('#mobile-nav-more');
        await expect(menu).toBeVisible();
        const box = (await menu.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        const last = menu.getByRole('link').last();
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport({ ratio: 0.95 });
        expect(await menu.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      });

      test('the notice of a map without tiles takes one line, with its explanation behind it', async ({ page, context }) => {
        // Without a position the page has a message of its own above the cards.
        await context.grantPermissions(['geolocation']);
        await context.setGeolocation({ latitude: 38.4192, longitude: 27.1287 });
        await page.route('**/api/v1/parking/sessions/active', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              id: '0b8f6c3a-0000-0000-0000-0000000000a1',
              status: 'ACTIVE',
              parkingSource: 'MANUAL',
              startedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
              endedAt: null,
              latitude: 38.42,
              longitude: 27.14,
              estimatedFee: null,
              lastConfirmedAt: null,
              completionType: null,
            }),
          }),
        );
        await page.goto('/map');
        const notice = page.getByTestId('map-tile-degraded-notice');
        await expect(notice).toBeVisible({ timeout: 15_000 });
        await expect(page.getByTestId('active-parking-session-card')).toBeVisible();
        await fontsLoaded(page);
        expect((await notice.boundingBox())!.height).toBeLessThan(64);
        // The room of the running record, which the notice had taken whole in Turkish.
        const cards = page.getByTestId('map-phone-card-stack').locator('> div');
        expect((await cards.boundingBox())!.height).toBeGreaterThan(180);
        const retry = notice.getByRole('button', { name: locale === 'tr' ? 'Tekrar dene' : 'Retry', exact: true });
        const { width, height } = (await retry.boundingBox())!;
        expect(Math.min(width, height)).toBeGreaterThanOrEqual(43.5);
        await retry.click({ trial: true, timeout: 5_000 });

        await notice.locator('summary').press('Enter');
        await expect(notice.locator('details p')).toBeVisible();
        expect(await brokenWords(page, '[data-testid="map-tile-degraded-notice"]')).toEqual([]);
        await retry.click({ trial: true, timeout: 5_000 });
      });

      test('the search field of the map keeps its room beside the buttons', async ({ page }) => {
        await page.goto('/map');
        const overlay = page.getByTestId('map-phone-top-overlay');
        await expect(overlay).toBeVisible();
        // The button for the own position joins the row once the map knows how much room its rail has.
        await page.waitForTimeout(500);
        const field = (await overlay.getByRole('combobox').boundingBox())!;
        expect(field.width).toBeGreaterThan(150);
        for (const button of await overlay.getByRole('button').all()) {
          const box = (await button.boundingBox())!;
          expect(box.width).toBeGreaterThanOrEqual(43.5);
          expect(box.x + box.width).toBeLessThanOrEqual(320);
        }
        // The closed sheet is tall enough for its line of text, above the tab bar.
        const summary = (await page.getByTestId('map-sheet-summary').boundingBox())!;
        const bar = (await page.getByRole('navigation').locator('visible=true').last().boundingBox())!;
        expect(summary.height).toBeGreaterThan(20);
        expect(summary.y + summary.height).toBeLessThanOrEqual(bar.y);
        // And for the sources of the map below that line: its room doubles with the text.
        const sheet = (await page.locator('section', { has: page.getByTestId('map-sheet-summary') }).last().boundingBox())!;
        expect(bar.y - sheet.y).toBeGreaterThan(160);
      });
    });
  }
});

test('the vehicle types keep whole words with text at its normal size at 320 px', async ({ page }) => {
  await installMocks(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page);
  await page.goto('/profile?section=vehicle');
  await expect(page.locator('main fieldset').first()).toBeVisible();
  await fontsLoaded(page);
  await expect(page.getByText('Hatchback')).toBeVisible();
  expect(await brokenWords(page, 'main fieldset label')).toEqual([]);
});

test('the titles of the notices are read whole with text at its normal size at 320 px', async ({ page }) => {
  const titles = ['Hesabınızla ilgili inceleme bitti', "We'll end your parking session tomorrow"];
  await installMocks(page);
  await page.route(/\/api\/v1\/notifications\/me(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        titles.map((title, index) => ({
          id: `n${index}`,
          type: 'SYSTEM',
          channel: 'IN_APP',
          title,
          body: title,
          status: index ? 'READ' : 'UNREAD',
          createdAt: '2026-06-11T09:00:00Z',
          readAt: index ? '2026-06-11T09:05:00Z' : null,
          metadata: {},
        })),
      ),
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page);
  await page.goto('/notifications');
  const shown = page.locator('main li strong');
  await expect(shown).toHaveText(titles);
  await fontsLoaded(page);
  const cut = await shown.evaluateAll((all) =>
    all.filter((title) => title.scrollWidth > title.clientWidth + 1).map((title) => title.textContent),
  );
  expect(cut).toEqual([]);
  expect(await brokenWords(page, 'main li strong')).toEqual([]);
});

test('the button of a password field stays on the line of the field with text at 200 %', async ({ page }) => {
  await installMocks(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await setBrowserTextSize(page, 32);
  await page.goto('/login');
  const field = page.locator('input[autocomplete="current-password"]');
  const middle = async (part: typeof field) => {
    const box = (await part.boundingBox())!;
    return box.y + box.height / 2;
  };
  await expect(field).toBeVisible();
  const button = page.getByRole('button', { name: /^(Şifreyi göster|Göster|Show)/ });
  expect(Math.abs((await middle(button)) - (await middle(field)))).toBeLessThanOrEqual(3);
});

test('a wide window with text at 200 % gets the layout of one half as wide', async ({ page }) => {
  await installMocks(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
  await page.goto('/map');
  const tabBar = page.getByRole('button', { name: /^(Daha fazla|More)/ });
  await expect(page.locator('[data-map-results]')).toBeVisible();
  await expect(page.getByTestId('map-phone-top-overlay')).toHaveCount(0);
  await expect(tabBar).toBeHidden();

  await setBrowserTextSize(page, 32);
  await page.reload();
  // The classes (the tab bar) and the code (the map's phone overlay) switch at the same width.
  await expect(page.getByTestId('map-phone-top-overlay')).toBeVisible();
  await expect(tabBar).toBeVisible();
});
