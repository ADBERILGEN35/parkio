import { ValidationError } from './sdk-errors';

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Runs `request` with a UUID path id, percent-encoded (#683). Spot, facility and session ids
 * are UUIDs; anything else from a route or deep link is refused before a request is sent: a
 * blank id names the collection, `nearby` or `history` another endpoint, and `..` is
 * resolved away by URL parsing. The refusal is a {@link ValidationError}, as a 400 would be.
 */
export function withUuidPathId<T>(
  id: string,
  name: string,
  request: (encodedId: string) => Promise<T>,
): Promise<T> {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    return Promise.reject(
      new ValidationError(400, {
        code: 'INVALID_PATH_ID',
        message: `${name} must be a UUID.`,
        traceId: '',
        timestamp: new Date().toISOString(),
        fieldErrors: [{ field: name, message: 'must be a UUID' }],
      }),
    );
  }
  return request(encodeURIComponent(id));
}
