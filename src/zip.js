// Reads and writes ordinary zip files: { path: Buffer }.
import zlib from 'node:zlib';
import { need } from './errors.js';

const MAX_FILES = 3000;
const MAX_SIZE = 40e6;
const UTF8 = 0x800;

export function zip(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const index = [];
  let at = 0;
  for (const [path, body] of Object.entries(files)) {
    const name = Buffer.from(path);
    const data = Buffer.from(body);
    const packed = zlib.deflateRawSync(data);
    const info = Buffer.alloc(26);
    [20, UTF8, 8, time, date].forEach((value, i) => info.writeUInt16LE(value, i * 2));
    [zlib.crc32(data), packed.length, data.length].forEach((value, i) => info.writeUInt32LE(value, 10 + i * 4));
    info.writeUInt16LE(name.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    parts.push(Buffer.from('PK\x03\x04'), info, name, packed);
    index.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), info, place, name);
    at += 30 + name.length + packed.length;
  }
  const list = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

export function unzip(data) {
  const bad = 'This zip file cannot be read. Make it again: right-click the folder, Send to, Compressed (zipped) folder.';
  need(Buffer.isBuffer(data) && data.length >= 22 && data.toString('latin1', 0, 2) === 'PK', 'This is not a zip file.');
  const end = data.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  need(end >= 0 && end + 22 <= data.length, bad);
  const count = data.readUInt16LE(end + 10);
  need(count <= MAX_FILES, `This zip has more than ${MAX_FILES} files. Zip only the tools folder.`);
  const files = new Map();
  let size = 0;
  let at = data.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    need(at + 46 <= data.length && data.readUInt32LE(at) === 0x02014b50, bad);
    const [flags, method] = [data.readUInt16LE(at + 8), data.readUInt16LE(at + 10)];
    const [crc, packed, full] = [16, 20, 24].map((o) => data.readUInt32LE(at + o));
    const [nameSize, extra, comment] = [28, 30, 32].map((o) => data.readUInt16LE(at + o));
    const start = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameSize).replace(/\\/g, '/');
    at += 46 + nameSize + extra + comment;
    if (name.endsWith('/')) continue;
    need(!(flags & 1), 'This zip has a password. Make one without a password.');
    need(method === 0 || method === 8, bad);
    size += full;
    need(size <= MAX_SIZE, 'The files in this zip are too large.');
    need(start + 30 <= data.length && data.readUInt32LE(start) === 0x04034b50, bad);
    const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28);
    need(from + packed <= data.length, bad);
    let body = data.subarray(from, from + packed);
    try {
      if (method === 8) body = zlib.inflateRawSync(body, { maxOutputLength: full + 1 });
    } catch {
      body = null;
    }
    need(body && body.length === full && zlib.crc32(body) === crc, bad);
    files.set(name, body);
  }
  return files;
}
