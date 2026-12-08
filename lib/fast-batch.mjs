import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { buildFfmpegMetadataArgs } from './track-meta.mjs';

const RANGE_CHUNK_BYTES = 1024 * 1024; // 1 MiB chunks avoid YouTube's single-GET throttle.

export function pickBestThumbnailUrl(info) {
  const list = Array.isArray(info?.thumbnails) ? info.thumbnails : [];
  let bestUrl = '';
  let bestScore = -1;

  for (const t of list) {
    const u = String(t?.url || '').trim();
    if (!/^https?:\/\//i.test(u)) continue;
    const w = Number(t?.width) || 0;
    const h = Number(t?.height) || 0;
    const area = w * h;
    // Prefer high-res standard covers (up to 1920x1080), slightly favoring JPG over WebP on ties.
    const isJpg = /\.(jpe?g)(\?|$)/i.test(u) ? 1 : 0;
    const score = area > 0 ? area * 10 + isJpg : (Number(t?.preference) || 0) + 100;
    if (score > bestScore) {
      bestScore = score;
      bestUrl = u;
    }
  }

  if (bestUrl) return bestUrl;
  const fallback = String(info?.thumbnail || '').trim();
  return /^https?:\/\//i.test(fallback) ? fallback : '';
}

export function canUseFastDirectDownload(info) {
  if (!info || typeof info !== 'object') return false;
  const url = String(info.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return false;
  const proto = String(info.protocol || '').toLowerCase();
  if (proto && proto !== 'https' && proto !== 'http') return false;
  if (/\.m3u8(\?|$)/i.test(url)) return false;
  const size = Number(info.filesize || 0);
  return Number.isFinite(size) && size > 0;
}

export function buildSinglePassMuxArgs({ audioPath, thumbPath = '', outputPath, ext = 'm4a', meta = {} }) {
  const isM4a = /^(m4a|mp4|aac)$/i.test(String(ext || ''));
  const args = ['-y', '-v', 'error', '-threads', '1', '-i', audioPath];

  if (thumbPath) {
    args.push(
      '-i', thumbPath,
      '-map', '0:a:0',
      '-map', '1:v:0',
      ...(isM4a ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
      '-c:v', 'mjpeg',
      '-q:v', '3',
      '-vf', "crop='min(iw,ih)':'min(iw,ih)'",
      '-disposition:v:0', 'attached_pic',
    );
  } else {
    args.push(
      '-map', '0:a:0',
      ...(isM4a ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
    );
  }

  args.push(
    '-map_metadata', '-1',
    ...buildFfmpegMetadataArgs(meta),
    '-movflags', '+faststart',
    outputPath,
  );
  return args;
}

function spawnBuffer(bin, args, { timeoutMs = 25000, onChild } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (onChild) onChild(child);
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`${bin} timeout`));
    }, timeoutMs);

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

export async function downloadFileWithCurl({
  curlBin,
  url,
  headers = {},
  proxy = '',
  outPath,
  timeoutMs = 20000,
  onChild,
}) {
  const args = ['-fsSL', '--max-time', String(Math.ceil(timeoutMs / 1000))];
  if (proxy) args.push('--proxy', proxy);
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined && v !== null) args.push('-H', `${k}: ${v}`);
  }
  args.push('-o', outPath, url);
  const { code } = await spawnBuffer(curlBin, args, { timeoutMs: timeoutMs + 5000, onChild });
  if (code !== 0) return false;
  try {
    return fs.statSync(outPath).size > 0;
  } catch {
    return false;
  }
}

export async function downloadRangedWithCurl({
  curlBin,
  url,
  headers = {},
  proxy = '',
  outPath,
  filesize,
  onProgress,
  isCancelled = () => false,
  onChild,
}) {
  const total = Number(filesize) || 0;
  if (total <= 0) {
    throw new Error('Tamaño de audio desconocido para descarga por rangos');
  }

  const baseArgs = ['-fsSL', '--max-time', '20'];
  if (proxy) baseArgs.push('--proxy', proxy);
  for (const [k, v] of Object.entries(headers || {})) {
    if (v !== undefined && v !== null) baseArgs.push('-H', `${k}: ${v}`);
  }

  const fh = await fsp.open(outPath, 'w');
  let written = 0;
  try {
    while (written < total) {
      if (isCancelled()) throw new Error('Cancelado');
      const end = Math.min(total - 1, written + RANGE_CHUNK_BYTES - 1);
      const sep = url.includes('?') ? '&' : '?';
      const rangedUrl = `${url}${sep}range=${written}-${end}`;

      let chunk = null;
      let lastCode = 1;
      for (let retry = 0; retry < 2; retry++) {
        if (isCancelled()) throw new Error('Cancelado');
        const res = await spawnBuffer(curlBin, [...baseArgs, rangedUrl], { timeoutMs: 25000, onChild });
        lastCode = res.code;
        if (res.code === 0 && res.stdout.length > 0) {
          chunk = res.stdout;
          break;
        }
      }
      if (!chunk) {
        throw new Error(`Descarga ranged falló (curl ${lastCode})`);
      }
      await fh.write(chunk);
      written += chunk.length;
      if (onProgress) {
        const pct = Math.min(90, Math.max(5, (written / total) * 90));
        onProgress(pct);
      }
    }
  } finally {
    await fh.close().catch(() => {});
  }

  const stat = await fsp.stat(outPath).catch(() => null);
  if (!stat || stat.size < Math.min(total, 1024)) {
    throw new Error('Archivo de audio incompleto');
  }
  return stat.size;
}

export function resolveBatchStreaming({
  ytdlpBin,
  baseArgs,
  tracks,
  onTrackInfo,
  isCancelled = () => false,
  onChild,
}) {
  return new Promise((resolve) => {
    const urls = tracks.map((t) => t.url);
    const args = [
      ...baseArgs,
      '-f', 'bestaudio[ext=m4a]/bestaudio/best',
      '--no-playlist',
      '--ignore-errors',
      '--no-warnings',
      '-j',
      '--',
      ...urls,
    ];

    const child = spawn(ytdlpBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    if (onChild) onChild(child);

    let carry = '';
    let stderrBuf = '';
    let resolvedCount = 0;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== '{') return;
      try {
        const info = JSON.parse(trimmed);
        if (info && typeof info === 'object') {
          resolvedCount++;
          onTrackInfo(info);
        }
      } catch {}
    };

    child.stdout.on('data', (chunk) => {
      if (isCancelled()) return;
      carry += chunk.toString('utf8');
      const lines = carry.split(/\r?\n/);
      carry = lines.pop() || '';
      for (const l of lines) handleLine(l);
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('error', () => {
      resolve({ code: 1, resolvedCount, stderr: stderrBuf });
    });

    child.on('close', (code) => {
      if (carry.trim() && !isCancelled()) handleLine(carry);
      resolve({ code, resolvedCount, stderr: stderrBuf });
    });
  });
}
