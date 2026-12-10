import { parseResponseContract, type UnknownEnumFallbacks } from '@parkio/validation';
import { ContractValidationError } from './errors';
import type { ObservabilityPorts } from './observability';

type ResponseSchema<T> = Parameters<typeof parseResponseContract<T>>[0];

export interface ResponseParseOptions {
  /** Stable, low-cardinality name of the answer, such as `parking.recommendations`. */
  readonly contract: string;
  readonly fallbacks?: UnknownEnumFallbacks;
  readonly observability?: ObservabilityPorts;
}

export interface ParsedResponse<T> {
  readonly data: T;
  readonly droppedItems: number;
  readonly fallbacksApplied: number;
}

/**
 * Parse a server answer against its contract. Enum members added on the server after this build
 * do not fail the answer (see `parseResponseContract`): the items left out and the fallbacks
 * applied are reported, with the contract name and counts only, to the observability ports. Any
 * other mismatch throws {@link ContractValidationError} whose cause lists the failing paths,
 * without their values.
 */
export function parseResponseDetailed<T>(
  schema: ResponseSchema<T>,
  data: unknown,
  options: ResponseParseOptions,
): ParsedResponse<T> {
  const parsed = parseResponseContract(schema, data, options.fallbacks);
  if (!parsed.success) {
    throw new ContractValidationError(undefined, { cause: { issues: parsed.issues } });
  }
  const { droppedItems, fallbacksApplied } = parsed;
  try {
    if (droppedItems > 0 || fallbacksApplied > 0) {
      const attributes = { contract: options.contract };
      const { logger, metrics } = options.observability ?? {};
      if (droppedItems > 0) {
        metrics?.increment({
          name: 'sdk.contract.unknown_enum.items_dropped',
          value: droppedItems,
          attributes,
        });
      }
      if (fallbacksApplied > 0) {
        metrics?.increment({
          name: 'sdk.contract.unknown_enum.fallbacks_applied',
          value: fallbacksApplied,
          attributes,
        });
      }
      logger?.log({
        level: 'warn',
        message: 'response carried enum values this build does not know',
        attributes: { ...attributes, droppedItems, fallbacksApplied },
      });
    }
  } catch {
    // Reporting is best effort: a failing port must never fail an answer that parsed.
  }
  return { data: parsed.data, droppedItems, fallbacksApplied };
}

export function parseResponse<T>(
  schema: ResponseSchema<T>,
  data: unknown,
  options: ResponseParseOptions,
): T {
  return parseResponseDetailed(schema, data, options).data;
}

function isDiscoveryItem(item: unknown): boolean {
  return typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string';
}

/**
 * A discovery answer (nearby spots, car parks or roadside segments): a list of objects with a text
 * id, as parking-service sends. Any other 200 (a captive portal's HTML page, an object, a misrouted
 * proxy's answer) throws {@link ContractValidationError}, the error of a failed request, so a screen
 * shows its list error instead of breaking (E2E-WB-40). Coordinates stay the screens' to check: they
 * leave out an item they cannot place, as before.
 */
export function discoveryList<T>(data: unknown): T[] {
  if (Array.isArray(data) && data.every(isDiscoveryItem)) return data as T[];
  throw new ContractValidationError(undefined, { cause: { issues: [{ path: '', code: 'invalid_type' }] } });
}

/** An Explore discovery: an object whose `facilities` is a {@link discoveryList}. */
export function discoveryEnvelope<T extends { facilities: unknown[] }>(data: unknown): T {
  discoveryList((data as { facilities?: unknown } | null)?.facilities);
  return data as T;
}
