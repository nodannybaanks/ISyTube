import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldEnableWarp,
  parseCloudflareTrace,
  buildWireproxyConfig,
} from './warp-proxy.mjs';

test('enables WARP automatically on Render unless disabled or YTDLP_PROXY is set', () => {
  assert.equal(shouldEnableWarp({ RENDER: 'true' }), true);
  assert.equal(shouldEnableWarp({ RENDER: 'true', WARP_ENABLED: '0' }), false);
  assert.equal(shouldEnableWarp({ RENDER: 'true', YTDLP_PROXY: 'http://user:pass@proxy:8080' }), false);
  assert.equal(shouldEnableWarp({}), false);
  assert.equal(shouldEnableWarp({ WARP_ENABLED: '1' }), true);
});

test('parses Cloudflare trace without leaking IP address', () => {
  const trace = parseCloudflareTrace('fl=123f\nip=2a09:bac5:1::1\ncolo=PDX\nwarp=on\n');
  assert.deepEqual(trace, { warp: true, colo: 'PDX' });
  assert.equal('ip' in trace, false);
  assert.deepEqual(parseCloudflareTrace('warp=off\ncolo=MEX\n'), { warp: false, colo: 'MEX' });
});

test('builds idempotent wireproxy config and rewrites endpoint port cleanly', () => {
  const base = [
    '[Interface]',
    'PrivateKey = testkey',
    '[Peer]',
    'PublicKey = pubkey',
    'Endpoint = engage.cloudflareclient.com:2408',
  ].join('\n');

  const first = buildWireproxyConfig(base, '127.0.0.1:10889', 500);
  assert.match(first, /Endpoint = engage\.cloudflareclient\.com:500/);
  assert.match(first, /\[http\]\nBindAddress = 127\.0\.0\.1:10889/);

  const second = buildWireproxyConfig(first, '127.0.0.1:10889', 4500);
  assert.match(second, /Endpoint = engage\.cloudflareclient\.com:4500/);
  assert.equal((second.match(/\[http\]/g) || []).length, 1);
});
