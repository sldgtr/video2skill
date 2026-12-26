import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFileCapture, ProcessExitError } from './silent-exec.mjs';
import { parseSubtitleFile } from './subtitle-parser.mjs';

export const DEFAULT_YTDLP_TIMEOUT_MS = 90_000;
export const DEFAULT_SUBTITLE_TIMEOUT_MS = 60_000;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000;

export const DEFAULT_SUBTITLE_LANGUAGES = ['zh-Hans', 'zh-CN', 'zh-Hant', 'zh-TW', 'zh-HK', 'zh', 'en'];

const SUBTITLE_EXTENSIONS = new Set(['.vtt', '.srt', '.json3', '.json', '.bcc']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.mov', '.webm', '.flv', '.ts', '.m4v']);
const EXCLUDED_SUBTITLE_KEYS = new Set(['danmaku', 'live_chat']);

export class YtDlpError extends Error {
  constructor(message, code = 'YTDLP_ERROR', cause = undefined) {
    super(message);
    this.name = 'YtDlpError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

export function buildInfoArgs(url, { noPlaylist = true } = {}) {
  const args = ['--dump-single-json', '--skip-download'];
  if (noPlaylist) args.push('--no-playlist');
  args.push('--no-warnings', '--no-color', '--encoding', 'utf-8', '--ignore-config', '--no-cache-dir', '--', String(url));
  return args;
}

export function buildSubtitleArgs(url, { dir, languages = DEFAULT_SUBTITLE_LANGUAGES, noPlaylist = true, includeAuto = true } = {}) {
  const langs = Array.isArray(languages) && languages.length ? languages : DEFAULT_SUBTITLE_LANGUAGES;
  const args = ['--skip-download'];
  if (noPlaylist) args.push('--no-playlist');
  args.push(
    '--no-warnings',
    '--no-color',
    '--no-progress',
    '--encoding', 'utf-8',
    '--write-subs',
  );
  if (includeAuto) args.push('--write-auto-subs');
  args.push(
    '--sub-langs', langs.join(','),
    '--sub-format', 'vtt/srt/best',
    '-o', path.join(String(dir), 'subtitle.%(ext)s'),
    '--ignore-config', '--no-cache-dir', '--', String(url),
  );
  return args;
}

export function buildDownloadArgs(url, { dir, format = 'b[height<=480][ext=mp4]/b[height<=480]/b', noPlaylist = true } = {}) {
  const args = [];
  if (noPlaylist) args.push('--no-playlist');
  args.push(
    '--no-warnings',
    '--no-color',
    '--no-progress',
    '--encoding', 'utf-8',
    '-f', format,
    '--no-part',
    '-o', path.join(String(dir), 'source.%(ext)s'),
    '--print', 'after_move:filepath',
    '--ignore-config', '--no-cache-dir', '--', String(url),
  );
  return args;
}

function parseInfoJson(stdout) {
  const text = String(stdout ?? '').replace(/^\uFEFF/, '').trim();
  if (!text) throw new YtDlpError('yt-dlp empty output.', 'YTDLP_EMPTY_OUTPUT');
  try {
    return JSON.parse(text);
  } catch {

    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch (error) {
        throw new YtDlpError('yt-dlp parse error.', 'YTDLP_PARSE_ERROR', error);
      }
    }
    throw new YtDlpError('yt-dlp parse error.', 'YTDLP_PARSE_ERROR');
  }
}

function normalizePlatform(raw) {
  const key = String(raw.extractor_key || raw.extractor || raw.ie_key || '').toLowerCase();
  if (key.includes('bilibili')) return 'bilibili';
  if (key.includes('youtube')) return 'youtube';
  if (raw.platform && ['bilibili', 'youtube', 'local'].includes(String(raw.platform).toLowerCase())) {
    return String(raw.platform).toLowerCase();
  }
  const webpage = String(raw.webpage_url || raw.original_url || raw.webpageUrl || '').toLowerCase();
  if (webpage.includes('bilibili.com') || webpage.includes('b23.tv')) return 'bilibili';
  if (webpage.includes('youtube.com') || webpage.includes('youtu.be')) return 'youtube';
  return key || 'unknown';
}

function collectSubtitleTracks(raw) {
  const map = new Map();
  const manual = raw.subtitles && typeof raw.subtitles === 'object' ? raw.subtitles : {};
  const auto = raw.automatic_captions && typeof raw.automatic_captions === 'object' ? raw.automatic_captions : {};
  for (const language of Object.keys(manual)) {
    if (EXCLUDED_SUBTITLE_KEYS.has(language.toLowerCase())) continue;
    map.set(language, { language, auto: false });
  }
  for (const language of Object.keys(auto)) {
    if (EXCLUDED_SUBTITLE_KEYS.has(language.toLowerCase())) continue;
    if (!map.has(language)) map.set(language, { language, auto: true });
  }
  return [...map.values()];
}

export function normalizeYtDlpInfo(raw = {}) {
  const chaptersRaw = Array.isArray(raw.chapters) ? raw.chapters : [];
  const chapters = chaptersRaw
    .map((chapter) => {
      if (!chapter) return null;
      const startSec = Number(chapter.start_time ?? chapter.startSec ?? 0);
      const endSec = Number(chapter.end_time ?? chapter.endSec ?? 0);
      if (!Number.isFinite(startSec)) return null;
      return {
        title: String(chapter.title ?? '').trim(),
        startSec: Math.max(0, startSec),
        endSec: Number.isFinite(endSec) && endSec > startSec ? endSec : startSec,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.startSec - b.startSec)
    .map((chapter, index) => ({
      ...chapter,
      title: chapter.title || `Chapter ${index + 1}`,
    }));

  const durationRaw = Number(raw.duration ?? raw.durationSec);
  const collectedTracks = collectSubtitleTracks(raw);
  const providedTracks = Array.isArray(raw.subtitleTracks)
    ? raw.subtitleTracks.map((track) => (typeof track === 'string' ? { language: track, auto: false } : track)).filter((track) => track && track.language)
    : [];
  return {
    id: raw.id ? String(raw.id) : null,
    title: String(raw.title ?? raw.fulltitle ?? '').trim(),
    description: String(raw.description ?? '').trim(),
    uploader: raw.uploader || raw.channel || raw.creator || null,
    durationSec: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
    webpageUrl: raw.webpage_url || raw.original_url || raw.webpageUrl || null,
    platform: normalizePlatform(raw),
    chapters,
    subtitleTracks: collectedTracks.length ? collectedTracks : providedTracks,
    thumbnail: raw.thumbnail || null,
  };
}

async function listFilesFlat(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...(await listFilesFlat(full)));
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
    return files;
  } catch {
    return [];
  }
}

function subtitleLanguageFromFile(filePath) {
  const base = path.basename(filePath);
  const withoutExt = base.slice(0, base.length - path.extname(base).length);
  const parts = withoutExt.split('.');
  if (parts.length >= 2) return parts.slice(1).join('.');
  return null;
}

function pickSubtitleFile(files, preferredLanguages = []) {
  const candidates = files.filter((file) => SUBTITLE_EXTENSIONS.has(path.extname(file).toLowerCase()));
  if (!candidates.length) return null;
  const priority = [...preferredLanguages, ...DEFAULT_SUBTITLE_LANGUAGES].map((lang) => String(lang).toLowerCase());
  const score = (file) => {
    const lang = (subtitleLanguageFromFile(file) || '').toLowerCase();
    const idx = priority.indexOf(lang);
    let baseScore = idx >= 0 ? idx : 1000;

    if (/^zh/i.test(lang)) baseScore -= 0.5;
    const ext = path.extname(file).toLowerCase();
    const extRank = ext === '.vtt' ? 0 : ext === '.srt' ? 1 : ext === '.json3' ? 2 : 3;
    return baseScore + extRank * 0.01;
  };
  return [...candidates].sort((a, b) => score(a) - score(b) || a.localeCompare(b))[0];
}

export function createYtDlpRunner(options = {}) {
  const executor = options.executor || execFileCapture;
  const ytdlpPath = options.ytdlpPath || process.env.VIDEO2SKILL_YTDLP_PATH || 'yt-dlp';
  const infoTimeoutMs = options.timeoutMs ?? DEFAULT_YTDLP_TIMEOUT_MS;
  const subtitleTimeoutMs = options.subtitleTimeoutMs ?? DEFAULT_SUBTITLE_TIMEOUT_MS;
  const downloadTimeoutMs = options.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const cwd = options.cwd;

  const run = async (args, timeoutMs) => {
    try {
      const result = await executor(ytdlpPath, args, { timeoutMs, cwd, windowsHide: true });
      return { stdout: String(result?.stdout ?? ''), stderr: String(result?.stderr ?? ''), code: result?.code ?? 0 };
    } catch (error) {
      if (error instanceof ProcessExitError) {
        throw new YtDlpError('yt-dlp failed: ' + error.message, 'YTDLP_EXIT_ERROR', error);
      }
      throw error;
    }
  };

  return {
    ytdlpPath,

    async fetchInfo(url) {
      const args = buildInfoArgs(url);
      const { stdout } = await run(args, infoTimeoutMs);
      const raw = parseInfoJson(stdout);
      const normalized = normalizeYtDlpInfo(raw);
      return { ...normalized, raw };
    },

    async fetchSubtitles(url, { dir, languages = DEFAULT_SUBTITLE_LANGUAGES, preferredLanguages = [], preserveCues = false } = {}) {
      if (!dir) throw new YtDlpError('yt-dlp invalid args.', 'YTDLP_INVALID_ARGS');
      await mkdir(dir, { recursive: true });
      const args = buildSubtitleArgs(url, { dir, languages });
      await run(args, subtitleTimeoutMs);
      const files = await listFilesFlat(dir);
      const picked = pickSubtitleFile(files, preferredLanguages);
      if (!picked) return null;
      try {
        const cues = await parseSubtitleFile(picked, { preserveCues });
        return {
          format: path.extname(picked).toLowerCase().replace(/^\./, ''),
          filename: picked,
          language: subtitleLanguageFromFile(picked),
          cues,
        };
      } catch (error) {
        throw new YtDlpError('subtitle parse error.', 'SUBTITLE_PARSE_ERROR', error);
      }
    },

    async downloadVideo(url, { dir, format } = {}) {
      if (!dir) throw new YtDlpError('yt-dlp invalid args.', 'YTDLP_INVALID_ARGS');
      await mkdir(dir, { recursive: true });
      const args = buildDownloadArgs(url, { dir, format });
      const { stdout } = await run(args, downloadTimeoutMs);
      const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const candidate = lines[i];
        if (path.dirname(candidate) !== path.resolve(dir)) continue;
        try {
          const info = await stat(candidate);
          if (info.isFile() && info.size >= 0) return candidate;
        } catch {

        }
      }
      const files = await listFilesFlat(dir);
      const video = files.find((file) => VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase()));
      if (!video) {
        throw new YtDlpError('yt-dlp download missing.', 'YTDLP_DOWNLOAD_MISSING');
      }
      return video;
    },
  };
}
