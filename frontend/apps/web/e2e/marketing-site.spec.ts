import { expect, request, test, type Browser, type Page } from '@playwright/test';

const REQUIRED_CRAWLER_COPY = [
  'Oğuzhan Taşyaran',
  'Haritayı aç',
  'https://www.linkedin.com/in/oguzhan-tasyaran/',
  'https://www.linkedin.com/company/parkio-app',
  'https://app.parkio.dev/explore',
  'Kayıtlar açıldığında',
] as const;

test('serves the complete static marketing surface with correct content types', async ({ request: api }) => {
  const routes = [
    ['/', 200, /^text\/html/],
    ['/privacy/', 200, /^text\/html/],
    ['/terms/', 200, /^text\/html/],
    ['/waitlist/confirm/', 200, /^text\/html/],
    ['/waitlist/unsubscribe/', 200, /^text\/html/],
    ['/i18n.js', 200, /javascript/],
    ['/waitlist.js', 200, /javascript/],
    ['/robots.txt', 200, /^text\/plain/],
    ['/sitemap.xml', 200, /^application\/xml/],
    ['/404.html', 200, /^text\/html/],
    ['/not-a-real-marketing-route', 404, /^text\/html/],
  ] as const;

  for (const [path, status, contentType] of routes) {
    const response = await api.get(path);
    expect(response.status(), path).toBe(status);
    expect(response.headers()['content-type'], path).toMatch(contentType);
  }
});

test('returns equivalent server HTML to browser and crawler user agents', async ({ baseURL }) => {
  const browserClient = await request.newContext({
    baseURL,
    extraHTTPHeaders: { 'user-agent': 'Mozilla/5.0 ParkioStaticValidation' },
  });
  const crawlerClient = await request.newContext({
    baseURL,
    extraHTTPHeaders: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
  });

  try {
    const browserHtml = await (await browserClient.get('/')).text();
    const crawlerHtml = await (await crawlerClient.get('/')).text();
    expect(crawlerHtml).toBe(browserHtml);
    for (const copy of REQUIRED_CRAWLER_COPY) {
      expect(browserHtml).toContain(copy);
    }
    expect(browserHtml).toMatch(/lang=["']tr["']/i);
  } finally {
    await browserClient.dispose();
    await crawlerClient.dispose();
  }
});

test('remains substantive with JavaScript disabled in Turkish', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();

  try {
    await page.goto(baseURL ?? '/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Oğuzhan Taşyaran' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Haritayı aç/i }).first()).toBeVisible();
    await expect(page.locator('#waitlist-form')).toBeVisible();
    await expect(page.locator('#waitlist-email')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('without the script a form sends nothing and says why in both languages', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  let sent: string[] = [];
  page.on('request', (request) => sent.push(request.url()));

  try {
    for (const path of ['/', '/waitlist/confirm/?token=fixture', '/waitlist/unsubscribe/?token=fixture']) {
      await page.goto(`${baseURL}${path}`);
      await expect(page.getByText(/JavaScript kapalıyken çalışmaz.* info@parkio\.dev/)).toBeVisible();
      await expect(page.getByText(/does not work while JavaScript is off.* info@parkio\.dev/)).toBeVisible();
      await expect(page.locator('.lang-switch'), 'nothing would answer its buttons').toBeHidden();

      sent = [];
      if (path === '/') {
        await page.locator('#waitlist-full-name').fill('Ayşe Yılmaz');
        await page.locator('#waitlist-email').fill('synthetic-noscript@example.com');
        await page.locator('#waitlist-email').press('Enter');
      }
      await page.locator('form button').click({ force: true });
      expect(sent, path).toEqual([]);
      expect(page.url(), 'the address holds nothing that was typed, and still the token').toBe(`${baseURL}${path}`);
    }
  } finally {
    await context.close();
  }
});

test('when the script does not arrive, a line below the button says so after a while', async ({ page, baseURL }) => {
  const endTheWait = () =>
    page.evaluate(() => {
      const waiting = document.getAnimations().filter((one) => (one as CSSAnimation).animationName === 'form-late');
      waiting.forEach((one) => one.finish());
      return waiting.length;
    });

  const cdp = await page.context().newCDPSession(page);
  await page.route('**/waitlist.js?*', (route) => route.abort());
  for (const [width, letters] of [
    [1280, 16],
    [320, 32],
  ] as const) {
    await page.setViewportSize({ width, height: 720 });
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: letters, fixed: 13 } });
    for (const path of ['/', '/waitlist/confirm/?token=fixture', '/waitlist/unsubscribe/?token=fixture']) {
      await page.goto(`${baseURL}${path}`);
      const late = page.locator('form .form-late');
      await expect(late, 'not at once: the script may still be on its way').toBeHidden();
      await expect(late, 'a screen reader does not meet it either').toHaveCSS('visibility', 'hidden');
      const button = await page.locator('form button').boundingBox();
      const form = await page.locator('form').boundingBox();
      expect(form!.y + form!.height - (button!.y + button!.height), 'the hidden line leaves no gap').toBeLessThan(32);

      expect(await endTheWait(), `${path} at ${width}`).toBe(1);
      await expect(late).toBeVisible();
      await expect(late).toContainText(/Düğme henüz hazır değil.* info@parkio\.dev.*The button is not ready yet.* info@parkio\.dev/);
      expect(
        await late.evaluate((line) => line.scrollHeight - line.clientHeight),
        'the whole text can be read',
      ).toBe(0);
    }
  }

  await page.unroute('**/waitlist.js?*');
  await page.goto(`${baseURL}/`);
  await expect(page.locator('#waitlist-form button[type="submit"]')).toBeEnabled();
  expect(await endTheWait(), 'with the script nothing waits any more').toBe(0);
  await expect(page.locator('form .form-late')).toBeHidden();
});

