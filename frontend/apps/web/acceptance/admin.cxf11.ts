import { expect, test, type Page, type Route } from '@playwright/test';
import { admin, escapeRegExp, installMockApi, member, snap, spaGoto, t, waitForApp } from './support';

/**
 * CX-F11 scenario F (the negative half): a signed-in user without the admin role does not get the
 * admin area, and the client never calls an admin API for them. The positive half, the admin shell
 * in Turkish and English, is e2e/locale.spec.ts Flow C, which the candidate run includes.
 */

/**
 * Admin-only API paths, as the api-client calls them:
 * - by the gateway's ADMIN_ONLY rules: any `admin` path segment (`/admin/...`, `/waitlist/admin`,
 *   `/waitlist/admin/summary`), the confirmed-waitlist export `/waitlist/export`, and the analytics
 *   dashboards under `/analytics/`;
 * - by moderation-service itself: resolving an appeal (`POST /moderation/appeals/{id}/resolve`), which
 *   it allows for ADMIN only although the gateway lets moderators through.
 *
 * The other moderation routes and the AI-validation routes are privileged (moderator or admin): case
 * resolution needs ADMIN only for some actions in its body, which a path cannot show.
 */
function isAdminScoped(call: string): boolean {
  const path = call.slice(call.indexOf(' ') + 1);
  return (
    path.split('/').includes('admin') ||
    path === '/waitlist/export' ||
    path.startsWith('/waitlist/export/') ||
    path.startsWith('/analytics/') ||
    /^\/moderation\/appeals\/[^/]+\/resolve$/.test(path)
  );
}
for (const locale of ['tr', 'en'] as const) {
  test(`a user without the admin role does not reach the admin area (${locale})`, async ({ page }, testInfo) => {
    const api = await installMockApi(page, locale, { signedIn: member });
    await page.goto('/map');
    await waitForApp(page);
    await expect(page).toHaveURL(/\/map$/);

    for (const target of ['/admin', '/admin/users', '/admin/waitlist']) {
      await spaGoto(page, target);
      // Denial is shown, not just the admin page missing: an empty page would pass the checks below.
      await expect(page.getByText(t(locale, 'common', 'accessDenied.adminRequired'))).toBeVisible();
      await expect(page.getByRole('heading', { name: t(locale, 'admin', 'dashboard.title') })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: t(locale, 'admin', 'users.title') })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: t(locale, 'admin', 'waitlist.title') })).toHaveCount(0);
    }
    await snap(page, testInfo, '1-admin-denied');
    expect(api.requests.filter(isAdminScoped)).toEqual([]);
  });
}

/*
 * The admin half: final moderation decisions are confirmed before they are sent, and the dashboard
 * stays readable on a phone. The API answers below take precedence over the shared mock.
 */

const CASE_ID = '0b8f6c3a-0000-0000-0000-00000000cf21';
const APPEAL_ID = '0b8f6c3a-0000-0000-0000-00000000cf22';
const OTHER_MODERATOR_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc96433';
const APPELLANT_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc96444';

type Row = { id: string } & Record<string, unknown>;

/** A case about an account, opened for spam, that another moderator holds. */
const heldCase: Row = {
  id: CASE_ID,
  targetType: 'USER',
  targetId: APPELLANT_ID,
  reason: 'SPAM_BEHAVIOR',
  severity: 'MEDIUM',
  status: 'IN_REVIEW',
  assignedModeratorId: OTHER_MODERATOR_ID,
  reportCount: 2,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-12-01T09:00:00Z',
  updatedAt: '2026-12-01T09:05:00Z',
  resolvedAt: null,
};

/** An appeal against a points penalty, as a server that names the appealed decision sends it. */
const pointsAppeal: Row = {
  id: APPEAL_ID,
  appealUserId: APPELLANT_ID,
  caseId: CASE_ID,
  note: 'I did not send spam.',
  status: 'OPEN',
  resolverModeratorId: null,
  resolutionNote: null,
  createdAt: '2026-12-02T10:00:00Z',
  resolvedAt: null,
  caseTargetType: 'USER',
  caseTargetId: APPELLANT_ID,
  caseReason: 'SPAM_BEHAVIOR',
  caseResolutionAction: 'DEDUCT_POINTS',
  caseResolvedAt: '2026-12-01T09:10:00Z',
};

