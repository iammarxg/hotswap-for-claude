import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { SimpleZip } from '../extension/export/zip.js';

// Reads the archive the way an unpacker does: from the directory at its end.
function open(buffer) {
  const end = buffer.length - 22, count = buffer.readUInt16LE(end + 10), files = new Map();
  let at = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    const [method, packed, size, name, offset] = [buffer.readUInt16LE(at + 10), buffer.readUInt32LE(at + 20), buffer.readUInt32LE(at + 24), buffer.readUInt16LE(at + 28), buffer.readUInt32LE(at + 42)];
    const path = buffer.subarray(at + 46, at + 46 + name).toString('utf8'), start = offset + 30 + buffer.readUInt16LE(offset + 26), body = buffer.subarray(start, start + packed);
    const data = method ? inflateRawSync(body) : body;
    assert.equal(data.length, size);
    files.set(path, { data, method });
    at += 46 + name;
  }
  return files;
}

test('contents come back exactly, compressed only where it helps', async () => {
  const zip = new SimpleZip(), text = 'exact\n\ntext ملف '.repeat(400), noise = crypto.getRandomValues(new Uint8Array(20000));
  await zip.add('attachments/ملف.bin', new Blob([Uint8Array.of(0, 1, 255)]));
  await zip.add('transcript.md', text);
  await zip.add('noise.bin', new Blob([noise]));
  await zip.add('photo.png', 'x'.repeat(5000));
  await zip.add('empty.txt', '');
  const blob = zip.toBlob(), files = open(Buffer.from(await blob.arrayBuffer()));
  assert.equal(files.get('transcript.md').data.toString('utf8'), text);
  assert.deepEqual([...files.get('attachments/ملف.bin').data], [0, 1, 255]);
  assert.deepEqual(files.get('noise.bin').data, Buffer.from(noise));
  assert.deepEqual([...files].map(([path, file]) => [path, file.method]), [['attachments/ملف.bin', 0], ['transcript.md', 8], ['noise.bin', 0], ['photo.png', 0], ['empty.txt', 0]]);
  assert.ok(blob.size < 30000);
});

test('another unpacker accepts the archive and its checksums', async () => {
  const zip = new SimpleZip(), folder = await mkdtemp(join(tmpdir(), 'hotswap-zip-'));
  try {
    await zip.add('transcript.md', 'hello '.repeat(1000));
    await zip.add('attachments/001-ملف.txt', 'one');
    await writeFile(join(folder, 'a.zip'), Buffer.from(await zip.toBlob().arrayBuffer()));
    const out = execFileSync('python', ['-c', 'import sys,zipfile,json;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(json.dumps(z.namelist()))', join(folder, 'a.zip')], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(out), ['transcript.md', 'attachments/001-ملف.txt']);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('unsafe, repeated and oversized entries are refused; space for the report stays free', async () => {
  const zip = new SimpleZip();
  await zip.add('transcript.md', 'x');
  for (const path of ['../escape', '/root', 'a//b', 'a\\b', '', 'a/./b', 'a\u0000']) await assert.rejects(zip.add(path, 'bad'), /Invalid/, path);
  await assert.rejects(zip.add('transcript.md', 'again'), /Duplicate/);
  assert.throws(() => zip.validateEntry('huge', 0x100000000), /capacity/);
  const few = new SimpleZip({ reservedEntries: 65534 });
  await few.add('one', '1');
  await assert.rejects(few.add('two', '2'), /capacity/i);
  few.releaseReservedSpace();
  await few.add('export-report.json', '{}');
  const full = new SimpleZip({ reservedBytes: 1024 });
  full.used = 0xffffffff - 1000;
  assert.throws(() => full.validateEntry('attachment', 0), /capacity/i);
  assert.throws(() => new SimpleZip({ reservedBytes: -1 }), /reservation/i);
});
