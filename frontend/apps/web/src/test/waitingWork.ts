import { http, HttpResponse } from 'msw';
import { API_BASE, server } from './server';

/** How much of each kind the staff lists hold; everything not named is empty. */
export interface WaitingWork {
  spots?: number;
  openCases?: number;
  casesInReview?: number;
  decidedCases?: number;
  openAppeals?: number;
  decidedAppeals?: number;
}

const rows = (kind: string, count: number, status: string) =>
  Array.from({ length: count }, (_, index) => ({ id: `${kind}-${status}-${index}`, status }));

/**
 * Answers the three staff lists as the services do: the review queue with at most 100 spots, the cases with
 * the undecided ones first, the appeals of one status or of all, and the last two cut to the page asked for
 * (200 rows when none is named).
 */
export function answerWaitingWork(work: WaitingWork = {}): void {
  const { spots = 0, openCases = 0, casesInReview = 0, decidedCases = 0, openAppeals = 0, decidedAppeals = 0 } = work;
  const pageOf = (request: Request, all: { status: string }[]) => {
    const asked = new URL(request.url).searchParams;
    const status = asked.get('status');
    const size = Number(asked.get('size') ?? 200);
    const from = Number(asked.get('page') ?? 0) * size;
    return HttpResponse.json(all.filter((row) => !status || row.status === status).slice(from, from + size));
  };
  server.use(
    http.get(`${API_BASE}/parking/review-queue`, () =>
      HttpResponse.json(rows('spot', spots, 'PENDING_REVIEW').slice(0, 100)),
    ),
    http.get(`${API_BASE}/moderation/cases`, ({ request }) =>
      pageOf(request, [
        ...rows('case', openCases, 'OPEN'),
        ...rows('case', casesInReview, 'IN_REVIEW'),
        ...rows('case', decidedCases, 'RESOLVED'),
      ]),
    ),
    http.get(`${API_BASE}/moderation/appeals`, ({ request }) =>
      pageOf(request, [...rows('appeal', openAppeals, 'OPEN'), ...rows('appeal', decidedAppeals, 'REJECTED')]),
    ),
  );
}
