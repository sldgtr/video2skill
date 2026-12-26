import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { round3, cleanSubtitleText, normalizeCues, parseVtt, parseSrt } from './captions.mjs';

export const SUBTITLE_FORMATS = ['vtt', 'srt', 'json3', 'bcc'];

export { cleanSubtitleText, normalizeCues, parseTimestamp, parseVtt, parseSrt } from './captions.mjs';

function parseJsonSafe(content) {
  const cleaned = String(content ?? '').replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new SyntaxError('Invalid caption JSON.');
  }
}

export function parseJson3(content, { preserveCues = false } = {}) {
  const data = typeof content === 'string' ? parseJsonSafe(content) : content;
  const events = Array.isArray(data?.events) ? data.events : [];
  const cues = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || !Array.isArray(event.segs)) continue;
    const rawText = event.segs.map((seg) => seg?.utf8 ?? '').join('');
    const text = cleanSubtitleText(rawText, { stripTags: false, preserveCues });
    if (!text) continue;
    const startSec = round3(Number(event.tStartMs || 0) / 1000);
    let durationSec = Number(event.dDurationMs || 0) / 1000;
    if (!(durationSec > 0)) {
      const next = events.slice(i + 1).find((ev) => ev && Number.isFinite(Number(ev.tStartMs)) && Number(ev.tStartMs) > Number(event.tStartMs || 0));
      durationSec = next ? (Number(next.tStartMs) - Number(event.tStartMs || 0)) / 1000 : 2;
    }
    const endSec = round3(startSec + Math.max(durationSec, 0.05));
    cues.push({ startSec, endSec, text });
  }
  return normalizeCues(cues, { preserveCues });
}

export function parseBcc(content, { preserveCues = false } = {}) {
  const data = typeof content === 'string' ? parseJsonSafe(content) : content;
  const body = Array.isArray(data?.body) ? data.body : Array.isArray(data) ? data : [];
  const cues = [];
  for (const item of body) {
    if (!item) continue;
    const startSec = Number(item.from);
    const endSec = Number(item.to);
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
    let raw = String(item.content ?? '');

    raw = raw.replace(/\\n/g, '\n');
    const text = cleanSubtitleText(raw, { stripTags: false, preserveCues });
    if (!text) continue;
    cues.push({ startSec: round3(startSec), endSec: round3(Math.max(endSec, startSec)), text });
  }
  return normalizeCues(cues, { preserveCues });
}

export function timedJsonFormat(content) {
  if (!/^\s*(?:\{\s*"|\[\s*\{)/.test(content)) return null;
  // An article can quote a nested example or use from/to as message
  // addresses. Check the top-level shape before treating it as captions.
  const json3 = /"events"\s*:\s*\[/.test(content) && /"segs"\s*:/.test(content);
  const bcc = (/^\s*\[\s*\{/.test(content) || /"body"\s*:\s*\[/.test(content)) &&
    /"from"\s*:/.test(content) && /"to"\s*:/.test(content) && /"content"\s*:/.test(content);
  if (!json3 && !bcc) return null;
  const data = parseJsonSafe(content);
  const hasText = s => typeof s === 'string' && s.trim().length > 0;
  if (json3 && Array.isArray(data?.events) && data.events.some(e =>
      Array.isArray(e?.segs) && e.segs.some(seg => hasText(seg?.utf8)))) return 'json3';
  const body = Array.isArray(data) ? data : data?.body;
  const time = t => (typeof t === 'number' || (typeof t === 'string' && t.trim() !== '')) && Number.isFinite(Number(t));
  if (bcc && Array.isArray(body) && body.some(cue=>time(cue?.from) && time(cue?.to) && hasText(cue?.content))) return 'bcc';
  return null;
}

function detectFormat(content, { format, filename, preserveCues } = {}) {
  const normalizedFormat = String(format || '').toLowerCase().replace(/^\./, '');
  if (normalizedFormat && SUBTITLE_FORMATS.includes(normalizedFormat)) return normalizedFormat;
  if (normalizedFormat === 'json') return 'json3';

  const ext = filename ? path.extname(String(filename)).toLowerCase().replace(/^\./, '') : '';
  if (ext === 'vtt') return 'vtt';
  if (ext === 'srt') return 'srt';
  if (ext === 'json3') return 'json3';
  if (ext === 'bcc') return 'bcc';
  if (ext === 'json') {
    return /"body"\s*:/.test(String(content)) && !/"events"\s*:/.test(String(content)) ? 'bcc' : 'json3';
  }

  const text = String(content ?? '').replace(/^\uFEFF/, '').trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    if (preserveCues && timedJsonFormat(text) === 'bcc') return 'bcc';
    if (/"events"\s*:/.test(text)) return 'json3';
    if (/"body"\s*:/.test(text)) return 'bcc';
    return 'json3';
  }
  if (/^WEBVTT\b/i.test(text)) return 'vtt';
  if (/^\s*\d+\s*\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(text)) return 'srt';
  if (/-->/.test(text)) return 'vtt';
  return null;
}

export function parseSubtitle(content, options = {}) {
  const format = detectFormat(content, options);
  if (!format) {
    throw new Error('Expected VTT, SRT, JSON3 or BCC captions.');
  }
  switch (format) {
    case 'vtt':
      return parseVtt(content, options);
    case 'srt':
      return parseSrt(content, options);
    case 'json3':
      return parseJson3(content, options);
    case 'bcc':
      return parseBcc(content, options);
    default:
      throw new Error(`Unsupported caption format: ${format}`);
  }
}

export async function parseSubtitleFile(filePath, { preserveCues = false } = {}) {
  const content = await readFile(filePath, 'utf8');
  return parseSubtitle(content, { filename: filePath, preserveCues });
}
