import path from 'node:path';
import { stat, readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileCapture } from './silent-exec.mjs';
import { selectKeyframeTimestamps } from './keyframe-extractor.mjs';
import { BYTES, FPS, SIZE, needsDetail, scanPlan, selectScenes } from './scenes.mjs';

const local = ['-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm'];
const ffmpeg = () => process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg';
function input(file, seconds) {
  return ['-nostdin','-v','error','-filter_threads','1','-threads','2', ...local,
    '-ss',String(seconds),'-i',file,'-map','0:V:0','-an','-sn','-dn','-threads','1'];
}

function timedPoints(extraction, subtitles, durationSec, count) {
  const points = selectKeyframeTimestamps({ ...extraction, subtitles, durationSec, maxFrames: count });
  if (durationSec > 0) {
    for (let i = 0; i < count && points.length < count; i++) {
      const center = (i + 0.5) * durationSec / count;
      if (!points.some(p => Math.abs(p.timestampSec-center) < Math.min(2, durationSec/count/2)))
        points.push({ timestampSec: Math.floor(center*1000)/1000, reason: 'coverage' });
    }
  }
  if (!points.length) points.push({ timestampSec: 0, reason: 'first frame' });
  return points.sort((a,b) => a.timestampSec-b.timestampSec);
}

async function previews(videoPath, dest, { start, length, step }, timeoutMs, executor, warn) {
  if (timeoutMs <= 0) throw new Error('Scan timeout');
  const limit = step ? Math.ceil(length / step) : Math.ceil(length * FPS);
  const rate = step ? `1/${step}` : FPS;
  // Stream only capped, downscaled raw pixels to disk. The executor treats stdout as UTF-8.
  await executor(ffmpeg(), [
    ...input(videoPath, start), '-t',String(length),'-frames:v',String(limit),'-fs',String(limit * BYTES),
    '-vf',`fps=${rate}:start_time=0:round=up,scale=${SIZE}:flags=area`,
    '-pix_fmt','rgb24','-f','rawvideo','-n',dest
  ], { timeoutMs, maxBuffer: 8192, windowsHide: true });
  const file = await stat(dest);
  const count = file.size / BYTES;
  if (!file.isFile() || !Number.isInteger(count) || !count || count > limit || count < limit - 1)
    throw new Error('Invalid or incomplete preview data');
  // A partial final interval may legitimately round down. Losing a full
  // sample still matters on a one-second clip. Keep the other valid frames.
  const whole = Math.floor(step ? length / step : length * FPS);
  if (count < whole) warn('A complete preview interval was missing. Check the original video for brief actions.');
  const bytes = await readFile(dest);
  return Array.from({ length: count }, (_,i) => ({
    timestampSec: Math.round((start + i * (step ?? 1 / FPS)) * 1000) / 1000,
    step: step ?? 1 / FPS, pixels: bytes.subarray(i * BYTES, (i+1) * BYTES)
  }));
}

