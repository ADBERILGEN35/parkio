import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryOnlyTokenStorage } from './token-storage';

describe('MemoryOnlyTokenStorage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('signs out when the browser blocks storage', () => {
    const storage = new MemoryOnlyTokenStorage();
    storage.setTokens({ accessToken: 'test-access-value', refreshToken: undefined });
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });

    expect(() => storage.clearTokens()).not.toThrow();
    expect(storage.getAccessToken()).toBeNull();
  });
});
