import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const script = path.join(__dirname, '../../../scripts/validate-release-env.mjs');
const envSource = path.join(__dirname, '../env.ts');

const RELEASE_VALUES: Record<string, string> = {
  EXPO_PUBLIC_APP_ENV: 'hosted-beta',
  EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1',
  EXPO_PUBLIC_SMART_RETURN_ENABLED: 'true',
  EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED: 'true',
  EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED: 'false',
  EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED: 'true',
};

/**
 * Every value is given, so neither a local `.env.<profile>` nor eas.json fills one in, and the
 * test runner's own EXPO_PUBLIC_* values are left out.
 */
function validate(profile: string, overrides: Record<string, string> = {}) {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('EXPO_PUBLIC_') && key !== 'PARKIO_ALLOW_CLEARTEXT_API',
    ),
  );
  return spawnSync(process.execPath, [script, profile], {
    encoding: 'utf8',
    env: { ...inherited, ...RELEASE_VALUES, ...overrides } as NodeJS.ProcessEnv,
  });
}

/** The release check applies env.ts's rules before a build inlines the values. */
describe('validate-release-env', () => {
  it('accepts a release whose values fit the profile', () => {
    expect(validate('hosted-beta').status).toBe(0);
    expect(validate('preview').status).toBe(0);
    expect(validate('production', { EXPO_PUBLIC_APP_ENV: 'production' }).status).toBe(0);
  });

  it('refuses a flag value that the app would read as unset', () => {
    for (const value of ['yes', 'True', '1']) {
      const result = validate('hosted-beta', { EXPO_PUBLIC_SMART_RETURN_ENABLED: value });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('EXPO_PUBLIC_SMART_RETURN_ENABLED');
    }
    expect(validate('hosted-beta', { EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED: 'on' }).status).toBe(1);
  });

  it('refuses an app environment left over from another profile', () => {
    const result = validate('hosted-beta', { EXPO_PUBLIC_APP_ENV: 'development' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('profile "hosted-beta" builds "hosted-beta"');
    expect(validate('production', { EXPO_PUBLIC_APP_ENV: 'hosted-beta' }).status).toBe(1);
  });

  it('refuses a cleartext API outside development', () => {
    const result = validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:8080/api/v1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('https');
    expect(
      validate('development', {
        EXPO_PUBLIC_APP_ENV: 'development',
        EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:8080/api/v1',
      }).status,
    ).toBe(0);
  });

  describe('local end-to-end cleartext opt-in', () => {
    const emulatorApi = { EXPO_PUBLIC_API_BASE_URL: 'http://10.0.2.2:18080/api/v1' };
    const optIn = { PARKIO_ALLOW_CLEARTEXT_API: '1' };

    it('passes with the opt-in and an emulator or loopback host, and warns', () => {
      const result = validate('hosted-beta', { ...emulatorApi, ...optIn });
      expect(result.status).toBe(0);
      expect(result.stderr).toContain('PARKIO_ALLOW_CLEARTEXT_API=1');
      for (const host of ['10.0.3.2', 'localhost', '127.0.0.1']) {
        expect(
          validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: `http://${host}:18080/api/v1`, ...optIn }).status,
        ).toBe(0);
      }
    });

    it('refuses the emulator host without the opt-in', () => {
      const result = validate('hosted-beta', emulatorApi);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('must use https');
    });

    it('refuses the opt-in with a public http host', () => {
      const result = validate('hosted-beta', {
        EXPO_PUBLIC_API_BASE_URL: 'http://api.example.test/api/v1',
        ...optIn,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('only allows http to');
    });

    it('never honours the opt-in for production', () => {
      const result = validate('production', {
        EXPO_PUBLIC_APP_ENV: 'production',
        ...emulatorApi,
        ...optIn,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('never honoured for a production build');
    });
  });

  it('prints the API without user-info', () => {
    const result = validate('hosted-beta', {
      EXPO_PUBLIC_API_BASE_URL: 'https://user:pw@api.example.test:8443/api/v1',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('API_BASE_URL=https://api.example.test:8443/api/v1');
    expect(result.stdout).not.toContain('user:pw');
  });

  it('prints no part of a password that holds "/", "@" or ":", nor of a value that does not parse', () => {
    const secretish = ['pa/ss', 'p@ss', 'p:ss'];
    const values = [
      // "/" ends the authority: the parser reads "user:12" as host and port, the rest as the path
      'http://user:12/pa/ss@api.example.test/api/v1',
      'https://user:pa/ss@api.example.test/api/v1',
      'http://user:p@ss@api.example.test/api/v1',
      'http://user:p:ss@api.example.test/api/v1',
      'not a url p:ss p@ss pa/ss',
    ];
    for (const value of values) {
      for (const profile of ['hosted-beta', 'development']) {
        const result = validate(profile, {
          ...(profile === 'development' ? { EXPO_PUBLIC_APP_ENV: 'development' } : {}),
          EXPO_PUBLIC_API_BASE_URL: value,
        });
        const printed = `${result.stdout}${result.stderr}`;
        for (const part of secretish) expect(printed).not.toContain(part);
        expect(printed).not.toContain('user:');
      }
    }
    expect(validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: 'not a url' }).stderr).toContain(
      'must be a valid URL; the value set is not one (not printed)',
    );
  });

  it('prints no query or fragment, on success or in a refusal', () => {
    const query = '?key=test-value&x=1#frag-value';
    const ok = validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: `https://api.example.test/api/v1${query}` });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('API_BASE_URL=https://api.example.test/api/v1');
    const refused = validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: `http://api.example.test/api/v1${query}` });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('"http://api.example.test/api/v1"');
    for (const printed of [ok.stdout + ok.stderr, refused.stdout + refused.stderr]) {
      expect(printed).not.toContain('test-value');
      expect(printed).not.toContain('frag-value');
    }
  });

  it('prints no user-info in its refusals either', () => {
    const refusals = [
      // not a URL
      validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: 'https://user:pw@exa mple.test/api' }),
      // cleartext outside development
      validate('hosted-beta', { EXPO_PUBLIC_API_BASE_URL: 'http://user:pw@api.example.test/api/v1' }),
      // cleartext to a host the opt-in does not cover
      validate('hosted-beta', {
        EXPO_PUBLIC_API_BASE_URL: 'http://user:pw@api.example.test/api/v1',
        PARKIO_ALLOW_CLEARTEXT_API: '1',
      }),
    ];
    for (const result of refusals) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('[validate-release-env]');
      expect(result.stderr).not.toContain('user:pw');
    }
  });

  it('refuses a profile it does not know', () => {
    expect(validate('staging-typo').status).toBe(1);
  });

  it('checks the same variables that env.ts reads', () => {
    const names = (text: string) => new Set(text.match(/EXPO_PUBLIC_[A-Z_]+/g));
    expect(names(fs.readFileSync(script, 'utf8'))).toEqual(names(fs.readFileSync(envSource, 'utf8')));
  });
});