test('a press before the script has arrived sends nothing, and the form then works', async ({ page, baseURL }) => {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route('**/waitlist.js?*', async (route) => {
    await arrived;
    await route.continue();
  });
  await mockWaitlistApi(page, 202, JSON.stringify({ status: 'accepted' }));

  await page.goto(`${baseURL}/`, { waitUntil: 'commit' });
  await page.locator('#waitlist-full-name').fill('Ayşe Yılmaz');
  await page.locator('#waitlist-email').fill('synthetic-slow@example.com');
  await page.locator('#waitlist-consent').check();
  await page.locator('#waitlist-email').press('Enter');
  const send = page.locator('#waitlist-form button[type="submit"]');
  await send.click({ force: true });
  expect(page.url()).toBe(`${baseURL}/`);

  arrive();
  await send.click();
  await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute('data-feedback-key', 'waitlist.success');
  expect(page.url()).toBe(`${baseURL}/`);
});

test('language switch persists and updates waitlist copy', async ({ page, baseURL }) => {
  await page.goto(baseURL ?? '/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('button', { name: /Join the waitlist/i })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: 'TR', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
});

test('hero waitlist CTA targets the form and nav uses waitlist labels', async ({ page, baseURL }) => {
  await page.goto(baseURL ?? '/');
  const heroCta = page.locator('#hero-waitlist-cta');
  await expect(heroCta).toBeVisible();
  await expect(heroCta).toHaveAttribute('href', '#waitlist');
  await expect(heroCta).toHaveText(/Bekleme listesine katıl/i);
  await expect(page.getByRole('navigation', { name: /Ana menü|Main menu/i }).getByRole('link', { name: /Bekleme listesi/i })).toBeVisible();
  await expect(page.locator('#primary-product-cta')).toBeVisible();
  await expect(page.getByRole('contentinfo').getByRole('link', { name: /Giriş yap/i })).toBeVisible();
  await heroCta.click();
  await expect(page.locator('#waitlist-form')).toBeInViewport();
});

test('waitlist mock submit via explicit meta shows success without claiming live provider', async ({
  page,
  baseURL,
}) => {
  // Production bundles use meta=api|unavailable and ignore ?waitlistMock=1.
  // Local/test mock requires rewriting the mode meta before scripts bind.
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (request.resourceType() !== 'document') {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const headers = response.headers();
    let body = await response.text();
    body = body.replace(
      /(<meta name="parkio-waitlist-mode" content=")[^"]*(")/,
      '$1mock$2',
    );
    await route.fulfill({
      status: response.status(),
      headers,
      body,
    });
  });

  await page.goto(`${baseURL ?? '/'}#waitlist`);
  await page.locator('#waitlist-full-name').fill('Ayşe Yılmaz');
  await page.locator('#waitlist-email').fill('synthetic-w01a@example.com');
  await page.locator('#waitlist-consent').check();
  await page.locator('#waitlist-form button[type="submit"]').click();
  await expect(page.locator('[data-waitlist-feedback]')).not.toBeEmpty();
  await expect(page.locator('[data-waitlist-feedback]')).toContainText(/Teşekkürler|Thank you/i);
  await expect(page.locator('[data-waitlist-isolated-note]')).toBeVisible();
});

/** Answers the waitlist API (CORS preflight included) with one fixed response (CL-F19). */
async function mockWaitlistApi(
  page: Page,
  status: number,
  body: string,
  contentType = 'application/json',
) {
  await page.route('https://api.parkio.dev/api/v1/waitlist**', async (route) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, accept',
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    await route.fulfill({ status, headers: { ...cors, 'content-type': contentType }, body });
  });
}

