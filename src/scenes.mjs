import { selectKeyframeTimestamps } from './keyframe-extractor.mjs';

export const FPS = 3;
const WIDTH = 80, HEIGHT = 45;
export const SIZE = WIDTH + ':' + HEIGHT;
export const BYTES = WIDTH * HEIGHT * 3;
const WINDOWS = 18;
const SPAN = 10;
const MAX_SURVEY = 720;

export function scanPlan(durationSec, extraction, subtitles) {
  // Give each part its own cue budget, even with hundreds of early commands.
  const n = durationSec > WINDOWS * SPAN ? WINDOWS : 1;
  const width = durationSec / n;
  const hints = [];
  const windows = [];
  for (let i = 0; i < n; i++) {
    const start = width * i;
    const inside = t => t != null && t >= start && t < width * (i + 1);
    const cues = selectKeyframeTimestamps({
      durationSec, maxFrames: n === 1 ? 50 : 6, minSpacingSec: 1,
      commands: (extraction.commands ?? []).filter(c => inside(c?.timestampSec)),
      chapters: (extraction.chapters ?? []).filter(c => inside(c?.startSec)),
      subtitles: subtitles.filter(c => inside(c?.startSec))
    });
    hints.push(...cues);
    const pivot = cues.find(c => c.reason === 'command') ?? cues.find(c => c.reason === 'chapter') ?? cues[0];
    const offset = pivot ? pivot.timestampSec - 2 : start + (width - SPAN) / 2;
    windows.push(n === 1 ? { start: 0, length: durationSec } :
      { start: Math.max(start, Math.min(offset, start + width - SPAN)), length: SPAN });
  }
  const survey = n === 1 ? null : { start: 0, length: durationSec, step: Math.ceil(durationSec / MAX_SURVEY) };
  return { hints, windows, survey };
}

// Count changed pixels as well as their magnitude. A persistent small dialog
// should beat mild codec noise spread across the entire image.
function difference(a, b) {
  let sum = 0;
  let changed = 0, peak = 0;
  let left = WIDTH, right = 0, top = HEIGHT, bottom = 0;
  for (let i = 0; i < BYTES; i += 3) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i+1] - b[i+1]), Math.abs(a[i+2] - b[i+2]));
    if (d > 12) {
      const x = (i / 3) % WIDTH, y = Math.floor(i / (WIDTH * 3));
      left = Math.min(left,x);
      right = Math.max(right,x);
      top = Math.min(top,y);
      bottom = Math.max(bottom,y);
      peak = Math.max(peak,d);
      sum += d;
      if (++changed >= 160) return 1;
    }
  }
  // A mild tint confined to a thin strip (e.g. button hover) should not
  // turn a return to the same screen into a second independent action.
  const width = right - left + 1, height = bottom - top + 1;
  if (peak <= 40 && Math.min(width,height) <= 3 && Math.max(width,height) >= 16) return 0;
  return Math.min(1, changed / 160 + sum / 16000);
}

// A stable preview shortly after a cue already supplies the useful evidence.
// Only rescan windows with cues that the slower pass could have missed.
export function needsDetail(window, hints, samples) {
  return hints.some(({timestampSec: t}) => t >= window.start && t < window.start + window.length &&
    !samples.some((s,i) => s.timestampSec >= t + 0.25 && s.timestampSec <= t + 1.5 &&
      samples[i+1] && difference(s.pixels, samples[i+1].pixels) < 0.14));
}

// An intermediate color can be a fade. Keep a brief independent screen
// if it adds a patch of color absent from both surrounding states.
function intermediate(before, pixels, after) {
  let novel = 0;
  for (let i = 0; i < pixels.length; i++) {
    if (pixels[i] < Math.min(before[i],after[i]) - 20 ||
        pixels[i] > Math.max(before[i],after[i]) + 20) {
      if (++novel >= 24) return false;
    }
  }
  return true;
}

function blank(pixels) {
  let dark = 0, light = 0;
  for (const value of pixels) {
    if (value < 12) dark++;
    if (value > 243) light++;
  }
  return Math.max(dark, light) > pixels.length * 0.995;
}

