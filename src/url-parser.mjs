import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isXHost, parseXStatusUrl } from './x-status.mjs';

export const LOCAL_VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.mov', '.webm'];

const BILIBILI_VIDEO_HOSTS = new Set(['bilibili.com', 'm.bilibili.com', 'www.bilibili.com']);
const BILIBILI_SHORT_HOSTS = new Set(['b23.tv', 'www.b23.tv', 'bili2233.cn', 'www.bili2233.cn']);
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const YOUTUBE_SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);

const BV_ID_RE = /^BV[0-9A-Za-z]{10}$/;
const AV_ID_RE = /^av\d+$/i;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

export class VideoSourceError extends Error {
  constructor(message, code = 'UNSUPPORTED_VIDEO_SOURCE') {
    super(message);
    this.name = 'VideoSourceError';
    this.code = code;
  }
}

function stripWrappingQuotes(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function normalizeHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/\.$/, '');
}

export function parseTimeParam(value) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : null;
  }
  const match = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

export function isLocalVideoPath(input) {
  const raw = stripWrappingQuotes(input);
  if (!raw) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^file:\/\//i.test(raw)) return false;
  let pathname = raw;
  if (/^file:\/\//i.test(raw)) {
    try {
      pathname = fileURLToPath(raw);
    } catch {
      return false;
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-zA-Z]:(?:[\\/]|$)/.test(raw)) {

    return false;
  }
  const ext = path.extname(pathname).toLowerCase();
  return LOCAL_VIDEO_EXTENSIONS.includes(ext);
}

function buildLocalSource(rawInput, cwd) {
  let filePath = rawInput;
  if (/^file:\/\//i.test(rawInput)) {
    filePath = fileURLToPath(rawInput);
  }
  const absolutePath = path.resolve(cwd, filePath);
  const extension = path.extname(absolutePath).toLowerCase();
  return {
    rawInput,
    sourceType: 'local',
    platform: 'local',
    sourceUrl: absolutePath,
    canonicalUrl: absolutePath,
    localPath: absolutePath,
    fileName: path.win32.basename(absolutePath),
    extension,
    videoId: null,
    shortCode: null,
    isShortLink: false,
    page: null,
    startSec: null,
  };
}

function parseBilibili(url, rawInput, { shortLink }) {
  const host = normalizeHost(url.hostname);
  if (shortLink || BILIBILI_SHORT_HOSTS.has(host)) {
    const code = url.pathname.split('/').filter(Boolean)[0] || '';
    if (!code) {
      throw new VideoSourceError('invalid bilibili short link.', 'INVALID_BILIBILI_SHORT_LINK');
    }
    const shortHost = host.includes('b23') ? 'b23.tv' : 'bili2233.cn';
    const canonicalUrl = `https://${shortHost}/${code}`;
    return {
      rawInput,
      sourceType: 'video-url',
      platform: 'bilibili',
      sourceUrl: canonicalUrl,
      canonicalUrl,
      localPath: null,
      fileName: null,
      extension: null,
      videoId: null,
      shortCode: code,
      isShortLink: true,
      page: null,
      startSec: parseTimeParam(url.searchParams.get('t')),
    };
  }

  const segments = url.pathname.split('/').filter(Boolean);

  const videoIndex = segments.findIndex((seg) => seg.toLowerCase() === 'video');
  const candidate = videoIndex >= 0 ? segments[videoIndex + 1] : null;
  if (!candidate) {
    throw new VideoSourceError('invalid bilibili url.', 'INVALID_BILIBILI_URL');
  }
  const cleanCandidate = candidate.replace(/\/+$/, '');
  let videoId;
  if (BV_ID_RE.test(cleanCandidate)) {
    videoId = cleanCandidate;
  } else if (AV_ID_RE.test(cleanCandidate)) {
    videoId = cleanCandidate.toLowerCase();
  } else {
    throw new VideoSourceError('invalid bilibili url.', 'INVALID_BILIBILI_URL');
  }
  const pageRaw = Number.parseInt(url.searchParams.get('p') || '1', 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const base = `https://www.bilibili.com/video/${videoId}`;
  const canonicalUrl = page > 1 ? `${base}?p=${page}` : base;
  return {
    rawInput,
    sourceType: 'video-url',
    platform: 'bilibili',
    sourceUrl: canonicalUrl,
    canonicalUrl,
    localPath: null,
    fileName: null,
    extension: null,
    videoId,
    shortCode: null,
    isShortLink: false,
    page,
    startSec: parseTimeParam(url.searchParams.get('t')),
  };
}

function parseYouTube(url, rawInput, { shortLink }) {
  const host = normalizeHost(url.hostname);
  let videoId = null;
  let kind = 'watch';
  const segments = url.pathname.split('/').filter(Boolean);

  if (shortLink || YOUTUBE_SHORT_HOSTS.has(host)) {
    videoId = segments[0] || null;
    kind = 'short-link';
  } else if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
    const first = (segments[0] || '').toLowerCase();
    if (first === 'watch') {
      videoId = url.searchParams.get('v');
      kind = 'watch';
    } else if (first === 'shorts') {
      videoId = segments[1] || null;
      kind = 'shorts';
    } else if (first === 'embed' || first === 'live' || first === 'v') {
      videoId = segments[1] || null;
      kind = first;
    }
  }

  if (!videoId || !YOUTUBE_ID_RE.test(videoId)) {
    throw new VideoSourceError('invalid youtube url.', 'INVALID_YOUTUBE_URL');
  }
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  return {
    rawInput,
    sourceType: 'video-url',
    platform: 'youtube',
    sourceUrl: canonicalUrl,
    canonicalUrl,
    localPath: null,
    fileName: null,
    extension: null,
    videoId,
    shortCode: null,
    isShortLink: false,
    kind,
    page: null,
    startSec: parseTimeParam(url.searchParams.get('t') || url.searchParams.get('start')),
  };
}