async function submitWaitlist(page: Page, baseURL: string | undefined) {
  await page.goto(`${baseURL ?? '/'}?lang=en#waitlist`);
  await page.locator('#waitlist-full-name').fill('Ayse Yilmaz');
  await page.locator('#waitlist-email').fill('synthetic-clf19@example.com');
  await page.locator('#waitlist-consent').check();
  await page.locator('#waitlist-form button[type="submit"]').click();
  await expect(page.locator('[data-waitlist-feedback]')).not.toBeEmpty();
}

test('a 503 without the delivery-failure code is not reported as a saved signup (CL-F19)', async ({
  page,
  baseURL,
}) => {
  await mockWaitlistApi(page, 503, '<html>Service Unavailable</html>', 'text/html');
  await submitWaitlist(page, baseURL);
  const feedback = page.locator('[data-waitlist-feedback]');
  await expect(feedback).toHaveAttribute('data-feedback-key', 'waitlist.error.generic');
  await expect(feedback).not.toContainText(/saved/i);
});

test('the explicit delivery-failure code is reported as a saved signup (CL-F19)', async ({ page, baseURL }) => {
  await mockWaitlistApi(page, 503, JSON.stringify({ code: 'WAITLIST_EMAIL_DELIVERY_FAILED' }));
  await submitWaitlist(page, baseURL);
  await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute(
    'data-feedback-key',
    'waitlist.error.delivery',
  );
});

test('the keyboard stays where it was when the server refuses a signup (AY-23)', async ({ page, baseURL }) => {
  await mockWaitlistApi(page, 503, '', 'text/plain');
  await submitWaitlist(page, baseURL);
  const send = page.locator('#waitlist-form button[type="submit"]');
  await expect(send).toBeFocused();

  await page.locator('#waitlist-email').press('Enter');
  await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute('data-feedback-key', 'waitlist.error.generic');
  await expect(send).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#waitlist-email')).toBeFocused();
});

test('a missing name is told once, at its field (AY-23)', async ({ page, baseURL }) => {
  await page.goto(`${baseURL ?? '/'}#waitlist`);
  const status = page.locator('[data-waitlist-feedback]');
  await expect(status, 'a live region is there before it has something to say').toHaveCSS('display', 'block');
  await page.locator('#waitlist-form button[type="submit"]').click();
  await expect(page.locator('#waitlist-full-name')).toBeFocused();
  await expect(page.getByText('Adınızı ve soyadınızı yazın.')).toHaveCount(1);
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page.getByText('Enter your full name.')).toHaveCount(1);
  await expect(page.getByText('Adınızı ve soyadınızı yazın.')).toHaveCount(0);
});