async function scan(videoPath, dir, durationSec, extraction, subtitles, maxFrames, executor, warn, compact) {
  const { hints, windows, survey } = scanPlan(durationSec, extraction, subtitles);
  const scratch = await mkdtemp(path.join(dir, 'scan-'));
  const deadline = Date.now() + 45000;
  let samples = [];
  try {
    if (survey) {
      try {
        samples = await previews(videoPath, path.join(scratch, 'survey.rgb'), survey, 25000, executor, warn);
      } catch {
        warn('Full timeline scan failed or timed out. Sampling limited windows only. Actions outside them can be missed.');
      }
    }
    const detail = samples.length ? windows.filter(w => needsDetail(w, hints, samples)) : windows;
    for (const [i, window] of detail.entries()) {
      try {
        const dense = await previews(videoPath, path.join(scratch, i + '.rgb'), window, deadline - Date.now(), executor, warn);
        // Prefer the denser observations at overlapping times.
        const end = dense.at(-1).timestampSec + 1 / FPS;
        samples = samples.filter(s => s.timestampSec < window.start || s.timestampSec >= end);
        samples.push(...dense);
      } catch (error) {
        if (!samples.length) throw error;
        warn('Detailed scene scan incomplete. Some brief actions may be missing.');
        break;
      }
    }
    samples.sort((a,b) => a.timestampSec - b.timestampSec);
    return selectScenes(samples, hints, durationSec, maxFrames, compact);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function readFrames({ videoPath, dir, info = {}, extraction = {}, subtitles = [], count = 3,
  maxFrames, compactFrames = false, highDetail = false, warn = () => {}, executor = execFileCapture }) {
  const auto = count === 'auto';
  const compact = compactFrames === true && maxFrames === undefined;
  if (maxFrames === undefined) maxFrames = compact ? 12 : 18;
  if (!auto && (!Number.isInteger(count) || count < 1 || count > 6)) throw new Error('Select 1–6 frames.');
  if (auto && (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 36))
    throw new Error('Select a maximum of 1–36 frames.');
  for (const name of [videoPath, dir]) {
    if (!name || /^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(name) && !/^[a-z]:[\\/]/i.test(name))
      throw new Error('Local file paths required.');
  }
  videoPath = path.resolve(videoPath);
  dir = path.resolve(dir);
  let durationSec = Number(info.durationSec);
  if (!(Number.isFinite(durationSec) && durationSec > 0)) {
    durationSec = 0;
    try {
      const { stdout } = await executor(process.env.VIDEO2SKILL_FFPROBE_PATH || 'ffprobe', [
        '-v','error',...local,'-show_entries','format=duration','-of','csv=p=0',videoPath
      ], {timeoutMs: 12000, maxBuffer: 4096, windowsHide: true});
      const seconds = Number(stdout);
      if (Number.isFinite(seconds) && seconds > 0) durationSec = seconds;
    } catch { /* Timestamped speech is a useful fallback without ffprobe. */ }
  }
  let points;
  if (auto && durationSec) {
    try {
      points = await scan(videoPath, dir, durationSec, extraction, subtitles, maxFrames, executor, warn, compact);
    } catch {
      warn('Scene scan failed or was incomplete. Using cue and time samples without visual deduplication.');
    }
  } else if (auto) {
    warn('Video duration unavailable. Using timestamp hints or the first frame without a scene scan.');
  }
  points ??= timedPoints(extraction, subtitles, durationSec || subtitles.at(-1)?.endSec || 0,
    auto ? Math.min(6, maxFrames) : count);
  const frames = [];
  const deadline = Date.now() + 90000;
  for (const [i, { timestampSec, reason }] of points.entries()) {
    const dest = path.join(dir, 'capture-' + i + '.jpg');
    const timeoutMs = auto ? Math.min(30000, deadline - Date.now()) : 30000;
    if (timeoutMs <= 0) {
      warn('Frame extraction time limit reached. Some frames were skipped.');
      break;
    }
    await executor(ffmpeg(), [
      ...input(videoPath, timestampSec), '-frames:v','1',
      '-vf', highDetail ? "scale='min(iw,1280)':'min(ih,1280)':force_original_aspect_ratio=decrease"
        : "scale='min(iw,1024)':'min(ih,768)':force_original_aspect_ratio=decrease",
      '-q:v','3','-c:v','mjpeg','-f','image2pipe','-n', dest
    ], { timeoutMs, maxBuffer: 8192, windowsHide: true });
    const file = await stat(dest).catch(() => null);
    if (!file?.isFile() || !file.size) {
      if (auto) warn(`No frame at ${timestampSec}s. Sample skipped.`);
      continue;
    }
    if (file.size > 2 * 1024 * 1024) throw new Error('Frame exceeds 2 MiB.');
    frames.push({ timestampSec, reason, mime: 'image/jpeg', data: (await readFile(dest)).toString('base64') });
  }
  if (!frames.length) throw new Error('No usable frames found. Check ffmpeg and the video.');
  return frames;
}
