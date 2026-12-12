// Running time and tags of audio files, read from the files themselves (no ffprobe: Spokarr has no
// dependencies). Covers what audiobook releases come in: M4B/M4A/MP4, MP3, FLAC, Ogg Vorbis/Opus, WAV.
// A file it cannot read gives `seconds: null`, never a guess.
import fs from 'node:fs/promises';
import path from 'node:path';

export const AUDIO_FILE = /\.(m4b|m4a|mp4|aac|mp3|flac|ogg|oga|opus|wav|wma)$/i;

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

// ---------- MP4 / M4B ----------
const CONTAINERS = new Set(['moov', 'udta', 'ilst', 'trak', 'mdia']);
async function boxes(fh, start, end) {
  const out = [];
  for (let pos = start; pos + 8 <= end;) {
    const h = await readAt(fh, pos, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    let head = 8;
    if (size === 1) { size = Number(h.readBigUInt64BE(8)); head = 16; } else if (size === 0) size = end - pos;
    if (size < head) break;
    out.push({ type, start: pos, body: pos + head, end: Math.min(pos + size, end) });
    pos += size;
  }
  return out;
}
const MP4_TAGS = { '©nam': 'title', '©ART': 'artist', 'aART': 'albumArtist', '©alb': 'album', '©wrt': 'composer', '©nrt': 'narrator', desc: 'description' };
async function probeMp4(fh, size) {
  const top = await boxes(fh, 0, size);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) return { seconds: null, tags: {} };
  const kids = await boxes(fh, moov.body, moov.end);
  const mvhd = kids.find((b) => b.type === 'mvhd');
  let seconds = null;
  if (mvhd) {
    const h = await readAt(fh, mvhd.body, 32);
    const v1 = h[0] === 1;
    const scale = h.readUInt32BE(v1 ? 20 : 12);
    const dur = v1 ? Number(h.readBigUInt64BE(24)) : h.readUInt32BE(16);
    if (scale) seconds = dur / scale;
  }
  const tags = {};
  const udta = kids.find((b) => b.type === 'udta');
  const meta = udta && (await boxes(fh, udta.body, udta.end)).find((b) => b.type === 'meta');
  // meta is a full box: 4 bytes of version and flags before its children
  const ilst = meta && (await boxes(fh, meta.body + 4, meta.end)).find((b) => b.type === 'ilst');
  if (ilst) {
    for (const item of await boxes(fh, ilst.body, ilst.end)) {
      if (item.end - item.body > 1 << 20) continue; // a cover picture, not text
      const parts = await boxes(fh, item.body, item.end);
      const data = parts.find((b) => b.type === 'data');
      if (!data) continue;
      const text = (await readAt(fh, data.body + 8, data.end - data.body - 8)).toString('utf8').replace(/\0+$/, '');
      if (MP4_TAGS[item.type]) tags[MP4_TAGS[item.type]] = text;
      else if (item.type === '----') {
        const name = parts.find((b) => b.type === 'name');
        const key = name ? (await readAt(fh, name.body + 4, name.end - name.body - 4)).toString('utf8').toLowerCase() : '';
        if (['asin', 'audible_asin', 'com.audible.asin'].includes(key)) tags.asin = text.trim();
        if (key === 'narrator' || key === 'narratedby') tags.narrator ??= text;
      }
    }
  }
  return { seconds, tags };
}

