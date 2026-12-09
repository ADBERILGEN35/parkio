import { parseResponseContract, type UnknownEnumFallbacks } from '@parkio/validation';
import { ContractValidationError } from './errors';

type ResponseSchema<T> = Parameters<typeof parseResponseContract<T>>[0];

/**
 * Parse a server answer against its contract. Enum members added on the server after this build
 * do not fail the answer (see `parseResponseContract`); any other mismatch throws
 * {@link ContractValidationError} whose cause lists the failing paths, without their values.
 */
export function parseResponse<T>(
  schema: ResponseSchema<T>,
  data: unknown,
  fallbacks?: UnknownEnumFallbacks,
): T {
  const parsed = parseResponseContract(schema, data, fallbacks);
  if (!parsed.success) {
    throw new ContractValidationError(undefined, { cause: { issues: parsed.issues } });
  }
  return parsed.data;
}
