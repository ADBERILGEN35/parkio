import { mySpotsQueryOptions, spotMediaAccessUrlQueryOptions } from '../query-options/parking';
import { parkingKeys } from '../keys';
import { parkingApi } from '@/services/api';

jest.mock('@/services/api', () => ({
  parkingApi: {
    getSpotMediaAccessUrl: jest.fn(async () => ({ accessUrl: 'https://photos.example.test/a.jpg' })),
    getMySpots: jest.fn(async () => []),
  },
}));

const getSpotMediaAccessUrl = parkingApi.getSpotMediaAccessUrl as jest.Mock;
const signal = new AbortController().signal;

describe('spot photo link variants', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps the small copy and the original under different cache entries', () => {
    const small = spotMediaAccessUrlQueryOptions('s1', 'small').queryKey;
    const original = spotMediaAccessUrlQueryOptions('s1').queryKey;
    expect(small).not.toEqual(original);
    expect(original).toEqual(spotMediaAccessUrlQueryOptions('s1', 'original').queryKey);
  });

  it('keeps both entries under the spot, so clearing a spot clears its photo links', () => {
    const prefix = parkingKeys.spot('s1');
    for (const variant of ['small', 'original'] as const) {
      expect(spotMediaAccessUrlQueryOptions('s1', variant).queryKey.slice(0, prefix.length)).toEqual(prefix);
    }
  });

  it('asks for the small copy by name', async () => {
    await spotMediaAccessUrlQueryOptions('s1', 'small').queryFn!({ signal } as never);
    expect(getSpotMediaAccessUrl).toHaveBeenCalledWith('s1', { signal, variant: 'small' });
  });

  it('sends no variant for the original, as an older server expects', async () => {
    await spotMediaAccessUrlQueryOptions('s1').queryFn!({ signal } as never);
    expect(getSpotMediaAccessUrl).toHaveBeenCalledWith('s1', { signal });
  });
});

describe('my spots', () => {
  it('asks for a bounded list', async () => {
    await mySpotsQueryOptions().queryFn!({ signal } as never);
    expect(parkingApi.getMySpots).toHaveBeenCalledWith({ signal, limit: 200 });
  });
});
