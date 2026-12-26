import childProcess from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';

export const speechProviders = Object.freeze([
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-transcribe', keyEnv: 'OPENAI_API_KEY' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo', keyEnv: 'GROQ_API_KEY' },
  { id: 'custom', label: 'OpenAI-compatible', baseUrl: '',
    model: '', keyEnv: 'VIDEO2SKILL_SPEECH_API_KEY' },
].map(Object.freeze));

const MAX_SECONDS = 3600;
const MAX_AUDIO = 24_000_000;
const MAX_RESPONSE = 4 * 1024 * 1024;
const formats = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm';

class SpeechError extends Error {}

function settings({ provider, model, baseUrl, apiKey, language }) {
  const preset = speechProviders.find(p => p.id === provider);
  if (!preset) throw new SpeechError('Choose a speech provider.');
  const raw = baseUrl === undefined || baseUrl === '' ? preset.baseUrl : baseUrl;
  let url;
  if (typeof raw === 'string' && raw.length <= 2048 && /^https?:\/\//i.test(raw)
      && !/[\s\\@?#\x00-\x1f\x7f]/.test(raw)) {
    try { url = new URL(raw); } catch { /* Do not echo a URL or credentials. */ }
  }
  if (!url || url.username || url.password) {
    throw new SpeechError('Enter a speech API base URL without credentials, query or fragment.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const local = ['127.0.0.1', '[::1]'].includes(url.hostname);
  if (!local && url.protocol !== 'https:') throw new SpeechError('Remote speech APIs require HTTPS.');
  const base = url.href.replace(/\/+$/, '');
  if (/\/audio\/transcriptions$/i.test(base)) {
    throw new SpeechError('Use the speech base URL without /audio/transcriptions.');
  }
  const name = model === undefined || model === '' ? preset.model : model;
  if (typeof name !== 'string' || !name.length || name.length > 256 || name.includes('..')
      || /[\s\\?#\x00-\x1f\x7f]/.test(name)) throw new SpeechError('Provide a valid speech model name.');
  if (local && /(^|[^a-z0-9])cloud($|[^a-z0-9])/i.test(name)) {
    throw new SpeechError('Cloud models are blocked on local speech endpoints.');
  }
  const lang = language == null || language === 'auto' ? '' : language;
  if (typeof lang !== 'string' || (lang && !/^[a-z]{2}$/i.test(lang))) {
    throw new SpeechError('Use a two-letter language code such as en or zh, or auto.');
  }
  const env = base === preset.baseUrl ? preset.keyEnv : 'VIDEO2SKILL_SPEECH_API_KEY';
  // An explicit empty key opts out of environment credentials, including in Studio.
  const key = apiKey === undefined ? process.env[env] || '' : apiKey;
  if (typeof key !== 'string' || key.length > 4096 || /[^\x21-\x7e]/.test(key)) {
    throw new SpeechError('Invalid speech API key.');
  }
  if (!key && !local) {
    throw new SpeechError(apiKey === undefined ? 'Provide a speech API key or set ' + env + '.' : 'Provide a speech API key.');
  }
  return { endpoint: base + '/audio/transcriptions', model: name, key, language: lang.toLowerCase() };
}

function media(program, args, maxBuffer, timeout) {
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return new Promise((resolve, reject) => {
    childProcess.execFile(program, args, {
      env, maxBuffer, timeout, killSignal: 'SIGKILL', encoding: 'buffer', shell: false, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr: stderr.toString('utf8') });
      if (error.code === 'ENOENT') return reject(new SpeechError('Install FFmpeg and FFprobe for speech uploads.'));
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return reject(new SpeechError('Audio or media diagnostics exceed the limit. Split the video first.'));
      }
      reject(new SpeechError('Could not decode the complete audio track. Check the file and FFmpeg installation.'));
    });
  });
}

async function extract(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath.trim() || videoPath.includes('\0')
      || /^[\\/]{2}/.test(videoPath) || videoPath.split(/[\\/]/).includes('..')
      || (/^[a-z][\w+.-]*:/i.test(videoPath) && !/^[a-z]:[\\/]/i.test(videoPath))) {
    throw new SpeechError('Expected a local video file.');
  }
  const file = path.resolve(videoPath);
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || !stat.size) throw new SpeechError('Expected a non-empty local video file.');
  if (stat.size > 8 * 1024 ** 3) throw new SpeechError('Video exceeds 8 GiB. Split it before uploading audio.');
  // Exclude network protocols and playlist demuxers that can open other files.
  const input = ['-protocol_whitelist', 'file', '-format_whitelist', formats, '-i', file];
  const probe = await media(process.env.VIDEO2SKILL_FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type,duration:format=duration',
    '-of', 'json', ...input,
  ], 64 * 1024, 20_000);
  let metadata;
  try { metadata = JSON.parse(probe.stdout.toString('utf8')); }
  catch { throw new SpeechError('Invalid media details from FFprobe.'); }
  const audio = metadata?.streams?.[0];
  if (audio?.codec_type !== 'audio') throw new SpeechError('The video has no audio track.');
  const tooLong = 'Speech uploads are limited to 60 minutes. Split the video first.';
  if (Number(audio.duration) > MAX_SECONDS || Number(metadata.format?.duration) > MAX_SECONDS) {
    throw new SpeechError(tooLong);
  }
  // A bounded binary pipe leaves no temporary recording. Never use -t or -fs:
  // either can make a truncated encode look like a successful upload.
  const { stdout, stderr } = await media(process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg', [
    '-hide_banner', '-nostdin', '-v', 'error', '-xerror', ...input,
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '16000',
    '-c:a', 'libmp3lame', '-b:a', '48k', '-write_xing', '0', '-id3v2_version', '0',
    '-nostats', '-progress', 'pipe:2', '-f', 'mp3', 'pipe:1',
  ], MAX_AUDIO, 5 * 60_000);
  const duration = Number([...stderr.matchAll(/^out_time_us=(\d+)\r?$/gm)].at(-1)?.[1]) / 1_000_000;
  if (!stdout.length || stdout.length > MAX_AUDIO || !stderr.trimEnd().endsWith('progress=end')
      || !(duration > 0) || duration + 1 < Number(audio.duration)) {
    throw new SpeechError('Audio extraction was incomplete or exceeded 24 MB. No audio was sent.');
  }
  if (duration > MAX_SECONDS + 0.1) throw new SpeechError(tooLong);
  return { bytes: stdout, duration };
}

