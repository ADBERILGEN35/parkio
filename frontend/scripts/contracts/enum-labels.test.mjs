import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  DEFAULT_REPO_ROOT,
  LABELLED_ENUMS,
  checkEnumLabels,
  enumLabelProblems,
  localeFile,
  mirroredConstants,
} from './enum-labels.mjs';

async function withRepo(files, run) {
  const repoRoot = await mkdtemp(path.join(tmpdir(), 'parkio-enum-labels-'));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const file = path.join(repoRoot, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
    }
    return await run(repoRoot);
  } finally {
    await rm(repoRoot, { recursive: true, force: true });
  }
}

const DEMO = Object.freeze({
  name: 'DemoMetric',
  javaEnum: 'services/demo-service/src/main/java/com/parkio/demo/domain/DemoMetric.java',
  mirror: { file: 'frontend/packages/types/src/demo.ts', constant: 'DEMO_METRICS' },
  labels: { namespace: 'demo', key: 'metric', extraKeys: [] },
});

function demoRepo({ javaConstants, mirror, tr, en }) {
  return {
    [DEMO.javaEnum]: `package com.parkio.demo.domain;\n\npublic enum DemoMetric {\n    ${javaConstants.join(',\n    ')};\n}\n`,
    [DEMO.mirror.file]: `export const DEMO_METRICS = [\n${mirror.map((entry) => `  '${entry}',`).join('\n')}\n] as const;\n`,
    [localeFile('tr', 'demo')]: { title: 'Demo', metric: tr },
    [localeFile('en', 'demo')]: { title: 'Demo', metric: en },
  };
}

test('every labelled enum constant has a tr and an en web label and is in its TypeScript mirror', async () => {
  const result = await checkEnumLabels({ repoRoot: DEFAULT_REPO_ROOT });

  assert.deepEqual(result.problems, []);
  assert.equal(result.enumCount, LABELLED_ENUMS.length);
  // The six ParkingSession metrics and the two erasure statuses (#809) are read from the Java enums.
  assert.ok(result.constantCount >= 31, `read only ${result.constantCount} constants`);
  // CT-1: the audit page showed a new action as its raw constant.
  assert.ok(LABELLED_ENUMS.some(({ name }) => name === 'AdminAuditAction'));
});

test('reads labels that lie deeper in a locale file', async () => {
  const nested = { ...DEMO, labels: { ...DEMO.labels, key: 'log.metric' } };
  await withRepo(
    {
      ...demoRepo({ javaConstants: ['SPOT_CREATED'], mirror: ['SPOT_CREATED'], tr: {}, en: {} }),
      [localeFile('tr', 'demo')]: { log: { metric: { SPOT_CREATED: 'Park yeri oluşturuldu' } } },
      [localeFile('en', 'demo')]: { log: {} },
    },
    async (repoRoot) => {
      const { problems } = await checkEnumLabels({ repoRoot, enums: [nested] });

      assert.deepEqual(problems, ['DemoMetric: the en locale has no label object']);
    },
  );
});

test('fails when a backend enum gains a constant that has no tr or en label', async () => {
  await withRepo(
    demoRepo({
      javaConstants: ['SPOT_CREATED', 'SESSION_STARTED'],
      mirror: ['SPOT_CREATED', 'SESSION_STARTED'],
      tr: { SPOT_CREATED: 'Park yeri oluşturuldu' },
      en: { SPOT_CREATED: 'Spot created', SESSION_STARTED: 'Session started' },
    }),
    async (repoRoot) => {
      const result = await checkEnumLabels({ repoRoot, enums: [DEMO] });

      assert.deepEqual(result.problems, ['DemoMetric.SESSION_STARTED: no tr label']);
      assert.deepEqual(result.failedEnums, [DEMO]);
      assert.equal(result.constantCount, 2);
    },
  );
});

test('fails when a backend enum gains a constant that the TypeScript mirror lacks', async () => {
  await withRepo(
    demoRepo({
      javaConstants: ['SPOT_CREATED', 'SESSION_STARTED'],
      mirror: ['SPOT_CREATED'],
      tr: { SPOT_CREATED: 'Park yeri oluşturuldu', SESSION_STARTED: 'Oturum başladı' },
      en: { SPOT_CREATED: 'Spot created', SESSION_STARTED: 'Session started' },
    }),
    async (repoRoot) => {
      const { problems } = await checkEnumLabels({ repoRoot, enums: [DEMO] });

      assert.deepEqual(problems, ['DemoMetric.SESSION_STARTED: missing from the TypeScript mirror']);
    },
  );
});

test('reports empty labels, labels and mirror entries for no constant, and a missing label object', () => {
  assert.deepEqual(
    enumLabelProblems({
      name: 'DemoStatus',
      constants: ['ACTIVE', 'ERASED'],
      mirror: ['ACTIVE', 'ERASED', 'RETIRED'],
      labels: {
        tr: { ACTIVE: 'Aktif', ERASED: ' ', RETIRED: 'Emekli', all: 'Tüm durumlar' },
        en: undefined,
      },
      extraKeys: ['all'],
    }),
    [
      'DemoStatus.RETIRED: in the TypeScript mirror, but not in the enum',
      'DemoStatus.ERASED: no tr label',
      'DemoStatus.RETIRED: a tr label for no constant',
      'DemoStatus: the en locale has no label object',
    ],
  );
});

test('reads a TypeScript mirror with comments and a trailing comma, and refuses anything else', () => {
  const source = `/** Mirrors \`DemoMetric\`. */
export const DEMO_METRICS = [
  'SPOT_CREATED', // the spot funnel
  /* a session */ "SESSION_STARTED",
] as const;
`;
  assert.deepEqual(mirroredConstants(source, 'DEMO_METRICS'), ['SPOT_CREATED', 'SESSION_STARTED']);
  assert.throws(() => mirroredConstants(source, 'OTHER_METRICS'), /cannot find the list OTHER_METRICS/);
  assert.throws(
    () => mirroredConstants("export const DEMO_METRICS = ['SPOT_CREATED', ...MORE] as const;", 'DEMO_METRICS'),
    /cannot read the entry \.\.\.MORE/,
  );
});
