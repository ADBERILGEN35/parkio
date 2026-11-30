/** A moderation case id, as a decision notification carries it (`metadata.caseId`, push `data.caseId`). */
const CASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The screen that opens the appeal of a decision about the user (#667): "Bildirimlerim" on
 * that case. Null when the value is not a case id, so a malformed payload never builds a route.
 */
export function appealRouteFor(caseId: unknown): string | null {
  return typeof caseId === 'string' && CASE_ID.test(caseId)
    ? `/(main)/reports?caseId=${caseId}`
    : null;
}