function uploadForm({ model, language }, bytes) {
  const body = new FormData();
  body.set('file', new Blob([bytes], { type: 'audio/mpeg' }), 'audio.mp3');
  body.set('model', model);
  const whisper = /^(whisper-1|whisper-large-v3(-turbo)?)$/.test(model);
  const diarize = model === 'gpt-4o-transcribe-diarize';
  body.set('response_format', whisper ? 'verbose_json' : diarize ? 'diarized_json' : 'json');
  if (whisper) body.set('timestamp_granularities[]', 'segment');
  if (diarize) body.set('chunking_strategy', 'auto');
  if (language) body.set(/^gpt-transcribe(?:-|$)/.test(model) ? 'languages[]' : 'language', language);
  return body;
}

async function send(config, bytes) {
  const signal = AbortSignal.timeout(10 * 60_000);
  try {
    const response = await fetch(config.endpoint, {
      method: 'POST', body: uploadForm(config, bytes), signal,
      headers: config.key ? { Authorization: 'Bearer ' + config.key } : {},
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > MAX_RESPONSE) {
      await response.body?.cancel();
      if (!response.ok) throw new SpeechError('Speech API returned HTTP ' + response.status + '.');
      throw new SpeechError('Unexpected redirect or oversized speech response.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE) throw new SpeechError('Speech response exceeds 4 MiB.');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (signal.aborted) throw new SpeechError('Speech API request timed out.');
    if (error instanceof SpeechError) throw error;
    if (error instanceof SyntaxError) throw new SpeechError('Speech API returned invalid JSON.');
    throw new SpeechError('Speech API request failed. Check the endpoint and connection.');
  }
}

function cues(data, duration) {
  if (data?.error) throw new SpeechError('Speech API reported an error. Check the model and key.');
  const segments = Array.isArray(data?.segments) ? data.segments : [];
  const result = [];
  let previous = 0;
  for (const segment of segments) {
    if (typeof segment?.text !== 'string' || !segment.text.trim()) continue;
    const { start, end } = segment;
    const timed = Number.isFinite(start) && Number.isFinite(end) && start >= previous &&
      end > start && end <= duration + 0.25;
    if (timed) previous = start;
    result.push({ text: segment.text.trim(), startSec: timed ? start : null, endSec: timed ? end : null });
  }
  if (result.length) return result;
  if (typeof data?.text !== 'string' || !data.text.trim()) throw new SpeechError('Speech API returned no transcript.');
  // A whole untimed recording can exceed the review budget as a single item.
  // Keep sentences intact and never assign them guessed times.
  const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  let paragraph = '';
  for (const { segment } of sentences.segment(data.text.trim())) {
    if (paragraph && paragraph.length + segment.length > 1000) {
      result.push({ text: paragraph.trim(), startSec: null, endSec: null });
      paragraph = '';
    }
    paragraph += segment;
  }
  if (paragraph.trim()) result.push({ text: paragraph.trim(), startSec: null, endSec: null });
  return result;
}

export async function transcribeApi({ videoPath, provider, model, baseUrl, apiKey, language } = {}) {
  const config = settings({ provider, model, baseUrl, apiKey, language });
  const { bytes, duration } = await extract(videoPath);
  return cues(await send(config, bytes), duration);
}
