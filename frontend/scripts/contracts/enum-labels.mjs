import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enumConstants } from './error-catalogue.mjs';

/**
 * #809: the web shows some backend enums by name, through a label in its locales. Every constant of
 * such an enum needs a Turkish and an English label, and the TypeScript list that mirrors the enum
 * must name the same constants. A constant without a label showed "Bilinmiyor" on Admin › Analitik,
 * or the raw key `status.ERASED` on Admin › Kullanıcılar. Node built-ins only: backend CI runs this
 * without an install, so a backend change that adds a constant fails there too.
 *
 * Paths are relative to the repository root.
 */
export const LABELLED_ENUMS = Object.freeze([
  {
    name: 'AnalyticsMetricType',
    javaEnum:
      'services/analytics-service/src/main/java/com/parkio/analytics/domain/AnalyticsMetricType.java',
    mirror: { file: 'frontend/packages/types/src/analytics.ts', constant: 'ANALYTICS_METRIC_TYPES' },
    labels: { namespace: 'analytics', key: 'metricType', extraKeys: [] },
  },
  {
    name: 'AuthUserStatus',
    javaEnum: 'services/auth-service/src/main/java/com/parkio/auth/domain/AuthUserStatus.java',
    mirror: { file: 'frontend/packages/types/src/auth.ts', constant: 'AUTH_USER_STATUSES' },
    // `all` labels the status filter's "every status" option, which is not a status.
    labels: { namespace: 'admin', key: 'status', extraKeys: ['all'] },
  },
  {
    name: 'AdminAuditAction',
    javaEnum: 'services/auth-service/src/main/java/com/parkio/auth/domain/admin/AdminAuditAction.java',
    mirror: { file: 'frontend/packages/types/src/admin.ts', constant: 'ADMIN_AUDIT_ACTIONS' },
    labels: { namespace: 'admin', key: 'audit.actions', extraKeys: [] },
  },
]);

export const LOCALES = Object.freeze(['tr', 'en']);

const LOCALES_DIR = 'frontend/apps/web/src/i18n/locales';

/** The path of a web locale file, relative to the repository root. */
export function localeFile(locale, namespace) {
  return `${LOCALES_DIR}/${locale}/${namespace}.json`;
}

/**
 * The string entries of `export const NAME = [...] as const` in a TypeScript source, in order.
 * Throws when the constant is missing or holds anything but string literals, so that no entry is
 * skipped unseen.
 */
export function mirroredConstants(source, constant) {
  const declaration = new RegExp(String.raw`\bconst\s+${constant}\s*=\s*\[([^\]]*)\]`).exec(source);
  if (!declaration) throw new Error(`cannot find the list ${constant}`);
  const body = declaration[1].replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const entries = body
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  return entries.map((entry) => {
    const literal = /^(['"])([A-Z][A-Z0-9_]*)\1$/.exec(entry);
    if (!literal) throw new Error(`cannot read the entry ${entry} of ${constant}`);
    return literal[2];
  });
}

/**
 * Problems for one enum: a constant the mirror lacks or a mirror entry the enum lacks, and per
 * locale a constant without a non-empty label or a label for no constant. `labels` maps each locale
 * to the object under the enum's label key (undefined when the key is absent).
 */
export function enumLabelProblems({ name, constants, mirror, labels, extraKeys = [] }) {
  const problems = [];
  const known = new Set(constants);
  for (const constant of constants) {
    if (!mirror.includes(constant)) problems.push(`${name}.${constant}: missing from the TypeScript mirror`);
  }
  for (const entry of mirror) {
    if (!known.has(entry)) problems.push(`${name}.${entry}: in the TypeScript mirror, but not in the enum`);
  }
  for (const locale of LOCALES) {
    const table = labels[locale];
    if (!table || typeof table !== 'object' || Array.isArray(table)) {
      problems.push(`${name}: the ${locale} locale has no label object`);
      continue;
    }
    for (const constant of constants) {
      const label = table[constant];
      if (typeof label !== 'string' || label.trim() === '') {
        problems.push(`${name}.${constant}: no ${locale} label`);
      }
    }
    for (const key of Object.keys(table)) {
      if (!known.has(key) && !extraKeys.includes(key)) {
        problems.push(`${name}.${key}: a ${locale} label for no constant`);
      }
    }
  }
  return problems;
}

/** `key` may name a deeper object, as in `audit.actions`. */
async function readLabels(repoRoot, { namespace, key }) {
  const labels = {};
  for (const locale of LOCALES) {
    const catalogue = JSON.parse(await readFile(path.join(repoRoot, localeFile(locale, namespace)), 'utf8'));
    labels[locale] = key.split('.').reduce((section, part) => section?.[part], catalogue);
  }
  return labels;
}

/** Reads every enum, mirror and locale under `repoRoot` and compares them. */
export async function checkEnumLabels({ repoRoot, enums = LABELLED_ENUMS }) {
  const problems = [];
  const failedEnums = [];
  let constantCount = 0;
  for (const entry of enums) {
    let constants;
    let mirror;
    try {
      constants = enumConstants(await readFile(path.join(repoRoot, entry.javaEnum), 'utf8'));
      mirror = mirroredConstants(await readFile(path.join(repoRoot, entry.mirror.file), 'utf8'), entry.mirror.constant);
    } catch (error) {
      throw new Error(`${entry.name}: ${error.message}`, { cause: error });
    }
    if (constants.length === 0) throw new Error(`${entry.name}: no constants in ${entry.javaEnum}`);
    constantCount += constants.length;
    const found = enumLabelProblems({
      name: entry.name,
      constants,
      mirror,
      labels: await readLabels(repoRoot, entry.labels),
      extraKeys: entry.labels.extraKeys,
    });
    if (found.length) failedEnums.push(entry);
    problems.push(...found);
  }
  return { problems, failedEnums, constantCount, enumCount: enums.length };
}

export const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

async function runCli() {
  let result;
  try {
    result = await checkEnumLabels({ repoRoot: DEFAULT_REPO_ROOT });
  } catch (error) {
    console.error(`Enum label coverage could not read its sources: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  for (const problem of result.problems) console.error(problem);
  if (result.problems.length) {
    console.error('Add each constant to its mirror and give it a label in both locales, or remove what no constant uses:');
    for (const entry of result.failedEnums) {
      const locales = LOCALES.map((locale) => localeFile(locale, entry.labels.namespace)).join(' and ');
      console.error(`- ${entry.name}: ${entry.mirror.constant} in ${entry.mirror.file}; "${entry.labels.key}" in ${locales}.`);
    }
    process.exitCode = 1;
    return;
  }
  // The CI gate reads this line (.github/ci-gate-policy.json): keep the format in step.
  console.log(
    `Enum label coverage passed: ${result.constantCount} constants in ${result.enumCount} enums, each with a tr and an en label.`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runCli();
}
