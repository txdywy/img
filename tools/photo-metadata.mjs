import assert from 'node:assert/strict';
import test from 'node:test';
import {inspectPhoto, parsePhotoDay, photoDate} from '../docs/assets/photo-date.js';

const date = {year: 2023, month: 10, day: 3};
function exif(taken = '2023:10:03 14:05:06') {
  const buffer = Buffer.alloc(54);
  buffer.write('II', 0);
  buffer.writeUInt16LE(42, 2);
  buffer.writeUInt32LE(8, 4);
  buffer.writeUInt16LE(1, 8);
  buffer.writeUInt16LE(0x9003, 10);
  buffer.writeUInt16LE(2, 12);
  buffer.writeUInt32LE(20, 14);
  buffer.writeUInt32LE(32, 18);
  buffer.write(taken + '\0', 32);
  return buffer;
}
function segment(type, body) {
  const header = Buffer.from([0xff, type, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([header, body]);
}
function jpeg(metadata) {
  return new Blob([Buffer.from([0xff, 0xd8]), ...metadata, segment(0xc0, Buffer.from([8, 3, 9, 4, 0, 1])), Buffer.from([0xff, 0xda])]);
}
const app1 = taken => segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), exif(taken)]));
test('JPEG traversal reaches valid DateTimeOriginal after 256 KiB', async () => {
  const skipped = Array.from({length: 5}, () => segment(0xfe, Buffer.alloc(60000, 55)));
  const input = jpeg([...skipped, app1()]);
  assert.ok(input.size > 256 * 1024);
  assert.deepEqual(await inspectPhoto(input), {date, width: 1024, height: 777, dateStatus: 'found'});
  assert.deepEqual(await photoDate(input), date);
});
test('known missing date and incomplete metadata are distinct', async () => {
  assert.deepEqual(await inspectPhoto(jpeg([])), {date: null, width: 1024, height: 777, dateStatus: 'absent'});
  const invalid = await inspectPhoto(jpeg([segment(0xe1, Buffer.from('Exif\0\0II*\0'))]));
  assert.deepEqual(invalid, {date: null, width: 1024, height: 777, dateStatus: 'unreadable'});
  assert.equal(await photoDate(jpeg([app1('2023:02:30 14:05:06')])), null);
});
function pngChunk(name, body) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length);
  header.write(name, 4);
  // The scanner does not validate CRC or pixel data; the native decoder still does.
  return Buffer.concat([header, body, Buffer.alloc(4)]);
}
test('PNG preflight reads dimensions and skips large unrelated chunks', async () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(8064);
  ihdr.writeUInt32BE(6048, 4);
  const input = new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', ihdr),
    pngChunk('iTXt', Buffer.alloc(300000)), pngChunk('eXIf', exif()), pngChunk('IEND', Buffer.alloc(0))]);
  assert.deepEqual(await inspectPhoto(input), {date, width: 8064, height: 6048, dateStatus: 'found'});
});
function riffChunk(type, body) {
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body, Buffer.alloc(body.length % 2)]);
}
test('WebP dimensions and bounded EXIF follow padded RIFF chunk boundaries', async () => {
  const dims = Buffer.alloc(10);
  dims.writeUIntLE(4095, 4, 3);
  dims.writeUIntLE(2999, 7, 3);
  const content = Buffer.concat([Buffer.from('WEBP'), riffChunk('VP8X', dims),
    riffChunk('XMP ', Buffer.alloc(300001)), riffChunk('EXIF', exif())]);
  const head = Buffer.alloc(8);
  head.write('RIFF');
  head.writeUInt32LE(content.length, 4);
  assert.deepEqual(await inspectPhoto(new Blob([head, content])), {date, width: 4096, height: 3000, dateStatus: 'found'});
});
test('known GIF dimensions and unknown browser-decoded formats are not guessed', async () => {
  const gif = Buffer.alloc(16);
  gif.write('GIF89a');
  gif.writeUInt16LE(1, 6);
  gif.writeUInt16LE(2, 8);
  assert.deepEqual(await inspectPhoto(new Blob([gif])), {date: null, width: 1, height: 2, dateStatus: 'absent'});
  assert.deepEqual(await inspectPhoto(new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'])), {
    date: null, width: 0, height: 0, dateStatus: 'unreadable',
  });
});

test('HEIF/AVIF use only the primary item spatial extent; vague layouts stay unknown', async () => {
  const box = (kind, ...parts) => {
    const payload = Buffer.concat(parts);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(8 + payload.length);
    return Buffer.concat([size, Buffer.from(kind), payload]);
  };
  const full = Buffer.alloc(4);
  const extent = (w, h) => {
    const size = Buffer.alloc(8);
    size.writeUInt32BE(w); size.writeUInt32BE(h, 4);
    return box('ispe', full, size);
  };
  const make = (brand, associated) => new Blob([
    box('ftyp', Buffer.from(brand), full),
    box('meta', full,
      box('pitm', full, Buffer.from([0, 2])),
      box('iprp', box('ipco', extent(100, 75), extent(8064, 6048)),
        box('ipma', full, Buffer.from([0, 0, 0, 2, 0, 1, 1, 1, 0, 2, 1, associated]))))
  ]);
  for (const brand of ['heic', 'avif']) {
    const {width, height} = await inspectPhoto(make(brand, 2));
    assert.deepEqual([width, height], [8064, 6048]);
    const unknown = await inspectPhoto(make(brand, 0));
    assert.deepEqual([unknown.width, unknown.height], [0, 0]);
  }
});

test('a typed date is understood the way people write it', () => {
  const day = {year: 1986, month: 5, day: 20};
  for (const text of ['1986.5.20', '1986-05-20', '1986/5/20', '1986年5月20日', '1986年5月20', ' 1986 5 20 ', '1986。5。20',
    '1986，5，20', '19860520', '１９８６．５．２０', '1986 年 5 月 20 日', '1986年5月20号']) {
    assert.deepEqual(parsePhotoDay(text), day, text);
  }
  for (const text of ['', '86.5.20', '1986.5', '1986.13.1', '1986.2.31', '19860231', '1986年', '春节', '1986.5.20.1']) {
    assert.equal(parsePhotoDay(text), null, text);
  }
});
