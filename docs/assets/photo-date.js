// Read photo dimensions and DateTimeOriginal without decoding compressed pixels.
// Known containers are traversed by segment/chunk length, not by scanning pixels.
const pageBytes = 64 * 1024;
const maxMetadata = 2 * 1024 * 1024;
const maxRecords = 512;
const byteString = (view, start, size) => {
  let value = '';
  for (let i = 0; i < size; i++) value += String.fromCharCode(view.getUint8(start + i));
  return value;
};

// Also takes what people really type: 1986年5月20日, 1986-5-20, 19860520, spaces, and the
// 。 and full-width digits a Chinese keyboard gives.
export function parsePhotoDay(text) {
  const plain = text.replace(/[\uff10-\uff19]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)).trim();
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(plain)
    || /^(\d{4})\s*[年.\/:\-。．、，,－—\s]\s*(\d{1,2})\s*[月.\/:\-。．、，,－—\s]\s*(\d{1,2})\s*[日号]?$/.exec(plain);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > new Date().getFullYear() + 1 || month < 1 || month > 12
    || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return {year, month, day};
}

function readDate(view, start, little, entry) {
  const count = view.getUint32(entry + 4, little);
  if (view.getUint16(entry + 2, little) !== 2 || count < 10) return null;
  const text = byteString(view, start + view.getUint32(entry + 8, little), 10);
  if (!/^\d{4}[:-]\d{2}[:-]\d{2}$/.test(text)) return null;
  const date = parsePhotoDay(text);
  return date && !(date.year === 1970 && date.month === 1 && date.day === 1) ? date : null;
}

function readTiff(view, start) {
  const order = view.getUint16(start);
  const little = order === 0x4949;
  if ((!little && order !== 0x4d4d) || view.getUint16(start + 2, little) !== 42) return null;
  let date = null;
  const walk = offset => {
    const at = start + offset;
    const count = view.getUint16(at, little);
    if (count > 500 || at + 2 + count * 12 > view.byteLength) throw new Error('Incomplete TIFF directory');
    let exif = 0;
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12;
      const tag = view.getUint16(entry, little);
      if (tag === 0x8769) exif = view.getUint32(entry + 8, little);
      else if (tag === 0x9003) date = readDate(view, start, little, entry) || date;
    }
    return exif;
  };
  const exif = walk(view.getUint32(start + 4, little));
  if (exif) walk(exif);
  return date;
}

function bytes(part) {
  if (part.arrayBuffer) return part.arrayBuffer();
  // iOS 12 and 13 have no Blob.arrayBuffer().
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(part);
  });
}

function fromFile(file) {
  let start = -1, buffer;
  // Header reads share one small window; large unrelated metadata chunks can be skipped.
  return async (at, count) => {
    if (at < 0 || count < 1 || at + count > file.size) throw new Error('Incomplete image metadata');
    if (start < 0 || at < start || at + count > start + buffer.byteLength) {
      buffer = await bytes(file.slice(at, Math.min(file.size, at + Math.max(pageBytes, count))));
      start = at;
    }
    return new DataView(buffer, at - start, count);
  };
}

const dimension = (result, width, height) => {
  if (width && height && !result.width) Object.assign(result, {width, height});
};

async function takeExif(read, at, length, result) {
  if (result.date) return;
  if (length < 8 || length > maxMetadata || result.exifBytes + length > maxMetadata) {
    result.unread = true;
    return;
  }
  result.exifBytes += length;
  try {
    const view = await read(at, length);
    const start = length > 6 && byteString(view, 0, 6) === 'Exif\0\0' ? 6 : 0;
    const magic = view.getUint16(start);
    if (magic !== 0x4949 && magic !== 0x4d4d) throw new Error('Invalid EXIF header');
    result.date = readTiff(view, start);
  } catch {
    result.unread = true;
  }
}

async function jpeg(file, read, result) {
  for (let at = 2, records = 0; at < file.size && records < maxRecords; records++) {
    const header = await read(at, 2);
    if (header.getUint8(0) !== 0xff) break;
    const type = header.getUint8(1);
    if (type === 0xff) { at++; continue; }
    // Scan only headers before entropy-coded image data.
    if (type === 0xda || type === 0xd9) return;
    if (type === 1 || (type >= 0xd0 && type <= 0xd7)) { at += 2; continue; }
    const length = (await read(at + 2, 2)).getUint16(0);
    if (length < 2 || at + 2 + length > file.size) break;
    const body = at + 4;
    if (type === 0xe1 && length >= 8 && byteString(await read(body, 6), 0, 6) === 'Exif\0\0') {
      await takeExif(read, body, length - 2, result);
    } else if (type >= 0xc0 && type <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(type) && length >= 7) {
      const size = await read(body + 1, 4);
      dimension(result, size.getUint16(2), size.getUint16(0));
    }
    if (result.width && result.date) return;
    at += 2 + length;
  }
  result.unread = true;
}

