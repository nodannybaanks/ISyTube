import test from 'node:test';
import assert from 'node:assert/strict';
import { ytdlpBaseArgs, buildExtractionAttempts, formatYtDlpError } from './ytdlp-options.mjs';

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
test('passes explicit proxy and cookies via options object', () => {
  const args = ytdlpBaseArgs({ proxy: 'http://127.0.0.1:10889', cookiesFile: '/private/cookies.txt' });
  assert.equal(args[args.indexOf('--proxy') + 1], 'http://127.0.0.1:10889');
  assert.equal(args[args.indexOf('--cookies') + 1], '/private/cookies.txt');
});
test('supports lightweight --no-js-runtimes fast path', () => {
  const args = ytdlpBaseArgs({ proxy: 'http://127.0.0.1:10889', jsRuntime: 'none' });
  assert.ok(args.includes('--no-js-runtimes'));
  assert.ok(!args.includes('--js-runtimes'));
  assert.equal(args[args.indexOf('--proxy') + 1], 'http://127.0.0.1:10889');
});
test('tries lightweight proxy fast-path, then proxy+cookies-ejs, then proxy-ejs, and promotes preferredLabel', () => {
  assert.deepEqual(
    buildExtractionAttempts({ proxy: 'http://127.0.0.1:10889', cookiesFile: '/private/cookies.txt' }),
    [
      { proxy: 'http://127.0.0.1:10889', cookiesFile: '', jsRuntime: 'none', label: 'proxy-fast' },
      { proxy: 'http://127.0.0.1:10889', cookiesFile: '/private/cookies.txt', jsRuntime: 'node', label: 'proxy+cookies-ejs' },
      { proxy: 'http://127.0.0.1:10889', cookiesFile: '', jsRuntime: 'node', label: 'proxy-ejs' },
    ],
  );
  const promoted = buildExtractionAttempts({
    proxy: 'http://127.0.0.1:10889',
    cookiesFile: '/private/cookies.txt',
    preferredLabel: 'proxy+cookies-ejs',
  });
  assert.equal(promoted[0].label, 'proxy+cookies-ejs');
  assert.deepEqual(
    buildExtractionAttempts({ proxy: 'http://127.0.0.1:10889', cookiesFile: '' }),
    [
      { proxy: 'http://127.0.0.1:10889', cookiesFile: '', jsRuntime: 'none', label: 'proxy-fast' },
      { proxy: 'http://127.0.0.1:10889', cookiesFile: '', jsRuntime: 'node', label: 'proxy-ejs' },
    ],
  );
  assert.deepEqual(
    buildExtractionAttempts({ proxy: '', cookiesFile: '/private/cookies.txt' }),
    [
      { proxy: '', cookiesFile: '/private/cookies.txt', jsRuntime: 'none', label: 'direct+cookies-fast' },
      { proxy: '', cookiesFile: '/private/cookies.txt', jsRuntime: 'node', label: 'direct+cookies-ejs' },
    ],
  );
});
test('explains server extraction failures instead of upstream bug-report boilerplate', () => {
  const msg = formatYtDlpError('ERROR: [youtube] abc: Failed to extract any player response; please report this issue on github', 1);
  assert.match(msg, /servidor/i);
  assert.ok(!msg.includes('please report'));
  assert.match(formatYtDlpError('ERROR: Sign in to confirm you are not a bot', 1), /anti-bot/i);
  assert.equal(formatYtDlpError('ERROR: Video unavailable', 1), 'Video unavailable');
});
