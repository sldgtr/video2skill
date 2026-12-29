import { spawn } from 'node:child_process';
import { addAbortSignal } from 'node:stream';
import { requestXPhoto } from './article-fetch.mjs';
import { photoLink } from './x-status.mjs';

const MiB = 1024 * 1024;
const MAX_PIXELS = 24_000_000;
const MAX_OUTPUT = 600 * 1024;
class GalleryError extends Error {}

function check(ok, message = 'invalid image data') {
  if (!ok) throw new GalleryError(message);
}

function dimensions(width, height) {
  check(width && height && Math.max(width,height) <= 16384 && width * height <= MAX_PIXELS,
    'invalid or excessive resolution');
}

// Keep a single baseline/progressive frame. Remove APP/COM (including EXIF,
// ICC and thumbnails) before decoding and from the new JPEG before export.
function jpeg(data) {
  check(data.length >= 16 && data.readUInt16BE() === 0xffd8 && data.readUInt16BE(data.length-2) === 0xffd9);
  let frame = false, scans = 0, end = 2;
  for (let p = 2; p < data.length;) {
    const start = p;
    check(data[p++] === 255);
    while (data[p] === 255) p++;
    const marker = data[p++];
    if (marker === 0xd9) {
      check(scans && p === data.length);
      data.writeUInt16BE(0xffd9,end);
      return data.subarray(0,end+2);
    }
    check(p + 2 <= data.length);
    const length = data.readUInt16BE(p);
    check(length >= 2 && p + length <= data.length);
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      p += length;
      continue;
    }
    if (marker === 0xda) {
      check(frame && length >= 8 && ++scans <= 128);
      const scan = p + length;
      p = scan;
      // Skip byte-stuffed FF and restart markers within the entropy stream.
      while ((p = data.indexOf(255,p)) !== -1) {
        if (data[p+1] !== 0 && !(data[p+1] >= 0xd0 && data[p+1] <= 0xd7)) break;
        p += 2;
      }
      check(p > scan);
    } else if (marker === 0xc0 || marker === 0xc2) {
      check(!frame && length >= 11 && data[p+2] === 8);
      dimensions(data.readUInt16BE(p+5), data.readUInt16BE(p+3));
      frame = true;
      p += length;
    } else {
      check([0xdb,0xc4,0xdd].includes(marker));
      p += length;
    }
    if (end !== start) data.copy(data,end,start,p);
    end += p-start;
  }
  throw new GalleryError('missing JPEG scan');
}

// Remove ancillary chunks in place, including compressed profiles/text.
// Reject animations, second headers, trailing bytes and unknown critical chunks.
function png(data) {
  check(data.length >= 45 && data.toString('hex',0,16) === '89504e470d0a1a0a0000000d49484452');
  dimensions(data.readUInt32BE(16), data.readUInt32BE(20));
  let end = 33, pixels = false;
  for (let p = end; p + 12 <= data.length;) {
    const size = data.readUInt32BE(p) + 12;
    check(p + size <= data.length);
    const type = data.toString('latin1',p+4,p+8);
    if (['PLTE','tRNS','IDAT','IEND'].includes(type)) {
      if (type === 'IDAT') pixels = true;
      if (end !== p) data.copy(data,end,p,p+size);
      end += size;
      if (type === 'IEND') {
        check(pixels && size === 12 && p + size === data.length);
        return data.subarray(0,end);
      }
    } else check(/^[a-z][a-zA-Z]{3}$/.test(type) && !['acTL','fcTL','fdAT'].includes(type));
    p += size;
  }
  throw new GalleryError('incomplete PNG');
}

async function download({ id, format }, signal, publicDns, maxBytes, budget) {
  check(budget.left > 0, 'batch byte limit reached');
  const response = await requestXPhoto(id, format, signal, publicDns);
  try {
    signal.throwIfAborted();
    const { headers, statusCode } = response;
    check(statusCode === 200, 'unexpected HTTP status or redirect');
    const mime = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    check(mime === (format === 'jpg' ? 'image/jpeg' : 'image/png'), 'unexpected image type');
    check(!headers['content-encoding'] || /^identity$/i.test(headers['content-encoding']), 'compressed response');
    const length = headers['content-length'] == null ? null : Number(headers['content-length']);
    const limit = Math.min(maxBytes,budget.left);
    check(length === null || (Number.isSafeInteger(length) && length > 0 && length <= limit), 'invalid length or byte limit exceeded');
    const data = Buffer.alloc(length ?? limit);
    let bytes = 0;
    for await (const chunk of addAbortSignal(signal,response)) {
      budget.left -= chunk.length;
      check(budget.left >= 0 && bytes + chunk.length <= data.length, 'byte limit exceeded');
      data.set(chunk,bytes);
      bytes += chunk.length;
    }
    check(length === null || bytes === length, 'incomplete image');
    return (format === 'jpg' ? jpeg : png)(data.subarray(0,bytes));
  } finally {
    response.destroy();
  }
}