async function png(file, read, result) {
  for (let at = 8, records = 0; at + 12 <= file.size && records < maxRecords; records++) {
    const header = await read(at, 8);
    const length = header.getUint32(0);
    const type = byteString(header, 4, 4);
    if (at + 12 + length > file.size) break;
    if (type === 'IHDR' && at === 8 && length === 13) {
      const size = await read(at + 8, 8);
      dimension(result, size.getUint32(0), size.getUint32(4));
    } else if (type === 'eXIf') await takeExif(read, at + 8, length, result);
    else if (type === 'IEND') return;
    if (result.width && result.date) return;
    at += 12 + length;
  }
  result.unread = true;
}

const u24 = (view, at) => view.getUint8(at) + 256 * view.getUint8(at + 1) + 65536 * view.getUint8(at + 2);
async function webp(file, read, result, end) {
  if (end > file.size) { result.unread = true; return; }
  let at = 12;
  for (let records = 0; at + 8 <= end && records < maxRecords; records++) {
    const header = await read(at, 8);
    const length = header.getUint32(4, true);
    const type = byteString(header, 0, 4);
    const next = at + 8 + length + (length % 2);
    if (next > end) break;
    const body = at + 8;
    if (type === 'VP8X' && length >= 10) {
      const size = await read(body, 10);
      dimension(result, 1 + u24(size, 4), 1 + u24(size, 7));
    } else if (type === 'VP8L' && length >= 5 && !result.width) {
      const size = await read(body, 5);
      if (size.getUint8(0) === 0x2f) {
        const packed = size.getUint32(1, true);
        dimension(result, 1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
      }
    } else if (type === 'VP8 ' && length >= 10 && !result.width) {
      const size = await read(body, 10);
      if (u24(size, 3) === 0x2a019d) dimension(result, size.getUint16(6, true) & 0x3fff, size.getUint16(8, true) & 0x3fff);
    } else if (type === 'EXIF') await takeExif(read, body, length, result);
    if (result.width && result.date) return;
    at = next;
  }
  if (at !== end) result.unread = true;
}

// HEIF/AVIF dimensions are optional here. Trust only one unambiguous
// spatial-extents property explicitly associated with the declared primary item.
// Layouts we cannot identify fall back to the browser's decoded dimensions.
function isoPrimarySize(view) {
  function boxes(start, end, prefix = false) {
    const result = [];
    for (let at = start; at < end;) {
      if (result.length >= maxRecords || at + 8 > end) return null;
      let size = view.getUint32(at);
      const type = byteString(view, at + 4, 4);
      let header = 8;
      if (size === 1) {
        if (at + 16 > end) return null;
        size = view.getUint32(at + 8) * 4294967296 + view.getUint32(at + 12);
        header = 16;
      } else if (size === 0) size = end - at;
      if (!Number.isSafeInteger(size) || size < header || at + size > end) return prefix ? result : null;
      result.push({type, body: at + header, end: at + size});
      at += size;
    }
    return result;
  }
  const top = boxes(0, view.byteLength, true);
  const one = (items, type) => {
    const found = items && items.filter(box => box.type === type);
    return found && found.length === 1 ? found[0] : null;
  };
  const ftyp = one(top, 'ftyp');
  const meta = one(top, 'meta');
  if (!ftyp || !meta || ftyp.body + 8 > ftyp.end || meta.body + 4 > meta.end) return null;
  const brands = /^(avif|avis|heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/;
  let imageBrand = brands.test(byteString(view, ftyp.body, 4));
  for (let at = ftyp.body + 8; !imageBrand && at + 4 <= ftyp.end; at += 4) {
    imageBrand = brands.test(byteString(view, at, 4));
  }
  if (!imageBrand || view.getUint32(meta.body) !== 0) return null;
  const items = boxes(meta.body + 4, meta.end);
  const pitm = one(items, 'pitm');
  const iprp = one(items, 'iprp');
  if (!pitm || !iprp || pitm.body + 6 > pitm.end) return null;
  const pv = view.getUint8(pitm.body);
  if (pv > 1 || (pv === 1 && pitm.body + 8 > pitm.end)) return null;
  const primary = pv ? view.getUint32(pitm.body + 4) : view.getUint16(pitm.body + 4);
  if (!primary) return null;
  const prop = boxes(iprp.body, iprp.end);
  const ipco = one(prop, 'ipco');
  const ipma = one(prop, 'ipma');
  if (!ipco || !ipma || ipma.body + 8 > ipma.end) return null;
  const definitions = boxes(ipco.body, ipco.end);
  if (!definitions) return null;
  const version = view.getUint8(ipma.body);
  if (version > 1) return null;
  const wide = view.getUint8(ipma.body + 3) & 1;
  const count = view.getUint32(ipma.body + 4);
  if (count > maxRecords) return null;
  let at = ipma.body + 8;
  let found;
  for (let n = 0; n < count; n++) {
    const idBytes = version ? 4 : 2;
    if (at + idBytes + 1 > ipma.end) return null;
    const id = version ? view.getUint32(at) : view.getUint16(at);
    at += idBytes;
    const associations = view.getUint8(at++);
    if (at + associations * (wide ? 2 : 1) > ipma.end) return null;
    for (let j = 0; j < associations; j++) {
      const index = wide ? view.getUint16(at) & 0x7fff : view.getUint8(at) & 0x7f;
      at += wide ? 2 : 1;
      const box = definitions[index - 1];
      if (id !== primary || !box || box.type !== 'ispe') continue;
      if (box.body + 12 !== box.end || view.getUint32(box.body) !== 0) return null;
      const width = view.getUint32(box.body + 4);
      const height = view.getUint32(box.body + 8);
      if (!width || !height || (found && (width !== found.width || height !== found.height))) return null;
      found = {width, height};
    }
  }
  return found || null;
}

// HEIC/AVIF can reference metadata via an item table rather than inline headers.
// Preserve bounded best-effort detection without guessing which image item determines its size.
async function isoDate(file, read, result) {
  const limit = Math.min(file.size, maxMetadata);
  const view = await read(0, limit);
  const size = isoPrimarySize(view);
  if (size) dimension(result, size.width, size.height);
  const data = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let candidates = 0;
  for (let i = 0; i + 8 <= data.length && candidates < 64; i++) {
    if (!(data[i] === 0x49 && data[i + 1] === 0x49 && data[i + 2] === 42 && data[i + 3] === 0)
      && !(data[i] === 0x4d && data[i + 1] === 0x4d && data[i + 2] === 0 && data[i + 3] === 42)) continue;
    candidates++;
    try {
      const date = readTiff(view, i);
      if (date) { result.date = date; return; }
    } catch {}
  }
  // Unlike structured formats, an exhausted search cannot certify that EXIF is absent.
  result.unread = true;
}

export async function inspectPhoto(file) {
  const result = {date: null, width: 0, height: 0, unread: false, exifBytes: 0};
  if (file.size < 12) return {date: null, width: 0, height: 0, dateStatus: 'unreadable'};
  const read = fromFile(file);
  try {
    const header = await read(0, 12);
    const four = byteString(header, 0, 4);
    if (header.getUint16(0) === 0xffd8) await jpeg(file, read, result);
    else if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) await png(file, read, result);
    else if (four === 'RIFF' && byteString(header, 8, 4) === 'WEBP') await webp(file, read, result, 8 + header.getUint32(4, true));
    else if (['GIF87a', 'GIF89a'].includes(byteString(header, 0, 6))) dimension(result, header.getUint16(6, true), header.getUint16(8, true));
    else if (byteString(header, 4, 4) === 'ftyp') await isoDate(file, read, result);
    else if (four === 'II*\0' || four === 'MM\0*') {
      await takeExif(read, 0, Math.min(file.size, maxMetadata), result);
      if (!result.date && file.size > maxMetadata) result.unread = true;
    }
    else result.unread = true;
  } catch {
    result.unread = true;
  }
  const {date, width, height, unread} = result;
  return {date, width, height, dateStatus: date ? 'found' : unread ? 'unreadable' : 'absent'};
}

export async function photoDate(file) {
  return (await inspectPhoto(file)).date;
}
