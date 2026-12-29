import childProcess from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact } from './brief.mjs';

const MiB = 1024 * 1024;
const windowsScript = fileURLToPath(new URL('./ocr-windows.ps1', import.meta.url));

// Check dimensions before asking a native decoder to allocate a bitmap.
function jpeg(image) {
  if (image?.mime !== 'image/jpeg' || typeof image.data !== 'string' ||
      image.data.length > Math.ceil(2 * MiB / 3) * 4) return null;
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.length > 2 * MiB || bytes.toString('base64') !== image.data ||
      bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return null;
  for (let i = 2; i + 8 < bytes.length;) {
    if (bytes[i++] !== 255) return null;
    const marker = bytes[i++];
    if (marker === 255) { i--; continue; }
    const size = bytes.readUInt16BE(i);
    if (size < 2 || i + size > bytes.length || marker === 218) return null;
    if ([192, 193, 194].includes(marker)) {
      const height = bytes.readUInt16BE(i + 3), width = bytes.readUInt16BE(i + 5);
      return size >= 8 && height && width && Math.max(height, width) <= 4096 ? bytes : null;
    }
    i += size;
  }
  return null;
}

// No paths, text or media from the source in argv. Never forward stderr
// (which can echo private input) or let a worker inherit the MCP channel.
function capture(command, args, input, deadline, limit) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error('timeout'));
    const child = childProcess.spawn(command, args, {
      shell:false, windowsHide:true, stdio:['pipe', 'pipe', 'ignore']
    });
    let failure = '', size = 0;
    const chunks = [];
    function stop(reason) {
      failure ||= reason;
      child.kill('SIGKILL');
    }
    const timer = setTimeout(() => stop('timeout'), remaining);
    child.on('error', () => { failure ||= 'unavailable'; });
    child.stdin.on('error', () => { failure ||= 'pipe'; });
    child.stdout.on('error', () => stop('pipe'));
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > limit) stop('overflow');
      else chunks.push(chunk);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (failure || code !== 0) reject(new Error(failure || 'failed'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(input);
  });
}

function validPage(page) {
  return typeof page?.language === 'string' && /^[a-zA-Z-]{2,32}$/.test(page.language) &&
    Array.isArray(page.lines) && page.lines.length <= 512 &&
    page.lines.every(line => typeof line?.text === 'string');
}

function sameRow([x,y,w,h], [left,top,width,height]) {
  const dx = Math.min(x+w, left+width) - Math.max(x, left);
  const dy = Math.min(y+h, top+height) - Math.max(y, top);
  return dx > 0.7 * Math.min(w, width) && dy > 0.5 * Math.min(h, height);
}

// Use complete observed rows only, never piece together characters. A
// conflicting read at the same position cannot overrule the original.
export function mergeOcrRegions(page) {
  if (!validPage(page)) return null;
  const rows = page.lines.map(line => ({...line, language:page.language}));
  const sparse = rows.length <= 1;
  const regions = Array.isArray(page.regions) ? page.regions.slice(0, 2).filter(validPage) : [];
  for (const region of regions) {
    for (const line of region.lines) {
      if (!line.text.trim() || !Array.isArray(line.box)) continue;
      const matches = rows.filter(row => Array.isArray(row.box) && sameRow(row.box, line.box));
      if (!matches.length && sparse && rows.length < 512) {
        rows.push({...line, language:region.language});
      } else if (matches.length === 1) {
        const old = matches[0];
        if (line.box[2] > old.box[2] && line.text.length > old.text.length &&
            line.text.toLowerCase().startsWith(old.text.toLowerCase()))
          Object.assign(old, line, {language:region.language});
      }
    }
  }
  let noise = false;
  if (sparse && regions.length) {
    // A texture can look like a single run of repeated dots and digits.
    // Keep ordinary numbers, and retain the original if retries found little.
    const original = page.lines[0]?.text ?? '';
    if (rows.length >= 3 && /^(\d)\1{4,}$/.test(original.replace(/[\s.．]/g,'')) &&
        /\s[.．].*\s[.．]/.test(original) && rows[0].text === original) {
      rows.shift();
      noise = true;
    }
    rows.sort((a,b) => a.box?.[1] - b.box?.[1] || a.box?.[0] - b.box?.[0]);
  }
  const tags = [...new Set(rows.map(row => row.language))];
  return {engine:'windows-ocr:' + (tags.join('+') || page.language), lines:rows,
    retryFailed:page.retryFailed === true, noise};
}

async function windows(frames, language, deadline) {
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const input = [language, ...frames.map(f => f.toString('base64'))].join('\n') + '\n';
  const output = await capture(exe, ['-NoProfile', '-NonInteractive', '-File', windowsScript],
    input, deadline, 6 * MiB);
  const rows = output.trimEnd().split(/\r?\n/);
  if (rows.length !== frames.length) throw new Error('incomplete');
  return rows.map(row => mergeOcrRegions(JSON.parse(row)));
}

