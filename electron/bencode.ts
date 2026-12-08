import fs from 'fs';
import path from 'path';
import { sanitizeFolderName } from './router';

type BencodeValue = number | Buffer | BencodeValue[] | { [key: string]: BencodeValue };

function decodeAt(buf: Buffer, offset: number): { value: BencodeValue; next: number } {
  if (offset >= buf.length) throw new Error('Unexpected EOF in bencode');
  const ch = buf[offset];

  // Integer: i<num>e
  if (ch === 0x69) {
    const end = buf.indexOf(0x65, offset + 1);
    if (end < 0) throw new Error('Unterminated bencode int');
    const num = parseInt(buf.subarray(offset + 1, end).toString('ascii'), 10);
    return { value: num, next: end + 1 };
  }

  // List: l<items>e
  if (ch === 0x6c) {
    const arr: BencodeValue[] = [];
    let cur = offset + 1;
    while (cur < buf.length && buf[cur] !== 0x65) {
      const item = decodeAt(buf, cur);
      arr.push(item.value);
      cur = item.next;
    }
    if (cur >= buf.length) throw new Error('Unterminated bencode list');
    return { value: arr, next: cur + 1 };
  }

  // Dict: d<key><val>...e
  if (ch === 0x64) {
    const obj: { [key: string]: BencodeValue } = {};
    let cur = offset + 1;
    while (cur < buf.length && buf[cur] !== 0x65) {
      const keyItem = decodeAt(buf, cur);
      if (!Buffer.isBuffer(keyItem.value)) throw new Error('Non-buffer bencode dict key');
      const key = keyItem.value.toString('utf8');
      const valItem = decodeAt(buf, keyItem.next);
      obj[key] = valItem.value;
      cur = valItem.next;
    }
    if (cur >= buf.length) throw new Error('Unterminated bencode dict');
    return { value: obj, next: cur + 1 };
  }

  // Byte string: <len>:<bytes>
  if (ch >= 0x30 && ch <= 0x39) {
    const colon = buf.indexOf(0x3a, offset);
    if (colon < 0) throw new Error('Invalid bencode string length');
    const len = parseInt(buf.subarray(offset, colon).toString('ascii'), 10);
    if (Number.isNaN(len) || len < 0 || colon + 1 + len > buf.length) {
      throw new Error('Out-of-bounds bencode string');
    }
    const val = buf.subarray(colon + 1, colon + 1 + len);
    return { value: val, next: colon + 1 + len };
  }

  throw new Error(`Invalid bencode token 0x${ch.toString(16)} at ${offset}`);
}

export interface TorrentFileEntry {
  index: number; // 1-based index matching aria2c --index-out
  relPath: string;
  length: number;
}

export function parseTorrentFileList(
  torrentPath: string
): { name?: string; files: TorrentFileEntry[] } | null {
  try {
    const raw = fs.readFileSync(torrentPath);
    const root = decodeAt(raw, 0).value;
    if (!root || typeof root !== 'object' || Buffer.isBuffer(root) || Array.isArray(root)) {
      return null;
    }
    const info = root['info'];
    if (!info || typeof info !== 'object' || Buffer.isBuffer(info) || Array.isArray(info)) {
      return null;
    }

    const nameBuf = info['name.utf-8'] || info['name'];
    const rootName = Buffer.isBuffer(nameBuf) ? nameBuf.toString('utf8') : undefined;
    const filesVal = info['files'];

    if (Array.isArray(filesVal) && filesVal.length > 0) {
      const entries: TorrentFileEntry[] = [];
      for (let i = 0; i < filesVal.length; i++) {
        const f = filesVal[i];
        if (!f || typeof f !== 'object' || Buffer.isBuffer(f) || Array.isArray(f)) continue;
        const pathArr = f['path.utf-8'] || f['path'];
        const parts = Array.isArray(pathArr)
          ? pathArr.filter((p): p is Buffer => Buffer.isBuffer(p)).map((p) => p.toString('utf8'))
          : [];
        const relPath = rootName ? [rootName, ...parts].join('/') : parts.join('/');
        const length = typeof f['length'] === 'number' ? f['length'] : 0;
        entries.push({ index: i + 1, relPath, length });
      }
      return { name: rootName, files: entries };
    }

    if (rootName) {
      const length = typeof info['length'] === 'number' ? info['length'] : 0;
      return { name: rootName, files: [{ index: 1, relPath: rootName, length }] };
    }

    return null;
  } catch {
    return null;
  }
}

export function buildShortIndexOutArgs(
  torrentPath: string,
  outputDir: string,
  maxFullPathLen = 230
): { indexOutArgs: string[]; renameMap: Record<string, string>; torrentName?: string; renamedCount: number } {
  const parsed = parseTorrentFileList(torrentPath);
  if (!parsed) return { indexOutArgs: [], renameMap: {}, renamedCount: 0 };

  const indexOutArgs: string[] = [];
  const renameMap: Record<string, string> = {};
  const usedNames = new Set<string>();
  let renamedCount = 0;

  for (const entry of parsed.files) {
    const fullLen = path.join(outputDir, entry.relPath).length;
    if (fullLen <= maxFullPathLen) continue;

    const origBase = path.basename(entry.relPath);
    const ext = path.extname(origBase).slice(0, 12);
    const stemRaw = origBase.slice(0, Math.max(0, origBase.length - ext.length));
    const safeStem = sanitizeFolderName(stemRaw).slice(0, 56).trim() || `file_${entry.index}`;
    let candidate = `${safeStem}${ext}`;
    if (usedNames.has(candidate.toLowerCase())) {
      candidate = `${safeStem.slice(0, 48)}_${entry.index}${ext}`;
    }
    usedNames.add(candidate.toLowerCase());
    indexOutArgs.push(`--index-out=${entry.index}=${candidate}`);
    renameMap[String(entry.index)] = candidate;
    renamedCount++;
  }

  return { indexOutArgs, renameMap, torrentName: parsed.name, renamedCount };
}