interface ModerationMock {
  /** Every moderation write, in order, as "METHOD /path?query". */
  writes: string[];
  /** The body of every appeal resolution sent. */
  appealResolutions: unknown[];
}

/** Answers the moderation page's calls with these cases and appeals; any other call falls through. */
async function mockModeration(page: Page, data: { cases: Row[]; appeals: Row[] }): Promise<ModerationMock> {
  const mock: ModerationMock = { writes: [], appealResolutions: [] };
  let cases = data.cases;
  await page.route(
    (url) => /\/api\/v1\/(moderation\/|parking\/review-queue$)/.test(url.pathname),
    async (route: Route) => {
      const request = route.request();
      const url = new URL(request.url());
      const apiPath = url.pathname.replace(/^.*\/api\/v1/, '');
      const method = request.method();
      if (method !== 'GET') mock.writes.push(`${method} ${apiPath}${url.search}`);
      const json = (body: unknown) => route.fulfill({ json: body });
      // As the server does: without a status every row, with one only the rows that have it.
      const asked = url.searchParams.get('status');
      const withStatus = (rows: Row[]) => rows.filter((row) => asked === null || row.status === asked);
      if (method === 'GET' && (apiPath === '/parking/review-queue' || apiPath === '/moderation/reports')) return json([]);
      if (method === 'GET' && apiPath === '/moderation/cases') return json(withStatus(cases));
      if (method === 'GET' && apiPath === '/moderation/appeals') return json(withStatus(data.appeals));
      if (method === 'GET' && apiPath === `/moderation/cases/${CASE_ID}/reports`) return json([]);
      const caseRead = /^\/moderation\/cases\/([^/]+)$/.exec(apiPath);
      const found = caseRead ? cases.find((row) => row.id === caseRead[1]) : undefined;
      if (method === 'GET' && found) return json(found);
      if (method === 'POST' && apiPath === `/moderation/cases/${CASE_ID}/assign`) {
        cases = cases.map((row) => (row.id === CASE_ID ? { ...row, assignedModeratorId: admin.id } : row));
        return json(cases.find((row) => row.id === CASE_ID));
      }
      if (method === 'POST' && apiPath === `/moderation/appeals/${APPEAL_ID}/resolve`) {
        const body = request.postDataJSON() as { accepted: boolean };
        mock.appealResolutions.push(body);
        return json({ ...pointsAppeal, status: body.accepted ? 'ACCEPTED' : 'REJECTED', resolverModeratorId: admin.id });
      }
      return route.fallback();
    },
  );
  return mock;
}

test('an admin is asked before taking over a case another moderator holds (tr)', async ({ page }, testInfo) => {
  const locale = 'tr';
  await installMockApi(page, locale, { signedIn: admin });
  const moderation = await mockModeration(page, { cases: [heldCase], appeals: [] });
  await page.goto('/admin/moderation');
  await waitForApp(page);

  const reason = t(locale, 'moderation', 'reason.SPAM_BEHAVIOR');
  await page.getByRole('main').getByRole('button', { name: new RegExp(escapeRegExp(reason)) }).click();
  const detail = page.getByRole('region', { name: t(locale, 'moderation', 'detail.title') });
  await detail.getByRole('button', { name: t(locale, 'moderation', 'detail.assignToMe') }).click();

  const dialog = page.getByRole('dialog', { name: t(locale, 'moderation', 'detail.takeOverTitle') });
  await expect(dialog).toBeVisible();
  await snap(page, testInfo, '2-take-over-asked');
  expect(moderation.writes).toEqual([]);
  await dialog.getByRole('button', { name: t(locale, 'moderation', 'detail.takeOver') }).click();

  await expect(page.getByText(t(locale, 'moderation', 'detail.assignSuccess'))).toBeVisible();
  expect(moderation.writes).toEqual([`POST /moderation/cases/${CASE_ID}/assign?takeOver=true`]);
});

