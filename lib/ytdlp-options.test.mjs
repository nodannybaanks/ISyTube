import test from 'node:test';
import assert from 'node:assert/strict';
import { ytdlpBaseArgs, formatYtDlpError } from './ytdlp-options.mjs';

test('uses automatic YouTube clients and Node challenge solver', () => {
  const args = ytdlpBaseArgs();
  assert.ok(args.includes('node'));
  assert.ok(args.includes('ejs:github'));
  assert.ok(!args.includes('--extractor-args'));
  assert.ok(args.includes('--socket-timeout'));
});
test('keeps explicit cookie authentication without changing clients', () => {
  const args = ytdlpBaseArgs('/private/cookies.txt');
  assert.equal(args[args.indexOf('--cookies') + 1], '/private/cookies.txt');
  assert.ok(!args.includes('--extractor-args'));
});
test('explains server extraction failures instead of upstream bug-report boilerplate', () => {
  const msg = formatYtDlpError('ERROR: [youtube] abc: Failed to extract any player response; please report this issue on github', 1);
  assert.match(msg, /servidor/i);
  assert.ok(!msg.includes('please report'));
  assert.match(formatYtDlpError('ERROR: Sign in to confirm you are not a bot', 1), /anti-bot/i);
  assert.equal(formatYtDlpError('ERROR: Video unavailable', 1), 'Video unavailable');
});
