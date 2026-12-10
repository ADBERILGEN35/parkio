import { Linking } from 'react-native';
import { redirectSystemPath } from '../../../app/+native-intent';

/** https links that open the app go to its own screens for exactly the claimed pages. */
describe('verified app link routing', () => {
  let openURL: jest.SpyInstance;

  beforeEach(() => {
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  });

  afterEach(() => {
    openURL.mockRestore();
  });

  const route = (path: string) => redirectSystemPath({ path, initial: true });

  it('opens e-mail verification and password reset with their token', () => {
    expect(route('https://parkio.example/verify-email?token=abc-123')).toBe('/verify-email?token=abc-123');
    expect(route('https://parkio.example/reset-password?token=abc-123')).toBe(
      '/reset-password?token=abc-123',
    );
    expect(openURL).not.toHaveBeenCalled();
  });

  it('opens a spot page on the spot screen', () => {
    expect(route('https://parkio.example/spots/7f0c6a52-0d7e-4c55-9a1e-2f4b8c1d9e00')).toBe(
      '/spots/7f0c6a52-0d7e-4c55-9a1e-2f4b8c1d9e00',
    );
  });

  it('sends any other https page back to the browser', () => {
    expect(route('https://parkio.example/admin/users')).toBe('/');
    expect(route('https://parkio.example/spots/a/b')).toBe('/');
    expect(route('https://parkio.example/')).toBe('/');
    expect(openURL).toHaveBeenCalledTimes(3);
    expect(openURL).toHaveBeenCalledWith('https://parkio.example/admin/users');
  });

  it('leaves the app scheme and in-app paths as they were', () => {
    expect(route('parkio-v2://verify-email?token=abc')).toBe('parkio-v2://verify-email?token=abc');
    expect(route('/map')).toBe('/map');
    expect(openURL).not.toHaveBeenCalled();
  });
});