test('an admin sees what accepting an appeal gives back and confirms it (tr)', async ({ page }, testInfo) => {
  const locale = 'tr';
  await installMockApi(page, locale, { signedIn: admin });
  const moderation = await mockModeration(page, { cases: [], appeals: [pointsAppeal] });
  await page.goto('/admin/moderation');
  await waitForApp(page);

  const givesBack = t(locale, 'moderation', 'appeals.givesBack.DEDUCT_POINTS');
  const resolve = page.getByRole('button', { name: t(locale, 'moderation', 'appeals.resolveAppeal') });
  await expect(page.getByText(givesBack)).toBeVisible();
  await page.getByRole('radio', { name: t(locale, 'moderation', 'appeals.accept') }).check();
  await resolve.click();

  const dialog = page.getByRole('dialog', { name: t(locale, 'moderation', 'appeals.confirmAcceptTitle') });
  await expect(dialog).toContainText(givesBack);
  await dialog.getByRole('button', { name: t(locale, 'admin', 'common.cancel') }).click();
  await expect(dialog).toHaveCount(0);
  expect(moderation.appealResolutions).toEqual([]);

  await resolve.click();
  await snap(page, testInfo, '3-appeal-confirm');
  await dialog.getByRole('button', { name: t(locale, 'moderation', 'appeals.confirmAccept') }).click();
  await expect(page.getByText(t(locale, 'moderation', 'appeals.resolveSuccess'))).toBeVisible();
  expect(moderation.appealResolutions).toEqual([{ accepted: true, note: null }]);
});

const DASHBOARD_METRICS = [
  'totalUsers',
  'verified',
  'unverified',
  'activeSessions',
  'registeredToday',
  'last7Days',
  'last30Days',
  'verificationRate',
  'spotsCreated',
  'claims',
  'rejected',
  'pointsEarned',
  'notifications',
];

test('the admin dashboard keeps every card label inside its card on a phone (tr)', async ({ page }, testInfo) => {
  const locale = 'tr';
  await page.setViewportSize({ width: 360, height: 740 });
  await installMockApi(page, locale, { signedIn: admin });
  await page.route(
    (url) => /\/api\/v1\/admin\/dashboard$/.test(url.pathname),
    (route) =>
      route.fulfill({
        json: {
          totalUsers: 1234,
          usersByStatus: { ACTIVE: 1200, ERASED: 34 },
          verifiedUsers: 1100,
          unverifiedUsers: 100,
          registrationsToday: 12,
          registrationsLast7Days: 80,
          registrationsLast30Days: 300,
          verificationConversionRate: 0.92,
          activeSessionCount: 450,
        },
      }),
  );
  await page.route(
    (url) => /\/api\/v1\/analytics\/overview$/.test(url.pathname),
    (route) =>
      route.fulfill({
        json: {
          totalParkingCreated: 870,
          totalParkingVerified: 320,
          totalParkingClaimed: 80,
          totalParkingRejected: 40,
          totalPointsEarned: 15000,
          totalLevelUps: 60,
          totalNotificationsCreated: 2100,
        },
      }),
  );
  await page.goto('/admin');
  await waitForApp(page);
  const main = page.getByRole('main');
  await expect(main.getByText(t(locale, 'admin', 'dashboard.metrics.spotsCreated'), { exact: true })).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });

  // Two cards share a row: a label wider than its card ran past the edge and was cut there.
  // One pixel is left for rounding; a cut word overflowed by tens of pixels.
  for (const metric of DASHBOARD_METRICS) {
    const labels = main.getByText(t(locale, 'admin', `dashboard.metrics.${metric}`), { exact: true });
    await expect(labels.first()).toBeVisible();
    const overflow = await labels.evaluateAll((nodes) => nodes.map((node) => node.scrollWidth - node.clientWidth));
    expect(overflow.every((pixels) => pixels <= 1), `${metric} runs past its card by ${overflow.join(', ')} px`).toBe(
      true,
    );
  }
  await snap(page, testInfo, '4-dashboard-360');
});
