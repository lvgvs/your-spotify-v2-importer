import zlib from 'node:zlib';
import { createHash } from 'node:crypto';

export const ARCHIVE_LIMITS = Object.freeze({
  uploadBytes: 15 * 1024 * 1024, // compressed upload bound
  entries: 128, // total central directory entries
  perFileExpandedBytes: 20 * 1024 * 1024, // per-member expanded bound
  totalExpandedBytes: 50 * 1024 * 1024, // total expanded bound
  expansionRatio: 100, // expanded/compressed ratio
  histories: 32, // selected history files
});

class DecodeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
    this.name = 'DecodeError';
  }
}

const fail = (code) => { throw new DecodeError(code); };

const AUDIO_RE = /^Streaming_History_Audio_\d{4}(?:-\d{4})?_\d+\.json$/;
const ENDSONG_RE = /^endsong_\d+\.json$/;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function base64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

// Enforces strict safe name rules: no traversal, no backslash, no drive, no NUL,
// no empty/dot components, no absolute paths.
function isSafeName(name) {
  if (!name || name.length === 0) return false;
  if (name.includes('\\')) return false;
  if (name.includes('\x00')) return false;
  if (name.startsWith('/')) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  // Directories end with '/'; strip the trailing slash before component checks.
  const isDir = name.endsWith('/');
  const pathToCheck = isDir ? name.slice(0, -1) : name;
  if (pathToCheck.length === 0) return false;
  const parts = pathToCheck.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return false;
  }
  return true;
}

function basename(name) {
  const i = name.lastIndexOf('/');
  return i === -1 ? name : name.slice(i + 1);
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
  }
  return (c ^ -1) >>> 0;
}

// Strict fatal UTF-8 decoding with BOM rejection and array shape validation.
function parseHistoryRows(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    fail('BOM_REJECTED');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    fail('INVALID_UTF8');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    fail('INVALID_JSON');
  }
  if (!Array.isArray(parsed)) fail('ROWS_NOT_ARRAY');
  return parsed;
}

function decodeJsonFile(name, bytes) {
  const rows = parseHistoryRows(bytes);
  return {
    files: [{ name, rows }],
    sources: [{ name, sha256: sha256(bytes), bytesBase64: base64(bytes) }],
  };
}

// Strict fatal UTF-8 name decoding. Unflagged names must be pure ASCII (safe subset).
function decodeEntryName(nameBytes, flags) {
  if (flags & 0x800) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    } catch (e) {
      fail('INVALID_UTF8');
    }
  }
  for (const b of nameBytes) {
    if (b >= 0x80) fail('BAD_ENTRY_NAME'); // unflagged non-UTF8 names must be ASCII
  }
  return nameBytes.toString('ascii');
}

// Bounded TLV parser for extra fields. Rejects malformed structure, ZIP64 extra
// fields (tag 0x0001) regardless of sentinel, and inconsistent unicode paths.
function validateExtraFields(entry, extraBytes) {
  let pos = 0;
  while (pos + 4 <= extraBytes.length) {
    const tag = extraBytes.readUInt16LE(pos);
    const len = extraBytes.readUInt16LE(pos + 2);
    if (pos + 4 + len > extraBytes.length) fail('BAD_EXTRA_FIELDS');
    if (tag === 0x0001) fail('ZIP64_UNSUPPORTED');
    // Info-ZIP Unicode Path Extra Field: version(1) + crc32(4) + utf8-name(len-5).
    if (tag === 0x7075) {
      if (len < 5) fail('BAD_EXTRA_FIELDS');
      const uNameBytes = extraBytes.slice(pos + 9, pos + 4 + len);
      let uName;
      try {
        uName = new TextDecoder('utf-8', { fatal: true }).decode(uNameBytes);
      } catch (e) {
        fail('INCONSISTENT_UNICODE_PATH');
      }
      if (uName !== entry.name) fail('INCONSISTENT_UNICODE_PATH');
    }
    pos += 4 + len;
  }
  if (pos !== extraBytes.length) fail('BAD_EXTRA_FIELDS');
}

