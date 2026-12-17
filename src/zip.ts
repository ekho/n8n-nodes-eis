import { crc32, inflateRawSync } from 'node:zlib';
import { Failure } from './soap';

// Only single-disk, unencrypted, non-ZIP64 stored/deflated files. Never extract paths.
export function verifyZip(b: Buffer, visit?: (name: string, data: Buffer) => void) {
  const bad = () => {
    throw new Failure('INVALID_ZIP');
  };
  try {
    let end = b.length - 22;
    for (; end >= Math.max(0, b.length - 65557); end--) {
      if (b.readUInt32LE(end) === 0x06054b50 && end + 22 + b.readUInt16LE(end + 20) === b.length)
        break;
    }
    if (end < 0 || b.readUInt32LE(end) !== 0x06054b50 || b.readUInt32LE(end + 4) !== 0) bad();
    const count = b.readUInt16LE(end + 10),
      start = b.readUInt32LE(end + 16);
    if (!count || count !== b.readUInt16LE(end + 8) || start + b.readUInt32LE(end + 12) !== end)
      bad();
    if (count > 10000) throw new Failure('ZIP_LIMIT');
    let pos = start,
      total = 0;
    const names = new Set<string>();
    const spans: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      if (b.readUInt32LE(pos) !== 0x02014b50) bad();
      const flags = b.readUInt16LE(pos + 8),
        method = b.readUInt16LE(pos + 10),
        crc = b.readUInt32LE(pos + 16);
      const packed = b.readUInt32LE(pos + 20),
        size = b.readUInt32LE(pos + 24),
        len = b.readUInt16LE(pos + 28),
        offset = b.readUInt32LE(pos + 42);
      const name = b.subarray(pos + 46, pos + 46 + len),
        key = name.toString('latin1');
      if (
        !len ||
        names.has(key) ||
        /^[\\/]|[:\\\0]|(?:^|\/)\.\.?(?:\/|$)/.test(key) ||
        (b.readUInt16LE(pos + 40) & 0xf000) === 0xa000
      )
        bad();
      names.add(key);
      if (
        b.readUInt16LE(pos + 34) !== 0 ||
        flags & 1 ||
        ![0, 8].includes(method) ||
        b.readUInt32LE(offset) !== 0x04034b50 ||
        b.readUInt16LE(offset + 6) !== flags ||
        b.readUInt16LE(offset + 8) !== method ||
        b.readUInt16LE(offset + 26) !== len ||
        !b.subarray(offset + 30, offset + 30 + len).equals(name)
      )
        bad();
      if (
        !(flags & 8) &&
        (b.readUInt32LE(offset + 14) !== crc ||
          b.readUInt32LE(offset + 18) !== packed ||
          b.readUInt32LE(offset + 22) !== size)
      )
        bad();
      const data = offset + 30 + len + b.readUInt16LE(offset + 28);
      if (data + packed > start) bad();
      spans.push([offset, data + packed]);
      total += size;
      if (size > 32 * 1024 ** 2 || total > 256 * 1024 ** 2 || size > packed * 200)
        throw new Failure('ZIP_LIMIT');
      const raw = b.subarray(data, data + packed);
      const plain =
        method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
      if (plain.length !== size || crc32(plain) !== crc) bad();
      visit?.(name.toString('utf8'), plain);
      pos += 46 + len + b.readUInt16LE(pos + 30) + b.readUInt16LE(pos + 32);
    }
    spans.sort((a, b) => a[0] - b[0]);
    if (pos !== end || spans[0][0] !== 0 || spans.some(([a], i) => i > 0 && a < spans[i - 1][1]))
      bad();
  } catch (e) {
    if (e instanceof Failure) throw e;
    bad();
  }
}
