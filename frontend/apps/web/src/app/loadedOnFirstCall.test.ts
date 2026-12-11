import { describe, expect, it, vi } from 'vitest';
import { loadedOnFirstCall } from './loadedOnFirstCall';

interface PetsApi {
  readonly getPet: (id: string) => Promise<string>;
  readonly listPets: () => Promise<string[]>;
}

function petsApi(prefix: string): PetsApi {
  return {
    getPet: (id) => Promise.resolve(`${prefix}:${id}`),
    listPets: () => Promise.resolve([`${prefix}:a`]),
  };
}

describe('loadedOnFirstCall', () => {
  it('loads nothing until the first call, then loads once for every call', async () => {
    const load = vi.fn(() => Promise.resolve(petsApi('loaded')));
    const api = loadedOnFirstCall(load, ['getPet', 'listPets']);

    expect(load).not.toHaveBeenCalled();
    await expect(Promise.all([api.getPet('1'), api.listPets(), api.getPet('2')])).resolves.toEqual([
      'loaded:1',
      ['loaded:a'],
      'loaded:2',
    ]);
    await expect(api.getPet('3')).resolves.toBe('loaded:3');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('has the listed methods only, works unbound and cannot be changed', async () => {
    const api = loadedOnFirstCall(() => Promise.resolve(petsApi('loaded')), ['getPet', 'listPets']);
    const { getPet } = api;

    expect(Object.keys(api)).toEqual(['getPet', 'listPets']);
    expect('then' in api).toBe(false);
    expect(Object.isFrozen(api)).toBe(true);
    await expect(getPet('1')).resolves.toBe('loaded:1');
  });

  it('rejects the calls of a failed load and loads again on the next call', async () => {
    const lost = new Error('chunk not found');
    const load = vi
      .fn<() => Promise<PetsApi>>()
      .mockRejectedValueOnce(lost)
      .mockResolvedValue(petsApi('second'));
    const api = loadedOnFirstCall(load, ['getPet', 'listPets']);

    await expect(Promise.all([api.getPet('1'), api.listPets()])).rejects.toBe(lost);
    expect(load).toHaveBeenCalledTimes(1);
    await expect(api.getPet('2')).resolves.toBe('second:2');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('passes the answer of the client method on, rejections included', async () => {
    const refused = new Error('403');
    const api = loadedOnFirstCall(
      (): Promise<PetsApi> => Promise.resolve({ ...petsApi('loaded'), getPet: () => Promise.reject(refused) }),
      ['getPet', 'listPets'],
    );

    await expect(api.getPet('1')).rejects.toBe(refused);
    await expect(api.listPets()).resolves.toEqual(['loaded:a']);
  });

  it('refuses at compile time a list that misses a method, names one the client lacks, or is not written out', () => {
    const load = () => Promise.resolve(petsApi('loaded'));
    // @ts-expect-error listPets is not listed
    expect(Object.keys(loadedOnFirstCall(load, ['getPet']))).toEqual(['getPet']);
    // @ts-expect-error deletePet is not a method of the client
    expect(() => loadedOnFirstCall(load, ['getPet', 'listPets', 'deletePet'])).not.toThrow();
    const typedAsArray: ('getPet' | 'listPets')[] = ['getPet'];
    // @ts-expect-error a list typed as a plain array could leave methods out unnoticed
    expect(Object.keys(loadedOnFirstCall(load, typedAsArray))).toEqual(['getPet']);
  });
});
