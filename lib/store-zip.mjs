import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Buffer(buf, seed = 0) {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export async function crc32File(filePath) {
  return new Promise((resolve, reject) => {
    let crc = 0;
    const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    stream.on('data', (chunk) => {
      crc = crc32Buffer(chunk, crc);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(crc >>> 0));
  });
}

function toDosDateTime(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeEntrySegment(raw, fallback = 'ISyMusic') {
  const clean = String(raw || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return clean || fallback;
}

function buildLocalHeader(entry) {
  const header = Buffer.alloc(30 + entry.nameBuf.length);
  header.writeUInt32LE(0x04034b50, 0); // Local file header signature
  header.writeUInt16LE(20, 4);         // Version needed (2.0)
  header.writeUInt16LE(0x0800, 6);     // General purpose bit 11: UTF-8 filename
  header.writeUInt16LE(0, 8);          // Compression method: 0 (STORE)
  header.writeUInt16LE(entry.dosTime, 10);
  header.writeUInt16LE(entry.dosDate, 12);
  header.writeUInt32LE(entry.crc >>> 0, 14);
  header.writeUInt32LE(entry.size >>> 0, 18);
  header.writeUInt32LE(entry.size >>> 0, 22);
  header.writeUInt16LE(entry.nameBuf.length, 26);
  header.writeUInt16LE(0, 28);         // Extra field length
  entry.nameBuf.copy(header, 30);
  return header;
}

function buildCentralHeader(entry) {
  const header = Buffer.alloc(46 + entry.nameBuf.length);
  header.writeUInt32LE(0x02014b50, 0); // Central file header signature
  header.writeUInt16LE(0x0314, 4);     // Version made by: Unix (3), spec 2.0 (20)
  header.writeUInt16LE(20, 6);         // Version needed (2.0)
  header.writeUInt16LE(0x0800, 8);     // General purpose bit 11: UTF-8 filename
  header.writeUInt16LE(0, 10);         // Compression method: 0 (STORE)
  header.writeUInt16LE(entry.dosTime, 12);
  header.writeUInt16LE(entry.dosDate, 14);
  header.writeUInt32LE(entry.crc >>> 0, 16);
  header.writeUInt32LE(entry.size >>> 0, 20);
  header.writeUInt32LE(entry.size >>> 0, 24);
  header.writeUInt16LE(entry.nameBuf.length, 28);
  header.writeUInt16LE(0, 30);         // Extra field length
  header.writeUInt16LE(0, 32);         // File comment length
  header.writeUInt16LE(0, 34);         // Disk number start
  header.writeUInt16LE(0, 36);         // Internal file attributes
  const extAttrs = entry.isDir ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0;
  header.writeUInt32LE(extAttrs, 38);  // External file attributes
  header.writeUInt32LE(entry.offset >>> 0, 42);
  entry.nameBuf.copy(header, 46);
  return header;
}

function buildEocd(entryCount, cdSize, cdOffset) {
  const buf = Buffer.alloc(22);
  buf.writeUInt32LE(0x06054b50, 0);    // EOCD signature
  buf.writeUInt16LE(0, 4);             // Disk number
  buf.writeUInt16LE(0, 6);             // Start disk
  buf.writeUInt16LE(entryCount, 8);    // Entries on this disk
  buf.writeUInt16LE(entryCount, 10);   // Total entries
  buf.writeUInt32LE(cdSize >>> 0, 12);
  buf.writeUInt32LE(cdOffset >>> 0, 16);
  buf.writeUInt16LE(0, 20);            // Comment length
  return buf;
}

/**
 * Plans a streaming STORE ZIP (method 0, UTF-8 bit 11) with exact Content-Length.
 * @param {Array<{ name: string, fullPath: string }>} files
 * @param {{ folder?: string }} [options]
 */
export async function planStoreZip(files, options = {}) {
  const folder = options.folder ? sanitizeEntrySegment(options.folder, 'ISyMusic').slice(0, 64) : '';
  const entries = [];
  const usedNames = new Set();
  let offset = 0;

  if (folder) {
    const dirName = `${folder}/`;
    const nameBuf = Buffer.from(dirName, 'utf8');
    const { dosTime, dosDate } = toDosDateTime(new Date());
    const entry = {
      entryName: dirName,
      nameBuf,
      isDir: true,
      fullPath: null,
      size: 0,
      crc: 0,
      dosTime,
      dosDate,
      offset,
    };
    entries.push(entry);
    offset += 30 + nameBuf.length;
  }

  for (const f of files) {
    const stat = await fsp.stat(f.fullPath);
    if (!stat.isFile()) continue;
    const base = sanitizeEntrySegment(path.basename(f.name || f.fullPath), 'track.m4a');
    let uniqueBase = base;
    if (usedNames.has(uniqueBase.toLowerCase())) {
      const ext = path.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      let idx = 2;
      while (usedNames.has(`${stem} (${idx})${ext}`.toLowerCase())) idx += 1;
      uniqueBase = `${stem} (${idx})${ext}`;
    }
    usedNames.add(uniqueBase.toLowerCase());

    const entryName = folder ? `${folder}/${uniqueBase}` : uniqueBase;
    const nameBuf = Buffer.from(entryName, 'utf8');
    const crc = await crc32File(f.fullPath);
    const { dosTime, dosDate } = toDosDateTime(stat.mtime);

    const entry = {
      entryName,
      nameBuf,
      isDir: false,
      fullPath: f.fullPath,
      size: stat.size,
      crc,
      dosTime,
      dosDate,
      offset,
    };
    entries.push(entry);
    offset += 30 + nameBuf.length + stat.size;
  }

  const cdOffset = offset;
  let cdSize = 0;
  for (const entry of entries) {
    cdSize += 46 + entry.nameBuf.length;
  }
  const totalSize = cdOffset + cdSize + 22;

  return { folder, entries, cdOffset, cdSize, totalSize };
}

function writeChunk(writable, buf) {
  return new Promise((resolve, reject) => {
    if (writable.destroyed) return reject(new Error('stream destroyed'));
    const ok = writable.write(buf);
    if (ok) return resolve();
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('stream closed'));
    };
    const cleanup = () => {
      writable.off('drain', onDrain);
      writable.off('error', onError);
      writable.off('close', onClose);
    };
    writable.once('drain', onDrain);
    writable.once('error', onError);
    writable.once('close', onClose);
  });
}

function pipeFileInto(writable, filePath) {
  return new Promise((resolve, reject) => {
    const src = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    const onError = (err) => {
      src.destroy();
      reject(err);
    };
    src.on('error', onError);
    src.on('end', () => {
      writable.off('error', onError);
      resolve();
    });
    writable.once('error', onError);
    src.pipe(writable, { end: false });
  });
}

/**
 * Streams a planned STORE ZIP directly to any Writable (e.g. HTTP ServerResponse).
 * Zero temporary ZIP files on disk.
 */
export async function streamStoreZip(writable, plan) {
  for (const entry of plan.entries) {
    await writeChunk(writable, buildLocalHeader(entry));
    if (!entry.isDir && entry.fullPath && entry.size > 0) {
      await pipeFileInto(writable, entry.fullPath);
    }
  }
  for (const entry of plan.entries) {
    await writeChunk(writable, buildCentralHeader(entry));
  }
  await writeChunk(writable, buildEocd(plan.entries.length, plan.cdSize, plan.cdOffset));
  writable.end();
}