export function selectScenes(samples, hints, durationSec, maxFrames, compact = false) {
  if (compact && durationSec < 60)
    maxFrames = Math.min(maxFrames, Math.max(hints.length + 2, 2 + Math.ceil(durationSec / 5)));
  const candidates = [];
  // Ignore a repeated solid background, preserving color-only slide decks.
  const flats = samples.filter(({pixels}) => !pixels.some((v,i) => Math.abs(v - pixels[i%3]) > 24));
  const backdrop = flats.length > samples.length * 0.7 && flats.length < samples.length
    && flats.every(f => difference(f.pixels, flats[0].pixels) < 0.14) ? flats[0].pixels : null;
  const weights = { command: 6, chapter: 4, keyword: 3 };
  // Count consecutive matches on both sides. A plateau's earlier middle
  // avoids the incoming transition and the last moments before the next cut.
  const stable = samples.map((s,i) => !!samples[i+1] &&
    samples[i+1].timestampSec - s.timestampSec <= (s.step ?? 1 / FPS) + 0.01 &&
    difference(s.pixels,samples[i+1].pixels) < 0.14);
  const remaining = new Uint16Array(samples.length);
  for (let i = samples.length - 2; i >= 0; i--) {
    if (stable[i]) remaining[i] = remaining[i+1] + 1;
  }
  let lastChange = -Infinity, runStart = 0;
  for (let i = 0; i < samples.length; i++) {
    const { pixels, timestampSec } = samples[i];
    if (i && !stable[i-1] && difference(samples[i-1].pixels, pixels) >= 0.14) lastChange = timestampSec;
    if (!stable[i-1]) runStart = i;
    const settled = stable[i];
    // A single flash surrounded by the same screen is not a new step.
    if (i && !settled && samples[i+1] && samples[i+1].timestampSec - samples[i-1].timestampSec < 0.8
      && difference(samples[i-1].pixels, samples[i+1].pixels) < 0.14) continue;
    const change = timestampSec - lastChange;
    const hint = hints.filter(h => timestampSec >= h.timestampSec && timestampSec - h.timestampSec <= 1.5)
      .sort((a,b) => weights[b.reason] - weights[a.reason])[0];
    const dense = (samples[i].step ?? 1 / FPS) < 0.5;
    if (!hint && dense && !stable[i-1] && !settled && stable[i-2] && stable[i+1] &&
        samples[i+1].timestampSec - samples[i-1].timestampSec < 0.8 &&
        intermediate(samples[i-1].pixels, pixels, samples[i+1].pixels)) continue;
    const reason = hint?.reason ?? (change <= 1 ? 'scene change' : 'coverage');
    const bonus = weights[reason] ?? 0;
    const delay = hint ? timestampSec - hint.timestampSec : change;
    const target = dense && !hint ? Math.min(1, Math.floor((i - runStart + remaining[i]) / 2) / FPS) : 0.5;
    const empty = blank(pixels) || (backdrop && difference(pixels, backdrop) < 0.14);
    const opening = compact && durationSec < 60 && runStart === 0 && settled;
    const score = 1 + bonus + (settled ? 5 : 0) + (change <= 1 ? 2 : 0) + (opening ? 3 : 0)
      - (empty ? 15 : 0) - Math.min(1, Math.abs(target - delay));
    candidates.push({ timestampSec, pixels, score, reason: reason === 'keyword' ? 'speech cue' : reason });
  }
  candidates.sort((a,b) => b.score - a.score || a.timestampSec - b.timestampSec);
  const picked = [];
  function distinct(c) {
    return picked.every(p => Math.abs(p.timestampSec - c.timestampSec) >= 0.6 &&
      difference(p.pixels, c.pixels) >= 0.14);
  }
  if ((durationSec >= 60 || (compact && !hints.length)) && maxFrames >= 3) {
    // Reserve one place per third, allowing unused places to be reassigned.
    for (let i = 0; i < 3; i++) {
      const best = candidates.find(c => c.score >= 0 && Math.floor(c.timestampSec * 3 / durationSec) === i
        && distinct(c));
      if (best) picked.push(best);
    }
  }
  for (const c of candidates) {
    if (picked.length === maxFrames || (picked.length && c.score < 0)) break;
    if (distinct(c)) picked.push(c);
  }
  return picked.sort((a,b) => a.timestampSec - b.timestampSec)
    .map(({ timestampSec, reason }) => ({ timestampSec, reason }));
}
