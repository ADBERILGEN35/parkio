import { createMobileConfig } from '../env';

const baseEnv = {
  EXPO_PUBLIC_APP_ENV: 'hosted-beta',
  EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1',
} as const;

/** A flag typo must not close the app at every launch: it reads as unset, like the other flags. */
describe('createMobileConfig smartReturn flag', () => {
  it('accepts explicit true and false', () => {
    expect(
      createMobileConfig({ ...baseEnv, EXPO_PUBLIC_SMART_RETURN_ENABLED: 'true' }).features.smartReturn,
    ).toBe(true);
    expect(
      createMobileConfig({ ...baseEnv, EXPO_PUBLIC_SMART_RETURN_ENABLED: 'false' }).features.smartReturn,
    ).toBe(false);
  });

  it.each(['True', '1', 'yes', '', ' '])('reads %p as unset instead of failing startup', (value) => {
    expect(
      createMobileConfig({ ...baseEnv, EXPO_PUBLIC_SMART_RETURN_ENABLED: value }).features.smartReturn,
    ).toBe(false);
    expect(
      createMobileConfig({
        ...baseEnv,
        EXPO_PUBLIC_APP_ENV: 'development',
        EXPO_PUBLIC_SMART_RETURN_ENABLED: value,
      }).features.smartReturn,
    ).toBe(true);
  });
});
