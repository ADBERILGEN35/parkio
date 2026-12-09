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
