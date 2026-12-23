import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const SUBTITLE_FORMATS = ['vtt', 'srt', 'json3', 'bcc'];

const VTT_TAG_RE = /<\/?(?:c|v|lang|ruby|rt|i|b|u|s)(?:\.[^>\s]+)?(?:\s+[^>]*)?>|<(?:\d{1,3}:)?\d{1,2}:\d{2}\.\d{1,3}>/gi;

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

export function cleanSubtitleText(text, { stripTags = true } = {}) {
  let value = String(text ?? '').replace(/\r\n?/g, '\n');
  if (stripTags) {
    value = value.replace(VTT_TAG_RE, '');

    value = value.replace(/<\/?(?:br|font|span|div|p|ruby|rt|rp|img|a|strong|em|sub|sup)(?:\s[^>]*)?\s*\/?>/gi, (m) => (/^<br/i.test(m) ? '\n' : ''));
    value = value.replace(/<[^<>\n]+>/g, (tag, offset, whole) => {

      const inner = tag.slice(1, -1);
      const looksLikePlaceholder = /^(?:[A-Z0-9_]+|你的[^<>\s]*|[\u4e00-\u9fffA-Za-z0-9_ -]{1,20})$/.test(inner)
        && !inner.includes('=') && !/\s/.test(inner) && /[\u4e00-\u9fff_]/.test(inner) === true;
      void offset;
      void whole;
      return looksLikePlaceholder ? tag : '';
    });
  }
  value = decodeEntities(value);
  const lines = value
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines.join('\n');
}

export function parseTimestamp(input) {
  const raw = String(input ?? '').trim().replace(',', '.');
  const match = raw.match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  if (minutes >= 60 || seconds >= 60) return null;
  return round3(hours * 3600 + minutes * 60 + seconds + fraction);
}

function splitBlocks(content) {
  return String(content)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.split('\n'))
    .filter((lines) => lines.some((line) => line.trim().length > 0));
}

function parseBlockCues(content, { vtt }) {
  const cues = [];
  for (const rawLines of splitBlocks(content)) {
    const lines = rawLines.map((line) => line.trimEnd());
    const first = (lines[0] || '').trim();
    if (!first) continue;
    if (vtt) {
      if (/^WEBVTT\b/i.test(first)) continue;
      if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(first)) continue;
    }
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;
    const timingLine = lines[timingIndex];
    const timingMatch = timingLine.match(/^\s*([0-9:.,]+)\s*-->\s*([0-9:.,]+)(?:\s+.*)?$/);
    if (!timingMatch) continue;
    const startSec = parseTimestamp(timingMatch[1]);
    const endSec = parseTimestamp(timingMatch[2]);
    if (startSec === null || endSec === null) continue;
    const payload = lines.slice(timingIndex + 1).join('\n');
    const text = cleanSubtitleText(payload, { stripTags: true });
    if (!text) continue;
    cues.push({ startSec, endSec: Math.max(endSec, startSec), text });
  }
  return normalizeCues(cues);
}

export function parseVtt(content) {
  return parseBlockCues(String(content ?? ''), { vtt: true });
}

export function parseSrt(content) {
  return parseBlockCues(String(content ?? ''), { vtt: false });
}

function parseJsonSafe(content) {
  const cleaned = String(content ?? '').replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (error) {
    throw new SyntaxError(`Invalid caption JSON: ${error.message}`);
  }
}

export function parseJson3(content) {
  const data = typeof content === 'string' ? parseJsonSafe(content) : content;
  const events = Array.isArray(data?.events) ? data.events : [];
  const cues = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || !Array.isArray(event.segs)) continue;
    const rawText = event.segs.map((seg) => seg?.utf8 ?? '').join('');
    const text = cleanSubtitleText(rawText, { stripTags: false });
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
  return normalizeCues(cues);
}

export function parseBcc(content) {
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
    const text = cleanSubtitleText(raw, { stripTags: false });
    if (!text) continue;
    cues.push({ startSec: round3(startSec), endSec: round3(Math.max(endSec, startSec)), text });
  }
  return normalizeCues(cues);
}

function squash(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function normalizeCueTextKey(text) {
  return squash(text).toLowerCase().replace(/[\s.,!?;:，。！？；：、]+/g, ' ').trim();
}

export function normalizeCues(cues) {
  const prepared = [];
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (!cue) continue;
    const startSec = Number(cue.startSec);
    const endRaw = Number(cue.endSec);
    const text = cleanSubtitleText(cue.text, { stripTags: false });
    if (!Number.isFinite(startSec) || startSec < 0) continue;
    if (!text) continue;
    const endSec = Number.isFinite(endRaw) && endRaw > startSec ? endRaw : startSec + 0.5;
    prepared.push({ startSec: round3(startSec), endSec: round3(endSec), text });
  }
  prepared.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const result = [];
  for (const cue of prepared) {
    const key = normalizeCueTextKey(cue.text);
    if (!key) continue;
    let merged = false;
    for (let i = result.length - 1; i >= 0 && i >= result.length - 8; i -= 1) {
      const prev = result[i];
      const gap = cue.startSec - prev.endSec;
      if (gap > 1.5) break;
      const prevKey = normalizeCueTextKey(prev.text);
      if (!prevKey) continue;

      if (prevKey === key) {
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }

      const overlaps = gap < -0.01;
      const nearlyAdjacent = gap >= -0.01 && gap <= 0.5;

      if ((overlaps || nearlyAdjacent) && prevKey.includes(key)) {
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }
      if ((overlaps || nearlyAdjacent) && key.includes(prevKey)) {
        prev.text = cue.text;
        prev.startSec = round3(Math.min(prev.startSec, cue.startSec));
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }

      if (overlaps) {
        prev.text = `${prev.text}\n${cue.text}`;
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }

      break;
    }
    if (!merged) {
      result.push({ startSec: cue.startSec, endSec: cue.endSec, text: cue.text });
    }
  }

  return result.map((cue) => ({
    startSec: round3(cue.startSec),
    endSec: round3(cue.endSec),
    text: cue.text,
  }));
}

function detectFormat(content, { format, filename } = {}) {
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
      return parseVtt(content);
    case 'srt':
      return parseSrt(content);
    case 'json3':
      return parseJson3(content);
    case 'bcc':
      return parseBcc(content);
    default:
      throw new Error(`Unsupported caption format: ${format}`);
  }
}

export async function parseSubtitleFile(filePath) {
  const content = await readFile(filePath, 'utf8');
  return parseSubtitle(content, { filename: filePath });
}