// ---------- MP3 ----------
const BITRATES = {
  // [version][layer] in kbps, index 1-14
  1: { 1: [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], 2: [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], 3: [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] },
  2: { 1: [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], 2: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], 3: [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
};
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
function frameHeader(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const ver = (b[i + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = 4 - ((b[i + 1] >> 1) & 3); // 1, 2, 3
  const br = (b[i + 2] >> 4) & 15;
  const sr = (b[i + 2] >> 2) & 3;
  if (ver === 1 || layer === 4 || br === 0 || br === 15 || sr === 3) return null;
  const kbps = BITRATES[ver === 3 ? 1 : 2][layer][br - 1];
  const rate = RATES[ver][sr];
  const pad = (b[i + 2] >> 1) & 1;
  const samples = layer === 1 ? 384 : layer === 3 && ver !== 3 ? 576 : 1152;
  const len = layer === 1 ? (Math.floor(12 * kbps * 1000 / rate) + pad) * 4 : Math.floor(samples / 8 * kbps * 1000 / rate) + pad;
  const mono = ((b[i + 3] >> 6) & 3) === 3;
  return { ver, layer, kbps, rate, len, samples, mono };
}
function id3Text(buf) {
  const enc = buf[0];
  const body = buf.subarray(1);
  const s = enc === 1 || enc === 2 ? (enc === 1 ? body.toString('utf16le') : body.swap16().toString('utf16le')) : body.toString(enc === 3 ? 'utf8' : 'latin1');
  return s.replace(/^﻿/, '').replace(/\0+$/, '').split('\0').filter(Boolean).join(' / ');
}
const ID3_TAGS = { TIT2: 'title', TPE1: 'artist', TPE2: 'albumArtist', TALB: 'album', TCOM: 'composer' };
function parseId3(b) {
  const tags = {};
  const ver = b[3];
  const size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
  for (let i = 10; i + 10 <= Math.min(b.length, size + 10);) {
    const id = b.toString('latin1', i, i + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const len = ver === 4 ? ((b[i + 4] & 0x7f) << 21) | ((b[i + 5] & 0x7f) << 14) | ((b[i + 6] & 0x7f) << 7) | (b[i + 7] & 0x7f) : b.readUInt32BE(i + 4);
    const data = b.subarray(i + 10, i + 10 + len);
    if (ID3_TAGS[id]) tags[ID3_TAGS[id]] = id3Text(Buffer.from(data));
    else if (id === 'TXXX') {
      const [key, val] = id3Text(Buffer.from(data)).split(' / ');
      const k = String(key || '').toLowerCase();
      if (['asin', 'audible_asin', 'com.audible.asin'].includes(k)) tags.asin = String(val || '').trim();
      if (k === 'narrator' || k === 'narratedby') tags.narrator ??= val;
    }
    i += 10 + len;
  }
  return { tags, end: size + 10 + (b[5] & 0x10 ? 10 : 0) };
}
async function probeMp3(fh, size) {
  const head = await readAt(fh, 0, 10);
  let start = 0;
  let tags = {};
  if (head.toString('latin1', 0, 3) === 'ID3') {
    const tagSize = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    const id3 = parseId3(await readAt(fh, 0, Math.min(tagSize + 10, 4 << 20)));
    tags = id3.tags;
    start = tagSize + 10 + (head[5] & 0x10 ? 10 : 0);
  }
  // the first frame, and its Xing/Info or VBRI header if it has one
  const first = await readAt(fh, start, 64 * 1024);
  let off = 0;
  let fr = null;
  for (; off + 4 < first.length; off++) if ((fr = frameHeader(first, off)) && frameHeader(first, off + fr.len)) break;
  if (!fr) return { seconds: null, tags };
  const side = fr.ver === 3 ? (fr.mono ? 17 : 32) : (fr.mono ? 9 : 17);
  const x = off + 4 + side;
  const tag = first.toString('latin1', x, x + 4);
  if ((tag === 'Xing' || tag === 'Info') && first.readUInt32BE(x + 4) & 1) {
    return { seconds: first.readUInt32BE(x + 8) * fr.samples / fr.rate, tags };
  }
  if (first.toString('latin1', off + 36, off + 40) === 'VBRI') {
    return { seconds: first.readUInt32BE(off + 36 + 14) * fr.samples / fr.rate, tags };
  }
  // No header: count the frames. A guess from the first frame's bitrate is wrong for VBR files.
  let frames = 0;
  let pos = start + off;
  const CHUNK = 4 << 20;
  while (pos < size) {
    const buf = await readAt(fh, pos, CHUNK);
    if (buf.length < 4) break;
    let i = 0;
    while (i + 4 <= buf.length) {
      const f = frameHeader(buf, i);
      if (!f) {
        // an ID3v1 tag or junk at the end
        if (buf.toString('latin1', i, i + 3) === 'TAG') { pos = size; break; }
        i++;
        continue;
      }
      if (i + f.len > buf.length && pos + buf.length < size) break; // continue in the next chunk
      frames++;
      i += f.len;
    }
    if (pos >= size) break;
    pos += Math.max(i, 1);
  }
  return { seconds: frames * fr.samples / fr.rate, tags };
}

// ---------- FLAC ----------
async function probeFlac(fh) {
  const tags = {};
  let seconds = null;
  for (let pos = 4, last = false; !last;) {
    const h = await readAt(fh, pos, 4);
    if (h.length < 4) break;
    last = !!(h[0] & 0x80);
    const type = h[0] & 0x7f;
    const len = h.readUIntBE(1, 3);
    if (type === 0) {
      const b = await readAt(fh, pos + 4, 18);
      const rate = (b[10] << 12) | (b[11] << 4) | (b[12] >> 4);
      const total = (b[13] & 0x0f) * 2 ** 32 + b.readUInt32BE(14);
      if (rate && total) seconds = total / rate;
    } else if (type === 4) Object.assign(tags, vorbisComments(await readAt(fh, pos + 4, Math.min(len, 1 << 20))));
    pos += 4 + len;
  }
  return { seconds, tags };
}
function vorbisComments(b, o = 0) {
  const tags = {};
  try {
    o += 4 + b.readUInt32LE(o);
    const n = b.readUInt32LE(o); o += 4;
    for (let i = 0; i < n && o + 4 <= b.length; i++) {
      const len = b.readUInt32LE(o); o += 4;
      const [k, ...v] = b.toString('utf8', o, o + len).split('=');
      o += len;
      const key = k.toLowerCase();
      const val = v.join('=');
      if (key === 'title') tags.title = val;
      else if (key === 'artist') tags.artist ??= val;
      else if (key === 'album') tags.album = val;
      else if (key === 'composer') tags.composer = val;
      else if (key === 'narrator' || key === 'performer') tags.narrator ??= val;
      else if (['asin', 'audible_asin'].includes(key)) tags.asin = val.trim();
    }
  } catch { /* cut short: what was read stays */ }
  return tags;
}

// ---------- Ogg ----------
async function probeOgg(fh, size) {
  const first = await readAt(fh, 0, 8192);
  const segs = first[26];
  const packet = first.subarray(27 + segs);
  let rate = 0;
  let preSkip = 0;
  if (packet.toString('latin1', 0, 8) === 'OpusHead') { rate = 48000; preSkip = packet.readUInt16LE(10); }
  else if (packet.toString('latin1', 1, 7) === 'vorbis') rate = packet.readUInt32LE(12);
  if (!rate) return { seconds: null, tags: {} };
  const tailLen = Math.min(size, 128 * 1024);
  const tail = await readAt(fh, size - tailLen, tailLen);
  const at = tail.lastIndexOf('OggS');
  if (at < 0) return { seconds: null, tags: {} };
  const granule = Number(tail.readBigInt64LE(at + 6));
  return { seconds: (granule - preSkip) / rate, tags: {} };
}

// ---------- WAV ----------
async function probeWav(fh, size) {
  const b = await readAt(fh, 0, 4096);
  let byteRate = 0;
  for (let o = 12; o + 8 <= b.length;) {
    const id = b.toString('latin1', o, o + 4);
    const len = b.readUInt32LE(o + 4);
    if (id === 'fmt ') byteRate = b.readUInt32LE(o + 16);
    if (id === 'data' && byteRate) return { seconds: Math.min(len, size - o - 8) / byteRate, tags: {} };
    o += 8 + len + (len & 1);
  }
  return { seconds: null, tags: {} };
}

/** Running time in seconds and the text tags of one audio file. */
export async function probeAudio(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const magic = await readAt(fh, 0, 12);
    const kind = magic.toString('latin1', 4, 8) === 'ftyp' ? 'mp4'
      : magic.toString('latin1', 0, 4) === 'fLaC' ? 'flac'
        : magic.toString('latin1', 0, 4) === 'OggS' ? 'ogg'
          : magic.toString('latin1', 0, 4) === 'RIFF' && magic.toString('latin1', 8, 12) === 'WAVE' ? 'wav'
            : /\.mp3$/i.test(file) || magic.toString('latin1', 0, 3) === 'ID3' || (magic[0] === 0xff && (magic[1] & 0xe0) === 0xe0) ? 'mp3' : null;
    const r = kind === 'mp4' ? await probeMp4(fh, size) : kind === 'flac' ? await probeFlac(fh)
      : kind === 'ogg' ? await probeOgg(fh, size) : kind === 'wav' ? await probeWav(fh, size)
        : kind === 'mp3' ? await probeMp3(fh, size) : { seconds: null, tags: {} };
    return { file, kind, ...r, seconds: Number.isFinite(r.seconds) && r.seconds > 0 ? r.seconds : null };
  } finally {
    await fh.close();
  }
}

/** Every audio file of a download (a folder or one file), in path order. */
export async function audioFiles(p) {
  const st = await fs.stat(p);
  if (!st.isDirectory()) return AUDIO_FILE.test(p) ? [p] : [];
  const out = [];
  for (const e of (await fs.readdir(p, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    if (e.name.startsWith('.')) continue;
    const f = path.join(p, e.name);
    if (e.isDirectory()) out.push(...await audioFiles(f));
    else if (AUDIO_FILE.test(e.name)) out.push(f);
  }
  return out;
}

/**
 * Total running time of a download, and every tag seen. `seconds` is null if any audio file could not be
 * measured: a total with a part missing would look like an abridged edition, or pass as the right one.
 */
export async function measureDownload(p) {
  const files = await audioFiles(p);
  const probes = [];
  for (const f of files) probes.push(await probeAudio(f).catch(() => ({ file: f, seconds: null, tags: {} })));
  const unreadable = probes.filter((x) => x.seconds == null).map((x) => path.basename(x.file));
  const seconds = files.length && !unreadable.length ? probes.reduce((s, x) => s + x.seconds, 0) : null;
  return { files: files.length, seconds, unreadable, tags: probes.map((x) => x.tags).filter((t) => Object.keys(t).length) };
}
