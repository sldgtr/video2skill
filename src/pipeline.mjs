import { createHash } from 'node:crypto';
import { compileArticle } from './brief.mjs';
import { fetchArticle, fetchDirectMedia, isDirectMediaUrl } from './article-fetch.mjs';
import { transcribeLocal } from './speech.mjs';
import { readFrames } from './vision.mjs';
import path from 'node:path';
import os from 'node:os';
import { readFile, readdir, stat, mkdtemp, rm, mkdir } from 'node:fs/promises';
import { LOCAL_VIDEO_EXTENSIONS, parseVideoSource } from './url-parser.mjs';
import { parseSubtitle, parseSubtitleFile, parseVtt } from './subtitle-parser.mjs';
import { createYtDlpRunner } from './ytdlp-runner.mjs';
import { fetchYouTube } from './youtube-fallback.mjs';
import { extractKeyframes, selectKeyframeTimestamps } from './keyframe-extractor.mjs';
import { safePath } from './output.mjs';
import { compileRecipe } from './compiler.mjs';
import { extractTutorialElements } from './extractor.mjs';
import { frameReviewWarning } from './segments.mjs';

const SIDECAR_SUBTITLE_EXTENSIONS = ['.vtt', '.srt', '.json3', '.bcc'];

const languageTag = /^[a-z]{2,3}(?:[-_][a-z]{4})?(?:[-_](?:[a-z]{2}|[0-9]{3}))?(?:-orig)?$/i;
const captionFlag = /^(?:default|forced|sdh|cc|hi|auto|manual|captions|subtitles)$/i;

function matchesSidecar(name, base, videoStems) {
  const ext = path.extname(name);
  if (!SIDECAR_SUBTITLE_EXTENSIONS.includes(ext.toLowerCase())) return false;
  const stem = name.slice(0, -ext.length);
  if (stem === base) return true;
  if (!stem.startsWith(base + '.')) return false;

  // A longer video stem owns its captions, even if it looks like a language or flag.
  let prefix = base;
  for (const part of stem.slice(base.length + 1).split('.')) {
    prefix += '.' + part;
    if (videoStems.has(prefix) || !(languageTag.test(part) || captionFlag.test(part))) return false;
  }
  return true;
}

