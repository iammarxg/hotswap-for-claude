// A small ZIP writer. File contents stay in their own Blobs, so a large archive
// is never copied into memory as a whole.
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
const MAX = 0xffffffff, MAX_ENTRIES = 65535;
const FULL = 'Classic ZIP capacity exceeded';
// Compressing these again costs time and saves nothing.
const PACKED = /\.(zip|gz|br|zst|7z|rar|png|jpe?g|gif|webp|avif|heic|mp[34]|m4a|webm|mov|ogg|woff2?|docx|xlsx|pptx|epub|jar)$/i;
const encoder = new TextEncoder();

function dosTime(date = new Date()) {
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

async function crcOf(blob) {
  const reader = blob.stream().getReader();
  let crc = MAX;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return (crc ^ MAX) >>> 0;
    for (let index = 0; index < value.length; index++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ value[index]) & 0xff];
  }
}

async function deflate(blob) {
  try { return await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob(); } catch { return null; }
}

export class SimpleZip {
  // Reserved space guarantees that the transcript and the report still fit when
  // the attachments fill the archive up to its limit.
  constructor({ reservedEntries = 0, reservedBytes = 0 } = {}) {
    if (!Number.isSafeInteger(reservedEntries) || reservedEntries < 0 || reservedEntries > MAX_ENTRIES || !Number.isSafeInteger(reservedBytes) || reservedBytes < 0 || reservedBytes > MAX) throw new Error('Invalid ZIP reservation');
    Object.assign(this, { files: [], paths: new Set(), used: 22, reservedEntries, reservedBytes });
  }

  releaseReservedSpace() { this.reservedEntries = 0; this.reservedBytes = 0; }

  // Returns the space an entry takes, or throws when it cannot be added.
  validateEntry(path, size) {
    if (!path || path.split('/').some(part => !part || part === '.' || part === '..') || /[\x00-\x1f\\]/.test(path)) throw new Error('Invalid ZIP path');
    const name = encoder.encode(path).length;
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX || name > 65535 || this.files.length + this.reservedEntries >= MAX_ENTRIES) throw new Error(FULL);
    if (this.paths.has(path)) throw new Error('Duplicate ZIP path');
    const cost = size + 76 + name * 2;
    if (this.used + cost + this.reservedBytes > MAX) throw new Error(FULL);
    return cost;
  }

  async add(path, data) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    this.validateEntry(path, blob.size);
    const crc = await crcOf(blob);
    const packed = blob.size > 256 && !PACKED.test(path) ? await deflate(blob) : null;
    const small = packed && packed.size < blob.size;
    // Checked again: another entry may have been added while this one was read.
    this.used += this.validateEntry(path, blob.size);
    this.paths.add(path);
    this.files.push({ path, crc, size: blob.size, body: small ? packed : blob, packedSize: small ? packed.size : blob.size, method: small ? 8 : 0 });
  }

  toBlob() {
    const { time, date } = dosTime(), body = [], directory = [];
    let offset = 0, directorySize = 0;
    for (const file of this.files) {
      const name = encoder.encode(file.path);
      const local = new Uint8Array(30 + name.length), central = new Uint8Array(46 + name.length);
      const a = new DataView(local.buffer), b = new DataView(central.buffer);
      a.setUint32(0, 0x04034b50, true);
      b.setUint32(0, 0x02014b50, true); b.setUint16(4, 20, true);
      // Both headers share this block: version, UTF-8 flag, method, time, sizes.
      for (const [view, at] of [[a, 4], [b, 6]]) {
        view.setUint16(at, 20, true); view.setUint16(at + 2, 0x0800, true); view.setUint16(at + 4, file.method, true);
        view.setUint16(at + 6, time, true); view.setUint16(at + 8, date, true); view.setUint32(at + 10, file.crc, true);
        view.setUint32(at + 14, file.packedSize, true); view.setUint32(at + 18, file.size, true); view.setUint16(at + 22, name.length, true);
      }
      b.setUint32(42, offset, true);
      local.set(name, 30); central.set(name, 46);
      body.push(local, file.body); directory.push(central);
      offset += local.length + file.packedSize; directorySize += central.length;
    }
    const end = new Uint8Array(22), view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, this.files.length, true); view.setUint16(10, this.files.length, true);
    view.setUint32(12, directorySize, true); view.setUint32(16, offset, true);
    if (offset + directorySize + 22 > MAX) throw new Error(FULL);
    return new Blob([...body, ...directory, end], { type: 'application/zip' });
  }
}
