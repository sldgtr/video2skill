import path from 'node:path';
import { stat, readFile } from 'node:fs/promises';
import { execFileCapture } from './silent-exec.mjs';
import { selectKeyframeTimestamps } from './keyframe-extractor.mjs';

export async function readFrames({ videoPath, dir, info, extraction, subtitles, count = 3, executor = execFileCapture }) {
  if (!Number.isInteger(count) || count < 1 || count > 6) throw new Error('Select 1–6 frames.');
  let durationSec = info.durationSec;
  if (!durationSec) {
    try {
      const { stdout } = await executor(process.env.VIDEO2SKILL_FFPROBE_PATH || 'ffprobe', [
        '-v','error','-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm','-show_entries','format=duration','-of','csv=p=0',videoPath
      ], {timeoutMs: 12000, maxBuffer: 4096});
      const seconds = Number(stdout);
      if (Number.isFinite(seconds) && seconds > 0) durationSec = seconds;
    } catch { /* Timestamped speech is a useful fallback without ffprobe. */ }
  }
  durationSec ||= subtitles.at(-1)?.endSec || 0;
  const points = selectKeyframeTimestamps({ ...extraction, subtitles, durationSec, maxFrames: count });
  // Fill gaps in silent or sparsely narrated footage. Never imply a sample is
  // evidence for every interaction in the video.
  if (durationSec > 0) {
    for (let i = 0; i < count && points.length < count; i++) {
      const center = (i + 0.5) * durationSec / count;
      if (!points.some(p => Math.abs(p.timestampSec-center) < Math.min(2, durationSec/count/2)))
        points.push({ timestampSec: Math.floor(center*1000)/1000 });
    }
  }
  if (!points.length) points.push({timestampSec: 0});
  const frames = [];
  for (const { timestampSec } of points.sort((a,b) => a.timestampSec-b.timestampSec)) {
    const dest = path.join(dir, 'capture-' + frames.length + '.jpg');
    await executor(process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg', [
      '-nostdin','-v','error','-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm','-ss',String(timestampSec),'-i',videoPath,
      '-frames:v','1','-an','-vf',"scale='min(iw,1024)':'min(ih,768)':force_original_aspect_ratio=decrease",
      '-q:v','3','-n', dest
    ], { timeoutMs: 30000, windowsHide: true });
    const file = await stat(dest).catch(() => null);
    if (!file?.isFile() || !file.size) continue;
    if (file.size > 2 * 1024 * 1024) throw new Error('Frame exceeds 2 MiB.');
    frames.push({ timestampSec, mime: 'image/jpeg', data: (await readFile(dest)).toString('base64') });
  }
  if (!frames.length) throw new Error('No usable frames found. Check ffmpeg and the video.');
  return frames;
}