// CL-F18: the browser sends the consent flag and the registered consent text version with the signup,
// and a gateway refusal of the consent is shown as the consent error.
test('a signup sends consent=true and the registered consent text version (CL-F18)', async ({ page, baseURL }) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route('https://api.parkio.dev/api/v1/waitlist**', async (route) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, accept',
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: cors });
      return;
    }
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 202,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'accepted' }),
    });
  });
  await submitWaitlist(page, baseURL);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    email: 'synthetic-clf19@example.com',
    consent: true,
    consentTextVersion: 'waitlist-consent-v1',
    source: 'parkio.dev-landing',
  });
  expect(typeof bodies[0].consentTimestamp).toBe('string');
});

for (const code of ['WAITLIST_CONSENT_REQUIRED', 'WAITLIST_CONSENT_VERSION_INVALID']) {
  test(`a ${code} refusal is shown as the consent error (CL-F18)`, async ({ page, baseURL }) => {
    await mockWaitlistApi(page, 400, JSON.stringify({ code }));
    await submitWaitlist(page, baseURL);
    await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute('data-feedback-key', 'waitlist.error.consent');
  });
}

for (const lang of ['en', 'tr']) {
  test(`an invalid confirmation link says so without suggesting a retry (${lang}, CL-F19)`, async ({ page }) => {
    await mockWaitlistApi(page, 400, JSON.stringify({ code: 'WAITLIST_TOKEN_INVALID' }));
    await page.goto(`/waitlist/confirm/?token=fixture-expired&lang=${lang}`);
    await page.locator('#waitlist-confirm-form button[type="submit"]').click();
    const feedback = page.locator('[data-waitlist-feedback]');
    await expect(feedback).toHaveAttribute('data-feedback-key', 'waitlist.page.confirm.invalid');
    await expect(feedback).not.toContainText(/try again|tekrar dene/i);
  });
}

test('an unsubscribe server error is not shown as an invalid link (CL-F19)', async ({ page }) => {
  await mockWaitlistApi(page, 503, '', 'text/plain');
  await page.goto('/waitlist/unsubscribe/?token=fixture&lang=en');
  await page.locator('#waitlist-withdraw-form button[type="submit"]').click();
  await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute(
    'data-feedback-key',
    'waitlist.page.token.serverError',
  );
});

test('waitlist query mock bypass cannot fake success when meta remains api', async ({ page, baseURL }) => {
  // Nothing may leave the machine: every request to another host that reaches the network is recorded
  // and aborted, so the signup the bypass attempt sends never reaches the production API. (In Chromium,
  // Playwright answers the CORS preflight itself once a route exists, so only the POST arrives here.)
  // The abort stands in for an unreachable API, which is the failure this test needs.
  const external: string[] = [];
  await page.route(
    (url) => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
    async (route) => {
      external.push(`${route.request().method()} ${route.request().url()}`);
      await route.abort();
    },
  );
  await page.goto(`${baseURL ?? '/'}?waitlistMock=1#waitlist`);
  await page.locator('#waitlist-full-name').fill('Ayşe Yılmaz');
  await page.locator('#waitlist-email').fill('synthetic-w01a-bypass@example.com');
  await page.locator('#waitlist-consent').check();
  await page.locator('#waitlist-form button[type="submit"]').click();
  await expect(page.locator('[data-waitlist-feedback]')).not.toBeEmpty();
  // The failure is reported as the network error, not as any success-like message.
  await expect(page.locator('[data-waitlist-feedback]')).toHaveAttribute('data-feedback-key', 'waitlist.error.network');
  // The form really tried the API (meta stays api; ?waitlistMock=1 must not switch it to the mock)...
  expect(external.filter((request) => request.includes('/api/v1/waitlist'))).not.toEqual([]);
  // ...and only the API: no other external host was contacted.
  expect(external.filter((request) => !request.startsWith('POST https://api.parkio.dev/api/v1/waitlist')
    && !request.startsWith('OPTIONS https://api.parkio.dev/api/v1/waitlist'))).toEqual([]);
  // The API call failed, so the page must not show the mock success.
  await expect(page.locator('[data-waitlist-feedback]')).not.toContainText(/Teşekkürler|Thank you/i);
  await expect(page.locator('[data-waitlist-isolated-note]')).toBeHidden();
});

