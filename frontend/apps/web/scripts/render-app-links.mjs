#!/usr/bin/env node
/**
 * Verified app links for the web host, written at image build time (frontend/apps/web/Dockerfile).
 *
 *   PARKIO_ANDROID_CERT_SHA256  SHA-256 fingerprint(s) of the app signing certificate, AA:BB:... (32 bytes),
 *                               comma-separated for more than one -> .well-known/assetlinks.json
 *   PARKIO_APPLE_TEAM_ID        Apple Developer team id (10 characters) -> .well-known/apple-app-site-association
 *   PARKIO_ANDROID_PACKAGE      Android application id (default: the mobile app's, frontend/apps/mobile-v2/app.json)
 *   PARKIO_IOS_BUNDLE_ID        iOS bundle id (default: the mobile app's)
 *
 * A value that is not set leaves its file out, so nginx answers 404 for the path and nothing can be
 * verified: the app's claim stays unverified, as it is without the file. A malformed value stops the
 * build instead of publishing a claim that verifies nothing. The files are static JSON beside the
 * bundle and add nothing to it.
 *
 * Usage: node scripts/render-app-links.mjs --out <dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_APP_ID = 'dev.parkio.mobilev2';

/** The pages the app can show: e-mail verification, password reset and one spot (the app claims the same). */
export const APP_LINK_PATHS = ['/verify-email', '/reset-password', '/spots/*'];

const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;
const TEAM_ID = /^[A-Z0-9]{10}$/;
const ANDROID_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const IOS_BUNDLE_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

function given(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Returns the files to write, by name. Throws for a malformed value.
 * @param {{ androidCertSha256?: string, appleTeamId?: string, androidPackage?: string, iosBundleId?: string }} input
 */
export function renderAppLinks(input) {
  const files = {};
  const fingerprints = given(input.androidCertSha256);
  if (fingerprints) {
    const list = fingerprints.split(',').map((value) => value.trim().toUpperCase());
    for (const value of list) {
      if (!FINGERPRINT.test(value)) {
        throw new Error('PARKIO_ANDROID_CERT_SHA256 must be SHA-256 fingerprints written as 32 colon-separated hex bytes');
      }
    }
    const packageName = given(input.androidPackage) ?? DEFAULT_APP_ID;
    if (!ANDROID_PACKAGE.test(packageName)) {
      throw new Error(`PARKIO_ANDROID_PACKAGE '${packageName}' is not an Android application id`);
    }
    files['assetlinks.json'] = `${JSON.stringify(
      [
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: { namespace: 'android_app', package_name: packageName, sha256_cert_fingerprints: [...new Set(list)] },
        },
      ],
      null,
      2,
    )}\n`;
  }
  const teamId = given(input.appleTeamId);
  if (teamId) {
    if (!TEAM_ID.test(teamId)) {
      throw new Error('PARKIO_APPLE_TEAM_ID must be the 10-character Apple Developer team id (A-Z, 0-9)');
    }
    const bundleId = given(input.iosBundleId) ?? DEFAULT_APP_ID;
    if (!IOS_BUNDLE_ID.test(bundleId)) {
      throw new Error(`PARKIO_IOS_BUNDLE_ID '${bundleId}' is not an iOS bundle id`);
    }
    files['apple-app-site-association'] = `${JSON.stringify(
      {
        applinks: {
          details: [{ appIDs: [`${teamId}.${bundleId}`], components: APP_LINK_PATHS.map((path) => ({ '/': path })) }],
        },
      },
      null,
      2,
    )}\n`;
  }
  return files;
}

function main(argv) {
  const outIndex = argv.indexOf('--out');
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!out) {
    console.error('usage: render-app-links.mjs --out <dir>');
    return 2;
  }
  let files;
  try {
    files = renderAppLinks({
      androidCertSha256: process.env.PARKIO_ANDROID_CERT_SHA256,
      appleTeamId: process.env.PARKIO_APPLE_TEAM_ID,
      androidPackage: process.env.PARKIO_ANDROID_PACKAGE,
      iosBundleId: process.env.PARKIO_IOS_BUNDLE_ID,
    });
  } catch (error) {
    console.error(`render-app-links: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const names = Object.keys(files);
  if (names.length > 0) {
    mkdirSync(out, { recursive: true });
    for (const name of names) writeFileSync(join(out, name), files[name]);
  }
  console.log(`render-app-links: ${names.length > 0 ? `wrote ${names.join(', ')}` : 'no identity values; no app link files (the paths answer 404)'}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2));
}
