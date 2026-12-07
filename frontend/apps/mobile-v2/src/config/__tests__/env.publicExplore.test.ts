import { createMobileConfig } from '../env';

const baseEnv = {
  EXPO_PUBLIC_APP_ENV: 'hosted-beta',
  EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1',
} as const;

/** #679: anonymous Explore has its own client flag, as web's VITE_PUBLIC_EXPLORE_ENABLED. */
describe('createMobileConfig publicExplore flag', () => {
  it('accepts explicit true', () => {
    const config = createMobileConfig({ ...baseEnv, EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED: 'true' });
    expect(config.features.publicExplore).toBe(true);
  });

  it('accepts explicit false', () => {
    const config = createMobileConfig({ ...baseEnv, EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED: 'false' });
    expect(config.features.publicExplore).toBe(false);
  });

  it('is off when unset, like web', () => {
    expect(createMobileConfig({ ...baseEnv }).features.publicExplore).toBe(false);
    expect(
      createMobileConfig({ ...baseEnv, EXPO_PUBLIC_APP_ENV: 'development' }).features.publicExplore,
    ).toBe(false);
  });

  it('treats a malformed value as off without failing startup', () => {
    const config = createMobileConfig({ ...baseEnv, EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED: 'yes' });
    expect(config.features.publicExplore).toBe(false);
  });
});
