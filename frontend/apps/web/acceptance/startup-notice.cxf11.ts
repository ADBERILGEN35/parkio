import { expect, test, type Page } from '@playwright/test';
import { installMockApi, snap, waitForApp } from './support';

/**
 * CX-F11 start-up notice scenarios (WAUTH-06). When a script that the page names does not arrive,
 * no code of the app runs, so the app's own start-up failure message cannot show: the page stayed
 * blank. The page's markup and style block now say it after ten seconds, and offer a reload that
 * is a plain link.
 *
 * The built image is where this has to hold: there the page has the app's stylesheet, whose own
 * rule for `hidden` the notice has to beat, and the image's policy has to allow the style block.
 * On the dev server the page has neither.
 */
const NOTICE_TR = 'Parkio henüz açılmadı.';
const NOTICE_EN = 'Parkio has not started yet.';
const NOSCRIPT_TR = "Parkio'nun çalışması için JavaScript gerekir.";
const NOSCRIPT_EN = 'Parkio needs JavaScript.';

/** No script arrives: the entry file on the dev server, the three files the page names in the image. */
async function refuseScripts(page: Page) {
  await page.route('**/*', (route) => (route.request().resourceType() === 'script' ? route.abort() : route.fallback()));
}

for (const [name, path, place] of [
  ['the app page', '/login', '#root + .startup-notice'],
  // With the closing slash the dev server answers with the Explore page too, as the image does.
  ['the Explore page', '/explore/', '#root .startup-notice'],
] as const) {
  test(`${name} says that Parkio has not started when its scripts do not arrive`, async ({ page }, testInfo) => {
    await refuseScripts(page);
    await page.goto(path);
    const notice = page.locator(place);

    // Nothing at first: a page that is only slow has not failed.
    await expect(notice).toHaveCount(1);
    await expect(notice).toBeHidden();
    expect(await notice.evaluate((element) => getComputedStyle(element).animationDelay)).toBe('10s');
    await expect(page.getByRole('alert')).toHaveCount(0);

    // The ten seconds pass.
    await notice.evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()));
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(NOTICE_TR);
    await expect(alert).toContainText(NOTICE_EN);
    const reload = alert.getByRole('link', { name: 'Yeniden yükle / Reload' });
    await expect(reload).toBeInViewport();
    // As the screen shows it: one run of text, the slash between spaces.
    expect(await reload.innerText()).toBe('Yeniden yükle / Reload');
    await snap(page, testInfo, '1-notice');

    // The reload asks for the page again and needs no script for it.
    const asked = page.waitForRequest((request) => request.isNavigationRequest());
    await reload.click();
    expect(new URL((await asked).url()).pathname).toBe(path);
    await expect(notice).toBeHidden();
  });

  test(`${name} keeps the reload label inside its link with large text on a small screen`, async ({ page }) => {
    // Text at 200 % on a phone 360 pixels wide: the page is laid out 180 by 320, and the label wraps.
    await page.setViewportSize({ width: 180, height: 320 });
    await refuseScripts(page);
    await page.goto(path);
    await page.locator(place).evaluate((element) => element.getAnimations().forEach((animation) => animation.finish()));

    const reload = page.getByRole('alert').getByRole('link', { name: 'Yeniden yükle / Reload' });
    await reload.scrollIntoViewIfNeeded();
    await expect(reload).toBeInViewport();
    const [link, label] = await reload.evaluate((element) =>
      [element, element.firstElementChild as Element].map((box) => {
        const { top, bottom } = box.getBoundingClientRect();
        return { top, bottom };
      }),
    );
    // The link grows with its label: on the app page the notice's column must not squeeze it.
    expect(label.top).toBeGreaterThanOrEqual(link.top);
    expect(label.bottom).toBeLessThanOrEqual(link.bottom);
  });
}

test('without JavaScript both pages say, in both languages, that Parkio needs it, and show no start-up notice (WEBX-04)', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: testInfo.project.use.baseURL });
  try {
    const page = await context.newPage();
    for (const [name, path, place] of [
      ['app-page', '/login', '#root + .startup-notice'],
      ['explore-page', '/explore/', '#root .startup-notice'],
    ] as const) {
      await page.goto(path);
      // By place, not by text: Playwright's text matching skips what is inside `noscript`.
      const tr = page.locator('noscript p[lang="tr"]');
      const en = page.locator('noscript p[lang="en"]');
      await expect(tr).toBeVisible();
      await expect(tr).toContainText(NOSCRIPT_TR);
      await expect(en).toBeVisible();
      await expect(en).toContainText(NOSCRIPT_EN);
      // Out of the layout, so its ten seconds never show it: it would ask to wait or to reload.
      const notice = page.locator(place);
      await expect(notice).toHaveCount(1);
      expect(await notice.evaluate((element) => getComputedStyle(element).display)).toBe('none');
      await snap(page, testInfo, `no-javascript-${name}`);
    }
  } finally {
    await context.close();
  }
});

test('the start-up notice is gone once the app has drawn', async ({ page }) => {
  await installMockApi(page, 'tr');

  await page.goto('/login');
  await waitForApp(page);
  const notice = page.locator('.startup-notice');
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeHidden();
  // Not waiting for its ten seconds either: it is out of the page's layout.
  expect(await notice.evaluate((element) => getComputedStyle(element).display)).toBe('none');
  expect(await notice.evaluate((element) => element.getAnimations().length)).toBe(0);

  // On the Explore page it is part of the loading state, and the app replaces that state. The
  // state has a heading of its own, so the app is there when its main area is.
  await page.goto('/explore/');
  await expect(page.locator('main').first()).toBeAttached({ timeout: 90_000 });
  await expect(page.locator('.startup-notice')).toHaveCount(0);
});
