import { createHash } from 'node:crypto';
import { parseVideoSource } from './url-parser.mjs';
import path from 'node:path';
import { buildRecipe } from './recipe.mjs';
import { parseSubtitle, timedJsonFormat } from './subtitle-parser.mjs';

export { formatTime, normalizeWeights, classifyCommandKind, renderSkill } from './recipe.mjs';

// Use the original URL for retrieval only. Export a shareable source reference.
function publicSource(source) {
  if (!/^https?:\/\//i.test(source.sourceUrl)) return source;
  const url = new URL(source.sourceUrl);
  url.username = url.password = url.hash = '';
  for (const name of [...url.searchParams.keys()]) {
    if (!['v','p','t','start'].includes(name)) url.searchParams.delete(name);
  }
  return { ...source, sourceUrl: url.href };
}

export function compileRecipe({ sourceUrl, source = parseVideoSource(sourceUrl), info, subtitles = [], keyframes = [], extraction, preserveCues }) {
  const key = source.videoId || createHash('sha256').update(source.sourceUrl || info.title).digest('hex').slice(0, 8);
  return buildRecipe({ source: publicSource(source), key, info, subtitles, extraction, preserveCues,
    keyframes: keyframes.map(f => ({ timestampSec: f.timestampSec, path: './keyframes/' + path.basename(f.path) })) });
}

// The learning entry point and the compiler must agree before an article
// parser gets a chance to flatten timed cues into one paragraph.
export function isTimedTranscript(text, {preserveCues = false} = {}) {
  const timedText = /^\s*WEBVTT\b/i.test(text) || /^\s*(?:\d+:)?\d{2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d+:)?\d{2}:\d{2}[.,]\d{1,3}/m.test(text);
  return timedText || (preserveCues && timedJsonFormat(text) !== null);
}

export function compileTranscript(text, title = 'Tutorial notes', {preserveCues = false} = {}) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Expected non-empty transcript text.');
  const subtitles = isTimedTranscript(text, {preserveCues}) ? parseSubtitle(text, { preserveCues }) :
    text.split(/\r?\n/).map(text => ({ text, startSec: null }));
  return compileRecipe({ source: { platform: 'transcript' }, info: { title }, subtitles, preserveCues });
}
