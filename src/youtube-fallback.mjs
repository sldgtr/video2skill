import { parseSubtitle } from './subtitle-parser.mjs';
import { parseVideoSource } from './url-parser.mjs';

function playerData(html) {
  // Read a JSON object without evaluating JavaScript from the page.
  for (const match of html.matchAll(/ytInitialPlayerResponse["']?\]?\s*[:=]\s*(?=\{)/g)) {
    const start = match.index + match[0].length;
    let depth = 0, quoted = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (quoted && ch === '\\') i++;
      else if (ch === '"') quoted = !quoted;
      else if (!quoted && ch === '{') depth++;
      else if (!quoted && ch === '}' && --depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch { break; }
      }
    }
  }
  throw new Error('YouTube did not expose public player data. Try yt-dlp or a subtitle file.');
}

export async function fetchYouTube(input, { fetchImpl = fetch, timeoutMs = 15000, preserveCues = false } = {}) {
  const source = parseVideoSource(input);
  if (source.platform !== 'youtube') throw new Error('Expected a YouTube URL.');
  const signal = AbortSignal.timeout(timeoutMs);
  async function get(url) {
    const response = await fetchImpl(String(url), {
      signal, redirect: 'error',
      headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9' }
    });
    if (!response.ok) throw new Error('YouTube HTTP ' + response.status);
    return response.text();
  }
  const player = playerData(await get('https://www.youtube.com/watch?v=' + encodeURIComponent(source.videoId)));
  const details = player.videoDetails;
  if (!details?.title) throw new Error('This video is unavailable. Supply public captions instead.');
  const description = details.shortDescription || '';
  const chapters = Array.from(description.matchAll(/^[ \t]*((?:\d+:)?\d{1,2}:\d{2})[ \t–—-]+(.+)$/gm),
    ([, time, title]) => ({ title, startSec: time.split(':').reduce((n, x) => n * 60 + Number(x), 0) }));
  const info = { title: details.title, description, chapters, durationSec: Number(details.lengthSeconds) || null };
  const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const rank = t => Number(t.kind === 'asr') + ( /^(en|zh)/i.test(t.languageCode) ? 0 : 2);
  for (const track of tracks.sort((a,b) => rank(a) - rank(b)).slice(0, 4)) {
    for (const format of ['vtt', 'json3']) {
      try {
        const url = new URL(track.baseUrl);
        if (url.protocol !== 'https:' || !/(^|\.)youtube\.com$/i.test(url.hostname) || url.port) continue;
        url.searchParams.set('fmt', format);
        const body = await get(url);
        const cues = parseSubtitle(body, { preserveCues, format: body.trimStart().startsWith('{') ? 'json3' : format });
        if (cues.length) return { info, cues };
      } catch { if (signal.aborted) return { info, cues: [] }; }
    }
  }
  return { info, cues: [] };
}