// CL-F39.5: the local server sends the .htaccess headers, so these run under the served CSP.
const HTML_PAGES = ['/', '/privacy/', '/terms/', '/waitlist/confirm/', '/waitlist/unsubscribe/', '/404.html'] as const;

/** Records securitypolicyviolation events of each document the page loads. */
async function recordCspViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.defineProperty(window, '__cspViolations', { value: violations });
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.effectiveDirective} ${event.blockedURI || 'inline'}`);
    });
  });
  return () => page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
}

test('serves every page with a script policy without unsafe-inline, HSTS and no CSP violations', async ({
  page,
  baseURL,
}) => {
  const violations = await recordCspViolations(page);

  for (const path of HTML_PAGES) {
    const response = await page.goto(`${baseURL}${path}`);
    const headers = response?.headers() ?? {};
    const scriptSrc = (headers['content-security-policy'] ?? '')
      .split(';')
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith('script-src'));
    expect(scriptSrc, path).toBe("script-src 'self'");
    expect(headers['strict-transport-security'], path).toMatch(/^max-age=\d+/);
    await page.waitForLoadState('networkidle');
    expect(await violations(), path).toEqual([]);
  }
});

test('keeps the JSON-LD data block, which the script policy does not apply to', async ({ page, baseURL }) => {
  const violations = await recordCspViolations(page);
  await page.goto(baseURL ?? '/');

  const jsonLd = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? '');
  expect(jsonLd['@graph'].length).toBeGreaterThan(0);
  expect(await violations()).toEqual([]);
});

test('the served CSP blocks an injected inline script', async ({ page, baseURL }) => {
  const violations = await recordCspViolations(page);
  await page.route('**/privacy/', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      '</body>',
      '<script>document.documentElement.dataset.inlineScript = "ran";</script></body>',
    );
    await route.fulfill({ response, body });
  });

  await page.goto(`${baseURL}/privacy/`);

  await expect.poll(violations).toContainEqual(expect.stringMatching(/^script-src/));
  await expect(page.locator('html')).not.toHaveAttribute('data-inline-script', 'ran');
});

test('waitlist pages localize their title without inline script', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/waitlist/confirm/`);
  await expect(page).toHaveTitle('Parkio | Bekleme listesi onayı');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page).toHaveTitle('Parkio | Waitlist confirmation');

  await page.goto(`${baseURL}/waitlist/unsubscribe/?lang=tr`);
  await expect(page).toHaveTitle('Parkio | Bekleme listesinden çıkış');
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await expect(page).toHaveTitle('Parkio | Leave the waitlist');
});

test('a phone reaches every section from the menu (AY-23)', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(baseURL ?? '/');
  const button = page.getByRole('button', { name: 'Menü', exact: true });
  const menu = page.getByRole('navigation', { name: 'Ana menü' });
  await expect(menu).toBeHidden();

  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(menu.getByRole('link')).toHaveText([
    'Özellikler',
    'Nasıl çalışır',
    'Kaynaklar',
    'Bekleme listesi',
    'İş modeli',
    'Sırada ne var',
    'Kurucu',
  ]);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await menu.getByRole('link', { name: 'Kaynaklar' }).click();
  await expect(menu).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Bilgi nereden geliyor?' })).toBeInViewport();
});