// Strict classic ZIP parser. Refuses ZIP64, encryption, multidisk, nested archives,
// symlinks, and unsafe paths. Enforces declared sizes and ratio before inflate,
// and validates actual output length/CRC after inflate.
function decodeZip(bytes, ARCHIVE_LIMITS) {
  // Locate End of Central Directory (EOCD).
  let eocdPos = -1;
  const maxSearch = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= maxSearch; i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      const commentLen = bytes.readUInt16LE(i + 20);
      if (i + 22 + commentLen === bytes.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos === -1) fail('NOT_ZIP');

  const diskNum = bytes.readUInt16LE(eocdPos + 4);
  const cdDisk = bytes.readUInt16LE(eocdPos + 6);
  if (diskNum !== 0 || cdDisk !== 0) fail('MULTIDISK_UNSUPPORTED');

  const entriesOnDisk = bytes.readUInt16LE(eocdPos + 8);
  const totalEntries = bytes.readUInt16LE(eocdPos + 10);
  if (entriesOnDisk !== totalEntries) fail('BAD_CENTRAL_DIRECTORY');
  if (totalEntries > ARCHIVE_LIMITS.entries) fail('ENTRY_LIMIT');

  const cdOffset = bytes.readUInt32LE(eocdPos + 16);
  const cdSize = bytes.readUInt32LE(eocdPos + 12);
  // Require central end exactly EOCD (no unrecognized trailing records between them).
  if (cdOffset + cdSize !== eocdPos) fail('BAD_CENTRAL_DIRECTORY');
  if (cdOffset + cdSize > bytes.length) fail('BAD_CENTRAL_DIRECTORY');

  // Parse Central Directory headers.
  const entries = [];
  let pos = cdOffset;
  let count = 0;
  const cdEnd = cdOffset + cdSize;
  while (pos < cdEnd) {
    // Cap actual parsed central entries BEFORE push/iteration (declared totalEntries can lie).
    if (count >= ARCHIVE_LIMITS.entries) fail('ENTRY_LIMIT');
    if (pos + 46 > cdEnd) fail('BAD_CENTRAL_DIRECTORY');
    if (bytes.readUInt32LE(pos) !== 0x02014b50) fail('BAD_CENTRAL_DIRECTORY');
    const flags = bytes.readUInt16LE(pos + 8);
    const method = bytes.readUInt16LE(pos + 10);
    const crc = bytes.readUInt32LE(pos + 16);
    const cSize = bytes.readUInt32LE(pos + 20);
    const uSize = bytes.readUInt32LE(pos + 24);
    const nameLen = bytes.readUInt16LE(pos + 28);
    const extraLen = bytes.readUInt16LE(pos + 30);
    const commentLen = bytes.readUInt16LE(pos + 32);
    const diskStart = bytes.readUInt16LE(pos + 34);
    const extAttr = bytes.readUInt32LE(pos + 38);
    const localOffset = bytes.readUInt32LE(pos + 42);
    const nameStart = pos + 46;
    // Every central header/variable region must stay within declared central end.
    if (nameStart + nameLen + extraLen + commentLen > cdEnd) fail('BAD_CENTRAL_DIRECTORY');
    const nameBytes = bytes.slice(nameStart, nameStart + nameLen);
    const extraBytes = bytes.slice(nameStart + nameLen, nameStart + nameLen + extraLen);
    const name = decodeEntryName(nameBytes, flags);
    pos = nameStart + nameLen + extraLen + commentLen;
    count++;
    entries.push({ flags, method, crc, cSize, uSize, name, nameBytes, extraBytes, diskStart, extAttr, localOffset });
  }
  if (pos !== cdEnd) fail('BAD_CENTRAL_DIRECTORY');
  if (count !== totalEntries) fail('BAD_CENTRAL_DIRECTORY');

  // Validate entry metadata, safety, bounds, ratio, flags, and extra fields.
  const seenNames = new Set();
  const foldedNames = new Set();
  let totalExpanded = 0;
  for (const entry of entries) {
    if (entry.flags & 1) fail('ENCRYPTED_UNSUPPORTED');
    // Strict allowed flag mask: UTF-8 (0x800) always, deflate option bits (0x2|0x4) only if method 8.
    const mask = entry.method === 8 ? (0x800 | 0x6) : 0x800;
    if (entry.flags & ~mask) fail('UNSUPPORTED_FLAGS');
    if (entry.diskStart !== 0) fail('MULTIDISK_UNSUPPORTED');
    if (entry.method !== 0 && entry.method !== 8) fail('UNSUPPORTED_METHOD');
    if (entry.cSize === 0xFFFFFFFF || entry.uSize === 0xFFFFFFFF || entry.localOffset === 0xFFFFFFFF) {
      fail('ZIP64_UNSUPPORTED');
    }
    if (!isSafeName(entry.name)) fail('BAD_ENTRY_NAME');
    if (seenNames.has(entry.name)) fail('DUPLICATE_NAME');
    const folded = entry.name.toLowerCase();
    if (foldedNames.has(folded)) fail('COLLIDING_NAME');
    seenNames.add(entry.name);
    foldedNames.add(folded);
    const mode = (entry.extAttr >> 16) & 0xFFFF;
    if ((mode & 0xF000) === 0xA000) fail('SYMLINK_ENTRY');

    if (entry.name.endsWith('/')) {
      if (entry.cSize !== 0 || entry.uSize !== 0) fail('INCONSISTENT_ENTRY');
      if (entry.method !== 0) fail('INCONSISTENT_ENTRY');
    } else {
      if (entry.method === 0 && entry.cSize !== entry.uSize) fail('INCONSISTENT_ENTRY');
    }

    // Validate extra fields (bounded TLVs, no ZIP64, no inconsistent unicode paths).
    validateExtraFields(entry, entry.extraBytes);

    if (entry.uSize > ARCHIVE_LIMITS.perFileExpandedBytes) fail('EXPANDED_LIMIT');
    totalExpanded += entry.uSize;
    if (totalExpanded > ARCHIVE_LIMITS.totalExpandedBytes) fail('EXPANDED_LIMIT');
    if (entry.cSize > 0 && entry.uSize / entry.cSize > ARCHIVE_LIMITS.expansionRatio) fail('RATIO_EXCEEDED');
  }

  // Detect file-directory path collisions and ancestor files:
  // no file entry may be a prefix of any other entry's path.
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const prefix = entry.name + '/';
    for (const other of entries) {
      if (other === entry) continue;
      if (other.name.startsWith(prefix)) fail('PATH_CONFLICT');
    }
  }

  // Validate local headers (including directories), extract, inflate, and verify data.
  const sortedEntries = entries.slice().sort((a, b) => a.localOffset - b.localOffset);
  let prevEnd = 0;
  const contents = new Map();
  for (const entry of sortedEntries) {
    // Validate ALL local headers, including directories.
    const localOffset = entry.localOffset;
    if (localOffset < prevEnd) fail('OVERLAPPING_ENTRY');
    if (localOffset + 30 > bytes.length) fail('INCONSISTENT_ENTRY');
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50) fail('INCONSISTENT_ENTRY');
    const lFlags = bytes.readUInt16LE(localOffset + 6);
    const lMethod = bytes.readUInt16LE(localOffset + 8);
    const lCrc = bytes.readUInt32LE(localOffset + 14);
    const lCSize = bytes.readUInt32LE(localOffset + 18);
    const lUSize = bytes.readUInt32LE(localOffset + 22);
    const lNameLen = bytes.readUInt16LE(localOffset + 26);
    const lExtraLen = bytes.readUInt16LE(localOffset + 28);
    if (lFlags !== entry.flags || lMethod !== entry.method || lCrc !== entry.crc || lCSize !== entry.cSize || lUSize !== entry.uSize) {
      fail('INCONSISTENT_ENTRY');
    }
    if (lNameLen !== entry.nameBytes.length) fail('INCONSISTENT_ENTRY');
    if (!bytes.slice(localOffset + 30, localOffset + 30 + lNameLen).equals(entry.nameBytes)) {
      fail('INCONSISTENT_ENTRY');
    }
    // Validate local extra fields.
    const lExtraBytes = bytes.slice(localOffset + 30 + lNameLen, localOffset + 30 + lNameLen + lExtraLen);
    validateExtraFields(entry, lExtraBytes);

    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + entry.cSize;
    if (dataEnd > bytes.length) fail('TRUNCATED_ENTRY');
    if (dataEnd > cdOffset) fail('OVERLAPPING_ENTRY');

    const data = bytes.slice(dataStart, dataEnd);
    let content;
    if (entry.method === 0) {
      content = data;
      if (content.length !== entry.uSize) fail('INFLATE_LENGTH');
      if (crc32(content) !== entry.crc) fail('BAD_ENTRY_CRC');
    } else {
      let info;
      try {
        // maxOutputLength must be non-zero safe even for empty members (0 means unlimited in zlib).
        info = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, entry.uSize), info: true });
      } catch (e) {
        fail('INFLATE_LENGTH');
      }
      content = info.buffer;
      // Refuse compressed trailing junk: engine.bytesWritten is the number of input
      // bytes actually consumed by the deflate stream; it must equal the declared
      // compressed length, otherwise there is trailing junk after the stream end.
      const consumed = info.engine ? info.engine.bytesWritten : entry.cSize;
      if (consumed !== entry.cSize) fail('INFLATE_LENGTH');
      if (content.length !== entry.uSize) fail('INFLATE_LENGTH');
      if (crc32(content) !== entry.crc) fail('BAD_ENTRY_CRC');
    }
    // Nested archive check by content signature (local/central/EOCD headers).
    if (content.length >= 4) {
      const sig = content.readUInt32LE(0);
      if (sig === 0x04034b50 || sig === 0x06054b50 || sig === 0x08074b50) {
        fail('NESTED_ARCHIVE');
      }
    }
    // Nested archive check by name.
    if (entry.name.toLowerCase().endsWith('.zip')) {
      fail('NESTED_ARCHIVE');
    }
    contents.set(entry, content);
    prevEnd = dataEnd;
  }

  // Select history files: one family only, bounded count, unique bytes.
  const selected = [];
  for (const entry of sortedEntries) {
    if (entry.name.endsWith('/')) continue;
    const base = basename(entry.name);
    if (AUDIO_RE.test(base)) selected.push({ entry, family: 0 });
    else if (ENDSONG_RE.test(base)) selected.push({ entry, family: 1 });
  }
  if (selected.length === 0) fail('NO_MATCHES');
  const families = new Set(selected.map(s => s.family));
  if (families.size > 1) fail('MIXED_FAMILIES');
  if (selected.length > ARCHIVE_LIMITS.histories) fail('HISTORY_LIMIT');
  const digests = new Set();
  for (const s of selected) {
    const content = contents.get(s.entry);
    const d = sha256(content);
    if (digests.has(d)) fail('DUPLICATE_BYTES');
    digests.add(d);
  }
  // Deterministic locale-independent lexical sort (UTF-16 code unit comparison).
  selected.sort((a, b) => a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0);

  const files = [];
  const sources = [];
  for (const s of selected) {
    const content = contents.get(s.entry);
    const name = s.entry.name;
    const rows = parseHistoryRows(content);
    files.push({ name, rows });
    sources.push({ name, sha256: sha256(content), bytesBase64: base64(content) });
  }
  return { files, sources };
}

// Optional limits (default: frozen ARCHIVE_LIMITS) let the LAN app accept full-size exports.
export function decodeSpotifyUpload(input, limits = ARCHIVE_LIMITS) {
  const ARCHIVE_LIMITS = limits;
  // Stable sanitized error for top-level invalid/missing args.
  if (input === undefined || input === null || typeof input !== 'object') fail('INVALID_INPUT');
  const { name, bytes } = input;
  if (typeof name !== 'string' || name.length === 0) fail('INVALID_INPUT');
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) fail('INVALID_INPUT');
  if (bytes.length > ARCHIVE_LIMITS.uploadBytes) fail('TOO_LARGE');
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (name.endsWith('.json')) {
    const { files, sources } = decodeJsonFile(name, view);
    return { files, sources, upload: { name, sha256: sha256(view), bytesBase64: base64(view) } };
  }
  if (name.endsWith('.zip')) {
    const { files, sources } = decodeZip(view, ARCHIVE_LIMITS);
    return { files, sources, upload: { name, sha256: sha256(view), bytesBase64: base64(view) } };
  }
  fail('UNSUPPORTED_TYPE');
}
