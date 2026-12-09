import { effectiveMediaVariant } from '@parkio/types';
import {
  mediaAccessUrlResponseSchema,
  spotMediaAccessUrlResponseSchema,
} from '@parkio/validation';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApiClient } from './client';
import { createMediaApi } from './media';
import { createParkingApi } from './parking';
import { ValidationError } from './sdk-errors';
import { MemoryTokenStorage } from './token-storage';

const BASE = 'http://api.test/api/v1';
const MEDIA_ID = 'b7e486a0-0000-4000-8000-0000000000aa';
const SPOT_ID = 'c1d2e3f4-0000-4000-8000-0000000000bb';
const EXPIRES_AT = '2026-12-09T12:05:00Z';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const client = createApiClient({ baseURL: BASE, tokenStorage: new MemoryTokenStorage() });
const mediaApi = createMediaApi(client);
const parkingApi = createParkingApi(client);

/** Records the query string of each call and answers with `variant` when one was given. */
function recordQueries(path: string, answer: (variant: string | null) => Record<string, unknown>) {
  const queries: string[] = [];
  server.use(
    http.get(`${BASE}${path}`, ({ request }) => {
      const url = new URL(request.url);
      queries.push(url.search);
      return HttpResponse.json(answer(url.searchParams.get('variant')));
    }),
  );
  return queries;
}

describe('mediaApi.getMediaAccessUrl', () => {
  const answer = (variant: string | null) => ({
    mediaId: MEDIA_ID,
    accessUrl: 'https://media.example/photo',
    expiresAt: EXPIRES_AT,
    ...(variant ? { variant } : {}),
  });

  it('sends no variant parameter unless one is asked for', async () => {
    const queries = recordQueries(`/media/${MEDIA_ID}/access-url`, answer);
    const result = await mediaApi.getMediaAccessUrl(MEDIA_ID);
    expect(queries).toEqual(['']);
    expect(effectiveMediaVariant(result)).toBe('original');
  });

  it('asks for the small copy', async () => {
    const queries = recordQueries(`/media/${MEDIA_ID}/access-url`, answer);
    const result = await mediaApi.getMediaAccessUrl(MEDIA_ID, { variant: 'small' });
    expect(queries).toEqual(['?variant=small']);
    expect(effectiveMediaVariant(result)).toBe('small');
  });

  it('refuses a media id that is not a UUID before sending', async () => {
    await expect(mediaApi.getMediaAccessUrl('../upload')).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('parkingApi.getSpotMediaAccessUrl variant', () => {
  it('sends no variant parameter by default and the asked copy otherwise', async () => {
    const queries = recordQueries(`/parking/spots/${SPOT_ID}/media-access-url`, () => ({
      spotId: SPOT_ID,
      mediaId: MEDIA_ID,
      accessUrl: 'https://media.example/spot',
      expiresAt: EXPIRES_AT,
    }));
    await parkingApi.getSpotMediaAccessUrl(SPOT_ID);
    await parkingApi.getSpotMediaAccessUrl(SPOT_ID, { variant: 'original' });
    const olderServer = await parkingApi.getSpotMediaAccessUrl(SPOT_ID, { variant: 'small' });
    expect(queries).toEqual(['', '?variant=original', '?variant=small']);
    // An older parking-service ignores the parameter and leaves the field out.
    expect(effectiveMediaVariant(olderServer)).toBe('original');
  });
});

describe('effectiveMediaVariant', () => {
  it('reads a missing, empty, null or unknown variant as the original', () => {
    expect(effectiveMediaVariant({})).toBe('original');
    expect(effectiveMediaVariant({ variant: null })).toBe('original');
    expect(effectiveMediaVariant({ variant: '' })).toBe('original');
    expect(effectiveMediaVariant({ variant: 'thumbnail' })).toBe('original');
    expect(effectiveMediaVariant({ variant: 'original' })).toBe('original');
    expect(effectiveMediaVariant({ variant: 'small' })).toBe('small');
  });
});

describe('access URL response schemas', () => {
  const media = { mediaId: MEDIA_ID, accessUrl: 'https://media.example/photo', expiresAt: EXPIRES_AT };
  const spot = { ...media, spotId: SPOT_ID };

  it.each([
    ['media', mediaAccessUrlResponseSchema, media],
    ['spot', spotMediaAccessUrlResponseSchema, spot],
  ] as const)('%s link accepts an answer with, without or with an unknown variant', (_, schema, base) => {
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.parse({ ...base, variant: 'small' }).variant).toBe('small');
    expect(schema.parse({ ...base, variant: 'thumbnail' }).variant).toBe('thumbnail');
    expect(schema.safeParse({ ...base, variant: null }).success).toBe(true);
  });
});
