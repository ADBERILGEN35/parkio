/**
 * The return notification (`SMART_RETURN_AVAILABLE`) opens the map on the return outcome, parking around
 * the saved home (#780). The map shows it ahead of the morning prompt, which may follow once the visitor
 * has dismissed it or left the map, or on a later open.
 */
export const SMART_RETURN_OUTCOME_PARAM = 'smartReturn';

export const SMART_RETURN_OUTCOME_ROUTE = `/(main)/(tabs)/map?${SMART_RETURN_OUTCOME_PARAM}=1`;

/** The return notification, by its type or by its deep link; the push and the list carry both. */
export function isSmartReturnOutcome(type: unknown, deeplink: string): boolean {
  return type === 'SMART_RETURN_AVAILABLE' || deeplink.includes(`${SMART_RETURN_OUTCOME_PARAM}=1`);
}
