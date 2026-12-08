import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  pickBestThumbnailUrl,
  canUseFastDirectDownload,
  buildSinglePassMuxArgs,
} from './fast-batch.mjs';

test('picks highest-resolution thumbnail and prefers jpg on resolution ties', () => {
  const url = pickBestThumbnailUrl({
    thumbnail: 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
    thumbnails: [
      { url: 'https://i.ytimg.com/vi/abc/default.jpg', width: 120, height: 90 },
      { url: 'https://i.ytimg.com/vi_webp/abc/maxresdefault.webp', width: 1280, height: 720 },
      { url: 'https://i.ytimg.com/vi/abc/maxresdefault.jpg', width: 1280, height: 720 },
    ],
  });
  assert.equal(url, 'https://i.ytimg.com/vi/abc/maxresdefault.jpg');
});

test('allows fast direct download only for sized https direct streams (not HLS)', () => {
  assert.equal(canUseFastDirectDownload({
    url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=140',
    protocol: 'https',
    filesize: 4500000,
  }), true);
  assert.equal(canUseFastDirectDownload({
    url: 'https://manifest.googlevideo.com/api/manifest/hls_playlist/index.m3u8',
    protocol: 'm3u8_native',
    filesize: 4500000,
  }), false);
  assert.equal(canUseFastDirectDownload({
    url: 'https://rr1---sn.googlevideo.com/videoplayback?itag=140',
    protocol: 'https',
  }), false);
});

test('single-pass FFmpeg muxes audio, 1:1 cropped cover, and clean ISyMusic MP4 tags', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isytube-mux-'));
  try {
    const rawAudio = path.join(dir, 'raw.m4a');
    const rawThumb = path.join(dir, 'thumb.png');
    const outM4a = path.join(dir, 'final.m4a');

    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:a', 'aac', '-b:a', '128k', rawAudio,
    ]);
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:s=320x180',
      '-frames:v', '1', rawThumb,
    ]);

    const muxArgs = buildSinglePassMuxArgs({
      audioPath: rawAudio,
      thumbPath: rawThumb,
      outputPath: outM4a,
      ext: 'm4a',
      meta: { title: 'Rome', artist: 'Phoenix', album: 'Wolfgang Amadeus Phoenix' },
    });
    execFileSync('ffmpeg', muxArgs);

    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format_tags=title,artist,album,album_artist:stream=codec_name,codec_type,width,height',
      '-of', 'json',
      outM4a,
    ], { encoding: 'utf8' }));

    assert.equal(probe.streams.find((s) => s.codec_type === 'audio')?.codec_name, 'aac');
    const cover = probe.streams.find((s) => s.codec_type === 'video');
    assert.equal(cover?.codec_name, 'mjpeg');
    assert.equal(cover?.width, 180);
    assert.equal(cover?.height, 180);
    assert.equal(probe.format.tags.title, 'Rome');
    assert.equal(probe.format.tags.artist, 'Phoenix');
    assert.equal(probe.format.tags.album, 'Wolfgang Amadeus Phoenix');
    assert.equal(probe.format.tags.album_artist, 'Phoenix');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