function encode(input, format, signal, edge, quality) {
  signal.throwIfAborted();
  const codec = format === 'jpg' ? 'mjpeg' : 'png';
  const scale = "scale='min(iw," + edge + ")':'min(ih," + edge + ")':force_original_aspect_ratio=decrease,setsar=1";
  const args = ['-nostdin','-v','error','-xerror','-filter_threads','1','-threads','1',
    '-protocol_whitelist','pipe','-max_alloc',String(128*MiB),'-max_pixels',String(MAX_PIXELS),
    '-err_detect','crccheck+explode',
    '-f',format === 'jpg' ? 'jpeg_pipe' : 'png_pipe','-c:v',codec,'-i','pipe:0',
    '-map','0:v:0','-map_metadata','-1','-an','-sn','-dn','-frames:v','1','-threads','1',
    '-vf',scale,'-pix_fmt','yuvj420p','-q:v',String(quality),'-c:v','mjpeg','-f','image2pipe','pipe:1'];
  return new Promise((resolve,reject) => {
    const child = spawn(process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg',args,{
      windowsHide:true, shell:false, stdio:['pipe','pipe','ignore'], signal, killSignal:'SIGKILL'
    });
    const output = Buffer.alloc(MAX_OUTPUT);
    let bytes = 0;
    child.once('error', () => reject(new GalleryError('FFmpeg is unavailable or interrupted')));
    child.stdin.on('error', () => {}); // Decoder may exit before consuming all bytes.
    child.stdout.on('error', () => child.kill('SIGKILL'));
    child.stdout.on('data', chunk => {
      if (bytes + chunk.length <= MAX_OUTPUT) output.set(chunk,bytes);
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT) child.kill('SIGKILL');
    });
    child.once('close', code => {
      if (bytes > MAX_OUTPUT) return resolve(null);
      if (code !== 0) return reject(new GalleryError('FFmpeg could not decode the image'));
      resolve(output.subarray(0,bytes));
    });
    child.stdin.end(input);
  });
}

async function load(photo, publicDns, maxBytes, budget, timeout) {
  check(timeout > 0, 'batch timed out');
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_,reject) => {
    timer = setTimeout(() => {
      reject(new GalleryError('timed out'));
      controller.abort();
    },timeout);
  });
  async function processPhoto() {
    const { signal } = controller;
    const data = await download(photo,signal,publicDns,maxBytes,budget);
    for (const [edge,quality] of [[1440,3],[1440,7],[1080,11]]) {
      const result = await encode(data,photo.format,signal,edge,quality);
      if (result) return jpeg(result).toString('base64');
    }
    throw new GalleryError('JPEG output exceeds 600 KiB');
  }
  try { return await Promise.race([processPhoto(),deadline]); }
  finally { clearTimeout(timer); }
}

// Only pass attachments emitted by formatXStatus, never links scraped from
// Markdown. Consent is checked by the caller before entering this function.
export async function readGallery(attachments, { publicDns = false, maxImages = 36,
  maxBytes = 8 * MiB, maxTotalBytes = 96 * MiB, timeoutMs = 15000, batchTimeoutMs = 90000 } = {}) {
  for (const [value,min,max] of [[maxImages,0,36],[maxBytes,1,8*MiB],[maxTotalBytes,1,96*MiB],
    [timeoutMs,1,15000],[batchTimeoutMs,1,90000]]) {
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid gallery limits.');
  }
  const total = attachments.length, count = Math.min(total,maxImages);
  const end = Date.now() + batchTimeoutMs, budget = { left:maxTotalBytes };
  const cache = new Map(), results = [], warnings = [];
  let next = 0;
  async function worker() {
    while (next < count) {
      const index = next++;
      try {
        const { url,line } = attachments[index] || {};
        const photo = photoLink(url);
        check(photo && ['jpg','png'].includes(photo.format) && Number.isSafeInteger(line) && line > 0, 'unsupported attachment');
        const key = photo.id + '.' + photo.format;
        if (!cache.has(key)) cache.set(key,load(photo,publicDns,maxBytes,budget,Math.min(timeoutMs,end-Date.now())));
        results[index] = { line, mime:'image/jpeg', data:await cache.get(key) };
      } catch (error) {
        const reason = error instanceof GalleryError ? error.message : 'download or conversion failed';
        warnings[index] = 'X image ' + (index+1) + ' skipped: ' + reason + '.';
      }
    }
  }
  await Promise.all([worker(),worker()]);
  const images = results.filter(Boolean);
  if (total > count) warnings.push('X image limit ' + maxImages + ' reached. Skipped ' + (total-count) + ' additional images.');
  if (images.length < total) warnings.push('Prepared ' + images.length + ' of ' + total + ' X images. Review the original for omissions.');
  return { images, warnings:warnings.filter(Boolean), total };
}
