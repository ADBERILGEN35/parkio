/**
 * Verified https links for `expo prebuild` (the committed android/ tree carries the same filter in
 * android/app/src/appLinks/AndroidManifest.xml, merged by Gradle when parkio.appLinkHost is set).
 *
 * The app claims exactly the pages it can show: e-mail verification, password reset and a spot
 * page. Nothing is added unless PARKIO_APP_LINK_HOST names the web host, because without the
 * signing certificate fingerprint (Android) and the team id (iOS) served by that host the claim
 * could not be verified.
 */
const APP_LINK_PATHS = [
  { path: '/verify-email' },
  { path: '/reset-password' },
  { pathPrefix: '/spots/' },
];

const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

function withVerifiedAppLinks(config, host = process.env.PARKIO_APP_LINK_HOST) {
  const appLinkHost = (host ?? '').trim();
  if (!appLinkHost) return config;
  if (!HOST_PATTERN.test(appLinkHost)) {
    throw new Error(`PARKIO_APP_LINK_HOST must be a bare lower-case host name; got '${appLinkHost}'`);
  }
  return {
    ...config,
    android: {
      ...config.android,
      intentFilters: [
        ...(config.android?.intentFilters ?? []),
        {
          action: 'VIEW',
          autoVerify: true,
          category: ['BROWSABLE', 'DEFAULT'],
          data: APP_LINK_PATHS.map((path) => ({ scheme: 'https', host: appLinkHost, ...path })),
        },
      ],
    },
    ios: {
      ...config.ios,
      associatedDomains: [...(config.ios?.associatedDomains ?? []), `applinks:${appLinkHost}`],
    },
  };
}

module.exports = withVerifiedAppLinks;
module.exports.APP_LINK_PATHS = APP_LINK_PATHS;