async function loadSidecarSubtitles(localVideoPath, workspaceOnly, cueOptions) {
  const dir = path.dirname(localVideoPath);
  const base = path.basename(localVideoPath, path.extname(localVideoPath));
  let names;
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter(entry => entry.isFile() || entry.isSymbolicLink())
      .map(entry => entry.name);
  } catch {
    return [];
  }
  const videoStems = new Set(names
    .filter(name => LOCAL_VIDEO_EXTENSIONS.includes(path.extname(name).toLowerCase()))
    .map(name => path.parse(name).name));
  const candidates = names
    .filter(name => matchesSidecar(name, base, videoStems))
    .sort((a, b) => {
      const aExact = a === `${base}${path.extname(a)}` ? 0 : 1;
      const bExact = b === `${base}${path.extname(b)}` ? 0 : 1;
      return aExact - bExact || a.localeCompare(b);
    });
  for (const name of candidates) {
    const sibling = path.join(dir, name);
    if (workspaceOnly) await safePath(sibling, true);
    try {
      const cues = await parseSubtitleFile(sibling, cueOptions);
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
  const cueOptions = options.preserveCues ? { preserveCues: true } : {};
  const speechRequested = options.transcribe || options.speechApi;
  if (options.transcribe && options.speechApi) throw new Error('Choose local transcription or a speech API, not both.');
  if (options.workspaceOnly && !demo && !/^https?:/i.test(input)) await safePath(input, true);
  if (!demo && (options.article || (!/^https?:/i.test(input) && /\.(?:md|markdown|txt|html?)$/i.test(input)))) {
    if (frames || options.capture || speechRequested) throw new Error('Frames and transcription require video input.');
    let text, format, url;
    if (/^https?:\/\//i.test(input)) {
      const article = await (options.fetchArticle || fetchArticle)(input, { publicDns: options.publicDns, xPosts: options.xPosts });
      ({text, format, url} = article);
      if (article.attachments?.length) options.collectGallery?.(article.attachments);
      warnings.push(...(article.warnings || []));
    } else {
      if (!/\.(?:md|markdown|txt|html?)$/i.test(input)) throw new Error('Choose an article URL, Markdown, text or HTML file.');
      const file = await stat(input);
      if (!file.isFile() || file.size > 2 * 1024 * 1024) throw new Error('Choose a text file up to 2 MiB.');
      text = await readFile(input, 'utf8');
      format = /\.html?$/i.test(input) ? 'html' : /\.txt$/i.test(input) ? 'text' : 'markdown';
    }
    const recipe = compileArticle(text, { format, sourceUrl: url, key: createHash('sha256').update(text).digest('hex').slice(0,8) });
    recipe.warnings.push(...warnings);
    return recipe;
  }
  const direct = !demo && isDirectMediaUrl(input);
  let speech = false;
  let source, info, videoPath, temp, fallback = false, subtitles = [], keyframes = [];
  const scratch = async () => temp ??= await mkdtemp(path.join(tempDir, 'video2skill-'));
  try {
    if (demo) {
      source = { platform: 'demo', sourceUrl: 'examples/demo-tutorial.vtt' };
      info = JSON.parse(await readFile(new URL('../examples/demo-meta.json', import.meta.url), 'utf8'));
      subtitles = parseVtt(await readFile(new URL('../examples/demo-tutorial.vtt', import.meta.url), 'utf8'), cueOptions);
    } else if (direct) {
      const metadataOnly = inspect || !(speechRequested || options.capture || (frames && outDir));
      const media = await fetchDirectMedia(input, {
        publicDns: options.publicDns, inspect: metadataOnly, dir: metadataOnly ? undefined : await scratch()
      });
      videoPath = media.videoPath;
      source = { platform: 'web', sourceUrl: media.sourceUrl };
      info = { title: path.posix.parse(new URL(media.sourceUrl).pathname).name || 'Video' };
    } else if (!/^https?:/i.test(input) && SIDECAR_SUBTITLE_EXTENSIONS.includes(path.extname(input).toLowerCase())) {
      source = { platform: 'local', sourceUrl: input };
      info = { title: path.parse(input).name };
      subtitles = await parseSubtitleFile(input, cueOptions);
    } else {
      source = parseVideoSource(input);
      if (source.platform === 'local') {
        videoPath = source.localPath;
        if (options.workspaceOnly) await safePath(videoPath, true);
        if (!(await stat(videoPath)).isFile()) throw new Error('Expected a video file.');
        info = { title: path.parse(videoPath).name };
        subtitles = options.subtitles ?? await loadSidecarSubtitles(videoPath, options.workspaceOnly, cueOptions);
        if (!subtitles.length && options.transcribeHook) subtitles = await options.transcribeHook({ videoPath });
        if (typeof subtitles === 'string') subtitles = parseSubtitle(subtitles, cueOptions);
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
        // The X extractor already enumerates subtitle tracks. Avoid fetching
        // the same status a second time when it explicitly reports none.
        const noTracks = source.platform === 'x' && Array.isArray(info.subtitleTracks) && !info.subtitleTracks.length;
        if (!fallback && !inspect && !noTracks) {
          try {
            subtitles = (await runner.fetchSubtitles(source.sourceUrl, { dir: await scratch(), ...cueOptions }))?.cues || [];
          } catch (error) { warnings.push('Caption download failed: ' + error.message); }
        }
      }
    }
    const remoteVideo = !['demo','local'].includes(source.platform);
    const needsAudio = !subtitles.length && speechRequested && !inspect;
    if (!inspect && (needsAudio || options.capture) && !videoPath) {
      if (!remoteVideo || fallback) throw new Error('Supply local video or install yt-dlp for audio and frames.');
      // The old 480p ceiling can select a 320px rendition on X. A small
      // control or price cannot be recovered by scaling that image later.
      const detailed = options.visualReview && source.platform === 'x' && options.capture;
      videoPath = await runner.downloadVideo(source.sourceUrl, { dir: await scratch(),
        ...(detailed && {format:'b[height<=1080][ext=mp4][protocol=https]/b[height<=1080][ext=mp4]/b[height<=1080]/b'})
      });
    }
    if (needsAudio) {
      try {
        if (options.speechApi) {
          const transcribe = options.transcribeApi || (await import('./speech-api.mjs')).transcribeApi;
          subtitles = await transcribe({ ...options.speechApi, videoPath, language: options.language });
          if (subtitles.some(cue => cue.startSec == null)) {
            // Sorting a mixture of timed and untimed cues would reorder actions.
            subtitles = subtitles.map(cue => ({...cue, startSec:null, endSec:null}));
            warnings.push('Speech API returned untimed text. Preserved recording order without timestamps.');
          }
        } else {
          subtitles = await (options.transcribeLocal || transcribeLocal)({
            videoPath, model: options.transcribe, language: options.language
          });
        }
        speech = true;
      } catch (error) {
        // No audio is a legitimate screen recording. Do not suppress download,
        // permission, model, or billing errors, or silently switch providers.
        if (!options.capture || !/^(?:Local speech recognition failed: )?(?:No speech detected\b|No audio track found\b|The video has no audio track\.)/i.test(error.message))
          throw error;
        warnings.push('No speech found. Review the sampled frames against the video.');
      }
    }
    if (!subtitles.length) warnings.push('No captions read. Transcript steps and risk review cover metadata only.');
    const extraction = extractTutorialElements({ ...info, subtitles });
    if (options.capture && !inspect) {
      const samples = await readFrames({videoPath, info, extraction, subtitles, dir: await scratch(),
        count: options.frameCount, maxFrames: options.maxFrames, compactFrames: options.compactFrames,
        highDetail: options.visualReview === true,
        warn: message => warnings.push(message),
        executor: options.ffmpegExecutor });
      options.capture(samples);
    }
    if (frames && !inspect && !fallback && outDir && (videoPath || !['local', 'demo'].includes(source.platform))) {
      const timestamps = selectKeyframeTimestamps({ ...extraction, subtitles, durationSec: info.durationSec });
      if (timestamps.length) {
        const target = await safePath(outDir, options.workspaceOnly);
        await mkdir(target, { recursive: true });
        const outputDir = path.join(target, 'keyframes');
        await mkdir(outputDir);
        try {
          videoPath ??= await runner.downloadVideo(source.sourceUrl, { dir: await scratch() });
          keyframes = await extractKeyframes({ videoPath, timestamps, outputDir, executor: options.ffmpegExecutor });
        } catch (error) {
          warnings.push(direct ? 'Keyframes skipped. Check the media and FFmpeg installation.' : 'Keyframes skipped: ' + error.message);
        }
      }
    }
    if (!subtitles.length && keyframes.length) warnings.push(frameReviewWarning);
    return { ...compileRecipe({ source, info, subtitles, extraction, keyframes, preserveCues: options.preserveCues }), warnings,
      ...(speech && { transcription: { engine: options.speechApi ? 'speech-api/' + options.speechApi.provider : 'faster-whisper', language: options.language || 'auto', cues: subtitles.length } }) };
  } catch (error) {
    // A decoder may echo local scratch paths or request details in stderr.
    if (direct && /[\\/?]|video2skill-/i.test(error.message))
      throw new Error('Direct media processing failed. Check the video, decoder and transcription settings.');
    throw error;
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(error => {
      if (direct) throw new Error('Unable to remove temporary media files.');
      throw error;
    });
  }
}