export function parseVideoSource(input, options = {}) {
  const cwd = options.cwd || process.cwd();
  const raw = stripWrappingQuotes(input);
  if (!raw) {
    throw new VideoSourceError('empty video source.', 'EMPTY_VIDEO_SOURCE');
  }

  if (isLocalVideoPath(raw)) {
    return buildLocalSource(raw, cwd);
  }

  if (BV_ID_RE.test(raw)) {
    return parseBilibili(new URL(`https://www.bilibili.com/video/${raw}`), raw, { shortLink: false });
  }

  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {

    candidate = `https://${candidate.replace(/^\/+/, '')}`;
  }

  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new VideoSourceError('unsupported video source.', 'UNSUPPORTED_VIDEO_SOURCE');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new VideoSourceError('unsupported video source.', 'UNSUPPORTED_VIDEO_SOURCE');
  }

  const host = normalizeHost(url.hostname);
  if (isXHost(url.hostname)) {
    const post = parseXStatusUrl(raw);
    if (!post) throw new VideoSourceError('Expected a public X status URL without credentials.', 'INVALID_X_URL');
    return { platform: 'x', sourceUrl: post.canonicalUrl };
  }
  if (BILIBILI_SHORT_HOSTS.has(host)) {
    return parseBilibili(url, raw, { shortLink: true });
  }
  if (BILIBILI_VIDEO_HOSTS.has(host) || host.endsWith('.bilibili.com')) {
    return parseBilibili(url, raw, { shortLink: false });
  }
  if (YOUTUBE_SHORT_HOSTS.has(host)) {
    return parseYouTube(url, raw, { shortLink: true });
  }
  if (YOUTUBE_HOSTS.has(host) || host.endsWith('.youtube.com')) {
    return parseYouTube(url, raw, { shortLink: false });
  }

  if (/^https?:\/\//i.test(raw)) return { platform: host === 'vimeo.com' ? 'vimeo' : 'web', sourceUrl: url.href };
  throw new VideoSourceError('unsupported video source.', 'UNSUPPORTED_VIDEO_SOURCE');
}

export function isSupportedVideoSource(input, options) {
  try {
    parseVideoSource(input, options);
    return true;
  } catch {
    return false;
  }
}
