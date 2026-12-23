import path from 'node:path';
import os from 'node:os';
import { readFile, readdir, stat, mkdtemp, rm, mkdir } from 'node:fs/promises';
import { parseVideoSource } from './url-parser.mjs';
import { parseSubtitle, parseSubtitleFile, parseVtt } from './subtitle-parser.mjs';
import { createYtDlpRunner } from './ytdlp-runner.mjs';
import { fetchYouTube } from './youtube-fallback.mjs';
import { extractKeyframes, selectKeyframeTimestamps } from './keyframe-extractor.mjs';
import { safePath } from './output.mjs';
import { compileRecipe } from './compiler.mjs';
import { extractTutorialElements } from './extractor.mjs';

const SIDECAR_SUBTITLE_EXTENSIONS = ['.vtt', '.srt', '.json3', '.bcc'];

async function loadSidecarSubtitles(localVideoPath) {
  const dir = path.dirname(localVideoPath);
  const base = path.basename(localVideoPath, path.extname(localVideoPath));
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const candidates = names
    .filter((name) => name.startsWith(`${base}.`) && SIDECAR_SUBTITLE_EXTENSIONS.includes(path.extname(name).toLowerCase()))
    .sort((a, b) => {
      const aExact = a === `${base}${path.extname(a)}` ? 0 : 1;
      const bExact = b === `${base}${path.extname(b)}` ? 0 : 1;
      return aExact - bExact || a.localeCompare(b);
    });
  for (const name of candidates) {
    try {
      const cues = await parseSubtitleFile(path.join(dir, name));
      if (cues.length) return cues;
    } catch {
      // Try the next matching sidecar.
    }
  }
  return [];
}

export async function ingest(input, options = {}) {
  const { demo, inspect, frames, outDir, runner = createYtDlpRunner(), tempDir = os.tmpdir() } = options;
  const warnings = [];
  let source, info, videoPath, temp, fallback = false, subtitles = [], keyframes = [];
  const scratch = async () => temp ??= await mkdtemp(path.join(tempDir, 'video2skill-'));
  try {
    if (demo) {
      source = { platform: 'demo', sourceUrl: 'examples/demo-tutorial.vtt' };
      info = JSON.parse(await readFile(new URL('../examples/demo-meta.json', import.meta.url), 'utf8'));
      subtitles = parseVtt(await readFile(new URL('../examples/demo-tutorial.vtt', import.meta.url), 'utf8'));
    } else if (!/^https?:/i.test(input) && SIDECAR_SUBTITLE_EXTENSIONS.includes(path.extname(input).toLowerCase())) {
      source = { platform: 'local', sourceUrl: input };
      info = { title: path.parse(input).name };
      subtitles = await parseSubtitleFile(input);
    } else {
      source = parseVideoSource(input);
      if (source.platform === 'local') {
        videoPath = source.localPath;
        if (!(await stat(videoPath)).isFile()) throw new Error('Expected a video file.');
        info = { title: path.parse(videoPath).name };
        subtitles = options.subtitles ?? await loadSidecarSubtitles(videoPath);
        if (!subtitles.length && options.transcribeHook) subtitles = await options.transcribeHook({ videoPath });
        if (typeof subtitles === 'string') subtitles = parseSubtitle(subtitles);
      } else {
        try {
          info = await runner.fetchInfo(source.sourceUrl);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          if (source.platform !== 'youtube') throw new Error('Install yt-dlp for this site or provide a subtitle file.');
          fallback = true;
          warnings.push('yt-dlp unavailable. Using public YouTube data without keyframes.');
          ({ info, cues: subtitles } = await fetchYouTube(source.sourceUrl, options));
        }
        if (!fallback && !inspect) {
          try {
            subtitles = (await runner.fetchSubtitles(source.sourceUrl, { dir: await scratch() }))?.cues || [];
          } catch (error) { warnings.push('Caption download failed: ' + error.message); }
        }
      }
    }
    if (!subtitles.length) warnings.push('No captions read. Steps and risk review cover metadata only.');
    const extraction = extractTutorialElements({ ...info, subtitles });
    if (frames && !inspect && !fallback && outDir && (videoPath || !['local', 'demo'].includes(source.platform))) {
      const timestamps = selectKeyframeTimestamps({ ...extraction, subtitles, durationSec: info.durationSec });
      if (timestamps.length) {
        const outputDir = path.join(await safePath(outDir), 'keyframes');
        await mkdir(outputDir);
        try {
          videoPath ??= await runner.downloadVideo(source.sourceUrl, { dir: await scratch() });
          keyframes = await extractKeyframes({ videoPath, timestamps, outputDir, executor: options.ffmpegExecutor });
        } catch (error) { warnings.push('Keyframes skipped: ' + error.message); }
      }
    }
    return { ...compileRecipe({ source, info, subtitles, extraction, keyframes }), warnings };
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
