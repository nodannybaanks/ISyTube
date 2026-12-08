import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

test('thumbnail crop survives yt-dlp shell splitting and produces a square image', () => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const literal = server.match(/'--ppa', (.+),/)[1];
  const ppa = vm.runInNewContext(literal);
  // yt-dlp splits postprocessor arguments with shlex.split before calling ffmpeg.
  const args = JSON.parse(execFileSync('python3', ['-c', 'import shlex,json,sys; print(json.dumps(shlex.split(sys.argv[1])))', ppa.split('ffmpeg_o:')[1]], { encoding: 'utf8' }));
  const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180', ...args, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-threads', '1', '-']);
  assert.equal(png.readUInt32BE(16), 180);
  assert.equal(png.readUInt32BE(20), 180);
});
