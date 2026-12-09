import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { evaluateBackendScope, normalizeRepositoryPath } from './guardrail-lib.mjs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDirectory = path.dirname(scriptPath);
const repositoryRoot = path.resolve(scriptDirectory, '../../..');

function runGit(argumentsList) {
  return execFileSync('git', argumentsList, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split(/\r?\n/)
    .map((entry) => normalizeRepositoryPath(entry.trim()))
    .filter(Boolean);
}

// --no-renames: a moved file counts at both its old and its new path.
export function collectChangedFiles(baseReference) {
  if (baseReference) {
    return runGit([
      'diff',
      '--name-only',
      '--no-renames',
      '--diff-filter=ACMRD',
      `${baseReference}...HEAD`,
      '--',
    ]);
  }

  return [
    ...runGit(['diff', '--name-only', '--no-renames', '--diff-filter=ACMRD', '--']),
    ...runGit(['diff', '--cached', '--name-only', '--no-renames', '--diff-filter=ACMRD', '--']),
    ...runGit(['ls-files', '--others', '--exclude-standard']),
  ];
}

/**
 * Applies the guard to a change set and reports through `log`/`error`; returns the exit code. The
 * same rule holds with `--base` (CI) and without it (the working tree).
 */
export function checkBackendScope(
  changedFiles,
  baseReference,
  { log = console.log, error = console.error } = {},
) {
  const comparison = baseReference ? `against ${baseReference}...HEAD` : 'in the working tree';
  const { applies, backendChanges } = evaluateBackendScope(changedFiles);

  if (!applies) {
    log(
      `Backend-change detection not applicable ${comparison}: none of the ${changedFiles.length} changed ` +
        'file(s) starts Frontend CI other than as a release input.',
    );
    return 0;
  }

  if (backendChanges.length > 0) {
    error(`Backend-change detection failed. ${backendChanges.length} protected backend file(s) changed:`);
    for (const file of backendChanges.slice(0, 50)) {
      error(`- ${file}`);
    }
    if (backendChanges.length > 50) {
      error(`- ... ${backendChanges.length - 50} additional protected file(s)`);
    }
    return 1;
  }

  log(`Backend-change detection passed ${comparison} (${changedFiles.length} changed file(s) inspected).`);
  return 0;
}

function realPath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return undefined;
  }
}

// Run as a script when node was started on this file. A path that names this file but cannot be
// matched to it fails closed instead of exiting 0 without a verdict.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
const runAsScript = invokedPath !== undefined && path.basename(invokedPath) === path.basename(scriptPath);
if (runAsScript) {
  let verdict = false;
  process.on('exit', () => {
    if (!verdict) {
      console.error('Backend-change detection gave no verdict.');
      process.exitCode = process.exitCode || 1;
    }
  });

  if (realPath(invokedPath) !== realPath(scriptPath)) {
    console.error(`Backend-change detection cannot confirm that ${invokedPath} is ${scriptPath}.`);
    process.exitCode = 2;
  } else {
    const baseArgumentIndex = process.argv.indexOf('--base');
    const baseReference = baseArgumentIndex >= 0 ? process.argv[baseArgumentIndex + 1] : undefined;
    if (baseArgumentIndex >= 0 && !baseReference) {
      console.error('Missing git reference after --base.');
      process.exitCode = 2;
    } else {
      process.exitCode = checkBackendScope(collectChangedFiles(baseReference), baseReference);
      verdict = true;
    }
  }
}