test('letters at 200 % stay inside the page and are not covered by the header', async ({ page, baseURL }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  for (const [width, height] of [
    [1280, 720],
    [640, 360],
    [390, 844],
    [320, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    for (const lang of ['tr', 'en']) {
      await page.goto(`${baseURL}/?lang=${lang}`);
      const layout = await page.evaluate(() => {
        window.scrollTo({ top: 1500, behavior: 'instant' });
        const mark = document.querySelector('.status-mark')!;
        return {
          letters: getComputedStyle(document.querySelector('.hero-lede')!).fontSize,
          documentWidth: document.documentElement.scrollWidth,
          covered: Math.max(0, document.querySelector('.site-header')!.getBoundingClientRect().bottom),
          outsideMark: mark.scrollHeight - mark.clientHeight,
          addressRows: [...document.querySelector('a.email')!.childNodes].filter((part) => part.nodeValue).map((part) => {
            const letters = document.createRange();
            letters.selectNodeContents(part);
            return letters.getClientRects().length;
          }),
        };
      });
      const at = `${width}x${height} ${lang}`;
      expect(parseFloat(layout.letters), at).toBeGreaterThanOrEqual(34);
      expect(layout.documentWidth, at).toBeLessThanOrEqual(width);
      expect(layout.covered, at).toBeLessThanOrEqual(height / 4);
      expect(layout.outsideMark, `${at}: the P stays inside its box`).toBeLessThanOrEqual(0);
      expect(Math.max(...layout.addressRows), `${at}: the address breaks at the @ or not at all`).toBe(1);
    }
  }
});

test('small parts keep their shape on a narrow phone', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const lang of ['tr', 'en']) {
    await page.goto(`${baseURL}/?lang=${lang}`);
    const parts = await page.evaluate(() => {
      const founder = document.querySelector('.founder-mark')!.getBoundingClientRect();
      const font = (selector: string) => getComputedStyle(document.querySelector(selector)!).fontFamily;
      return {
        founder: founder.width / founder.height,
        // From the end of each question to the edge: the plus sign stands there.
        signs: [...document.querySelectorAll('.faq summary')].map((question) => {
          const text = document.createRange();
          text.selectNodeContents(question);
          return question.getBoundingClientRect().right - Math.max(...[...text.getClientRects()].map((line) => line.right));
        }),
        sameLetters: font('#waitlist-form button[type="submit"]') === font('body'),
      };
    });
    expect(parts.founder, `${lang}: the founder's mark is a square`).toBeCloseTo(1, 1);
    expect(parts.signs.length, lang).toBeGreaterThan(5);
    expect(Math.min(...parts.signs), `${lang}: room for the sign at a question`).toBeGreaterThanOrEqual(20);
    expect(parts.sameLetters, `${lang}: the button uses the letters of the page`).toBe(true);
  }
});

for (const width of [320, 360, 390, 768, 1024, 1440]) {
  test(`has no horizontal overflow or clipped primary CTA at ${width}px`, async ({ browser, baseURL }) => {
    for (const lang of ['tr', 'en']) await assertResponsiveLayout(browser, `${baseURL ?? '/'}?lang=${lang}`, width);
  });
}

async function assertResponsiveLayout(browser: Browser, url: string, width: number): Promise<void> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();

  try {
    await page.goto(url);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Oğuzhan Taşyaran' })).toBeVisible();
    await expect(page.locator('#primary-product-cta')).toBeVisible();

    const layout = await page.evaluate(() => {
      const cta = document.querySelector<HTMLElement>('#primary-product-cta');
      const rect = cta?.getBoundingClientRect();
      const header = [...document.querySelectorAll('.site-header .nav > *')]
        .filter((item) => item.getClientRects().length > 0)
        .map((item) => item.getBoundingClientRect());
      return {
        headerOnOneLine: header.every((item) => item.top < header[0].bottom),
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        ctaLeft: rect?.left ?? -1,
        ctaRight: rect?.right ?? Number.POSITIVE_INFINITY,
      };
    });

    expect(layout.headerOnOneLine, `${url}: the header fits on one line`).toBe(true);
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.bodyWidth).toBeLessThanOrEqual(layout.viewportWidth);
    expect(layout.ctaLeft).toBeGreaterThanOrEqual(0);
    expect(layout.ctaRight).toBeLessThanOrEqual(layout.viewportWidth);
  } finally {
    await context.close();
  }
}
