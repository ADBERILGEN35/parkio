import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  evaluateBackendScope,
  isBackendProtectedPath,
  normalizeRepositoryPath,
} from './guardrail-lib.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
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

export function collectChangedFiles(baseReference) {
  if (baseReference) {
    return runGit(['diff', '--name-only', '--diff-filter=ACMRD', `${baseReference}...HEAD`, '--']);
  }

  return [
    ...runGit(['diff', '--name-only', '--diff-filter=ACMRD', '--']),
    ...runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMRD', '--']),
    ...runGit(['ls-files', '--others', '--exclude-standard']),
  ];
}

export function findBackendChanges(filePaths) {
  return [...new Set(filePaths.filter(isBackendProtectedPath))].sort();
}

/**
 * Applies the guard to a change set and reports through `log`/`error`; returns the exit code. The
 * same rule holds with `--base` (CI) and without it (the working tree).
 */
export function checkBackendScope(changedFiles, baseReference, { log = console.log, error = console.error } = {}) {
  const comparison = baseReference ? `against ${baseReference}...HEAD` : 'in the working tree';
  const { applies, backendChanges } = evaluateBackendScope(changedFiles);

  if (!applies) {
    log(
      `Backend-change detection not applicable ${comparison}: none of the ${changedFiles.length} changed ` +
        'file(s) is frontend-owned (frontend/, web/marketing/).',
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

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  const baseArgumentIndex = process.argv.indexOf('--base');
  const baseReference = baseArgumentIndex >= 0 ? process.argv[baseArgumentIndex + 1] : undefined;
  if (baseArgumentIndex >= 0 && !baseReference) {
    console.error('Missing git reference after --base.');
    process.exitCode = 2;
  } else {
    process.exitCode = checkBackendScope(collectChangedFiles(baseReference), baseReference);
  }
}
