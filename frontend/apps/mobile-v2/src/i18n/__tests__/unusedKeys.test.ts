import { execFileSync } from 'node:child_process';
import path from 'node:path';

const script = path.resolve(__dirname, '../../../scripts/list-unused-text-keys.mjs');

// A key listed here is in the catalogue, but no screen can show it: remove it from `tr` and `en`.
// If a screen does use it, spell the key, or at least its group (`status.${value}`), in the code.
it('has no text key that nothing uses', () => {
  const extra = [
    'status.MADE_UP', // built: `status.${status}`
    'assistant.titleFallback.community', // named by @parkio/geo
    'common.nobodyUsesThis',
    'common.nobodyUsesThisOne',
  ];
  const listed = execFileSync(process.execPath, [script, ...extra], { encoding: 'utf8' });
  expect(listed.split('\n').filter(Boolean)).toEqual([
    'common.nobodyUsesThis',
    'common.nobodyUsesThisOne',
  ]);
});
