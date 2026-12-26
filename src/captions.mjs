const VTT_TAG_RE = /<\/?(?:c|v|lang|ruby|rt|i|b|u|s)(?:\.[^>\s]+)?(?:\s+[^>]*)?>|<(?:\d{1,3}:)?\d{1,2}:\d{2}\.\d{1,3}>/gi;

export function round3(value) {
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

function subtitlePayload(text, stripTags) {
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
  return decodeEntities(value);
}

export function cleanSubtitleText(text, { stripTags = true, preserveCues = false } = {}) {
  const lines = subtitlePayload(text, stripTags)
    .split('\n')
    // Spaces inside a quoted filename belong to the filename.
    .map(line => preserveCues || /^(["']).*\.[cm]?js\1$/i.test(line.trim())
      ? line.trim() : line.replace(/[ \t\u00a0]+/g, ' ').trim())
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

function parseBlockCues(content, vtt, options) {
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
    const text = subtitlePayload(rawLines.slice(timingIndex + 1).join('\n').replace(/\n$/, ''), true);
    cues.push({ startSec, endSec: Math.max(endSec, startSec), text });
  }
  return normalizeCues(cues, options);
}

export function parseVtt(content, options) {
  return parseBlockCues(String(content ?? ''), true, options);
}

export function parseSrt(content, options) {
  return parseBlockCues(String(content ?? ''), false, options);
}

function squash(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function normalizeCueTextKey(text) {
  return squash(text).toLowerCase().replace(/[\s.,!?;:，。！？；：、]+/g, ' ').trim();
}

export function normalizeCues(cues, { preserveCues = false } = {}) {
  const prepared = [];
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (!cue) continue;
    const startSec = Number(cue.startSec);
    const endRaw = Number(cue.endSec);
    // Parsers already decoded entities. Preserve the spelling of commands
    // and skip the legacy rolling-caption merge in evidence mode.
    const text = preserveCues ? String(cue.text ?? '').trim() : cleanSubtitleText(cue.text, { stripTags: false });
    if (!Number.isFinite(startSec) || startSec < 0) continue;
    if (!text) continue;
    const endSec = Number.isFinite(endRaw) && endRaw > startSec ? endRaw : startSec + 0.5;
    prepared.push({ startSec: round3(startSec), endSec: round3(endSec), text, rawText: cue.text });
  }
  prepared.sort((a, b) => a.startSec - b.startSec || (preserveCues ? 0 : a.endSec - b.endSec));
  if (preserveCues) return prepared.map(publicCue);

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
        prev.rawText = cue.rawText;
        prev.startSec = round3(Math.min(prev.startSec, cue.startSec));
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }

      if (overlaps) {
        prev.text = `${prev.text}\n${cue.text}`;
        prev.rawText = prev.text;
        prev.endSec = round3(Math.max(prev.endSec, cue.endSec));
        merged = true;
        break;
      }

      break;
    }
    if (!merged) {
      result.push(cue);
    }
  }

  // Keep original spacing available to the matcher without serializing every
  // unfiltered payload in subtitle exports.
  return result.map(publicCue);
}

function publicCue({ startSec, endSec, text, rawText }) {
  return Object.defineProperty({ startSec, endSec, text }, 'rawText', { value: rawText });
}