async function tesseract(frames, language, deadline) {
  const installed = (await capture('tesseract', ['--list-langs'], '', deadline, 65536)).split(/\r?\n/);
  const codes = language === 'auto' ? ['chi_sim', 'eng'] :
    [{zh:'chi_sim', 'zh-hans':'chi_sim', 'zh-hant':'chi_tra', en:'eng'}[language] ?? language];
  const selected = codes.filter(code => installed.includes(code)).join('+');
  if (!selected) throw new Error('missing');
  const results = [];
  for (const frame of frames) {
    try {
      const raw = await capture('tesseract', ['stdin', 'stdout', '-l', selected], frame, deadline, 131072);
      const lines = raw.split(/\r?\n/);
      if (lines.length > 512 || raw.length > 32768) throw new Error('overflow');
      results.push({engine:'tesseract:' + selected, lines:lines.map(text => ({text}))});
    } catch (error) {
      if (error.message === 'timeout') throw error;
      results.push(null);
    }
  }
  return results;
}

// OCR can split a label and its value, or insert spaces between letters.
// Mask before truncation, including repeated values and multiline key bodies.
export function cleanOcr(records) {
  const warnings = [], hidden = new Set();
  let inside = false, previous, pending = false;
  const pages = records.map(record => (record?.lines ?? []).map(({text, box}) => {
    text = text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '');
    const line = {text};
    if (Array.isArray(box) && box.length === 4 && box.every(n => Number.isFinite(n) && n >= 0 && n <= 1))
      line.box = box.map(n => Math.round(n * 10000) / 10000);
    return line;
  }).filter(line => line.text));
  for (const page of pages) {
    for (const {text} of page) {
      const compact = text.normalize('NFKC').replace(/\s+/g, '');
      const label = /password|passwd|api[_-]?key|secret|authorization|bearer|token|cookie|credential|session[_-]?id|privatekey|密码|密钥|秘钥|令牌|验证码|口令|^(?:pwd|basic|auth|session|[cx]srf)(?:[:=]|$)/i.test(compact);
      if (/begin.{0,50}privatekey/i.test(compact)) inside = true;
      if (pending || inside || label || redact(text) !== text || redact(compact) !== compact) hidden.add(text);
      if (label && previous) hidden.add(previous);
      if (/end.{0,50}privatekey/i.test(compact)) inside = false;
      pending = label;
      previous = text;
    }
  }
  let clipped = false;
  const readings = pages.map((page, i) => {
    const lines = [];
    let used = 0;
    for (const line of page) {
      if (hidden.has(line.text)) line.text = '[REDACTED]';
      used += line.text.length + (lines.length ? 1 : 0);
      if (used > 4096 || lines.length >= 128) { clipped = true; break; }
      lines.push(line);
    }
    return {engine:records[i]?.engine ?? '', text:lines.map(line => line.text).join('\n'), lines};
  });
  if (hidden.size) warnings.push('Masked possible secrets and adjacent OCR values. Review the original images privately.');
  if (clipped) warnings.push('Some OCR lines exceeded the review limit and were omitted.');
  return {readings, warnings};
}

export async function readOcr(images, {language = 'auto', timeoutMs = 60000} = {}) {
  if (!Array.isArray(images) || images.length > 36) throw new Error('OCR accepts up to 36 images.');
  if (typeof language !== 'string' || !/^(auto|[a-z]{2,3}(?:-[a-z]{2,4}){0,2})$/i.test(language))
    throw new Error('Invalid OCR language.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
    throw new Error('Invalid OCR timeout.');
  language = language.toLowerCase();
  if (['zh-cn','zh-hans-cn'].includes(language)) language = 'zh-hans';
  if (['zh-tw','zh-hant-tw'].includes(language)) language = 'zh-hant';
  if (language.startsWith('en-')) language = 'en';
  const deadline = Date.now() + timeoutMs;
  const records = Array(images.length).fill(null), frames = [], positions = [];
  let total = 0;
  for (const [i, image] of images.entries()) {
    const bytes = jpeg(image);
    if (!bytes) continue;
    total += bytes.length;
    if (total > 24 * MiB) throw new Error('OCR batch exceeds 24 MiB.');
    frames.push(bytes);
    positions.push(i);
  }
  const warnings = [];
  if (frames.length !== images.length)
    warnings.push('Skipped invalid OCR input. Use JPEGs up to 2 MiB and 4096 pixels per side.');
  if (frames.length) {
    const win = process.platform === 'win32';
    try {
      const results = await (win ? windows : tesseract)(frames, language, deadline);
      results.forEach((row, i) => { records[positions[i]] = row; });
    } catch (error) {
      warnings.push(error.message === 'timeout' ? 'Local OCR timed out.' :
        win ? 'Local OCR failed. Check Windows PowerShell and installed Windows OCR languages.' :
          'Local OCR failed. Check Tesseract and its installed languages.');
    }
  }
  const result = cleanOcr(records);
  if (records.some(r => r?.retryFailed)) warnings.push('Some OCR margin retries failed. Check the original images.');
  if (records.some(r => r?.noise)) warnings.push('Omitted a possible repeated OCR pattern. Check the original image for digits.');
  const failed = records.flatMap((r, i) => r ? [] : [i + 1]);
  if (failed.length) warnings.push('OCR unavailable for image(s) ' + failed.join(', ') + '. Check the JPEGs and local engine.');
  if (result.readings.some(r => r.engine && !r.text)) warnings.push('OCR found no readable text in some images.');
  return {readings:result.readings, warnings:[...warnings, ...result.warnings]};
}
