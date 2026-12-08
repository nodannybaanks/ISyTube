import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { planStoreZip, streamStoreZip } from './store-zip.mjs';

test('streams valid UTF-8 STORE ZIP with folder structure and exact byte length', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'isytube-zip-test-'));
  try {
    const f1 = path.join(tmpDir, 'Caifanes - La Célula Que Explota.m4a');
    const f2 = path.join(tmpDir, '03. Lasser & Cráneo - Bahía.m4a');
    const data1 = Buffer.from('FAKE-M4A-DATA-1-' + 'A'.repeat(4096));
    const data2 = Buffer.from('FAKE-M4A-DATA-2-' + 'B'.repeat(2048));
    await fsp.writeFile(f1, data1);
    await fsp.writeFile(f2, data2);

    const plan = await planStoreZip(
      [
        { name: path.basename(f1), fullPath: f1 },
        { name: path.basename(f2), fullPath: f2 },
      ],
      { folder: 'Música Chida' },
    );

    const zipOut = path.join(tmpDir, 'out.zip');
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(zipOut);
      ws.on('finish', resolve);
      ws.on('error', reject);
      streamStoreZip(ws, plan).catch(reject);
    });

    const stat = await fsp.stat(zipOut);
    assert.equal(stat.size, plan.totalSize, 'actual ZIP size must match planned Content-Length exactly');

    // Verify with Python zipfile (checks CRC32, UTF-8 bit 11 flag, and exact file bytes)
    const pyCheck = execFileSync(
      'python3',
      [
        '-c',
        `
import zipfile, json, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    bad = z.testzip()
    assert bad is None, f"CRC mismatch: {bad}"
    items = []
    for info in z.infolist():
        items.append({
            "filename": info.filename,
            "flag_utf8": bool(info.flag_bits & 0x800),
            "size": info.file_size,
            "data_len": len(z.read(info.filename)),
        })
    print(json.dumps(items, ensure_ascii=False))
        `,
        zipOut,
      ],
      { encoding: 'utf8' },
    );

    const parsed = JSON.parse(pyCheck);
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0].filename, 'Música Chida/');
    assert.equal(parsed[0].flag_utf8, true);
    assert.equal(parsed[1].filename, 'Música Chida/Caifanes - La Célula Que Explota.m4a');
    assert.equal(parsed[1].flag_utf8, true);
    assert.equal(parsed[1].size, data1.length);
    assert.equal(parsed[1].data_len, data1.length);
    assert.equal(parsed[2].filename, 'Música Chida/03. Lasser & Cráneo - Bahía.m4a');
    assert.equal(parsed[2].flag_utf8, true);
    assert.equal(parsed[2].size, data2.length);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('deduplicates colliding track filenames inside the same ZIP', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'isytube-zip-dup-'));
  try {
    const f1 = path.join(tmpDir, 'a.m4a');
    const f2 = path.join(tmpDir, 'b.m4a');
    await fsp.writeFile(f1, 'one');
    await fsp.writeFile(f2, 'two');

    const plan = await planStoreZip(
      [
        { name: 'Song.m4a', fullPath: f1 },
        { name: 'Song.m4a', fullPath: f2 },
      ],
      { folder: 'ISyMusic' },
    );

    assert.deepEqual(
      plan.entries.map((e) => e.entryName),
      ['ISyMusic/', 'ISyMusic/Song.m4a', 'ISyMusic/Song (2).m4a'],
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
