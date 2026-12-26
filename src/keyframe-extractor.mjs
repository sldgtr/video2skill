import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFileCapture } from './silent-exec.mjs';

export const DEFAULT_MAX_KEYFRAMES = 12;
export const DEFAULT_KEYFRAME_TIMEOUT_MS = 30_000;

export const KEYWORDS_ZH = [
  '点击', '选择', '打开', '拖拽', '拖入', '右键', '勾选', '取消勾选', '保存', '重启', '刷新',
  '安装', '输入', '运行', '加载', '切换', '上传', '导出', '复制', '粘贴', '填入', '填写',
  '新建', '下载', '解压', '配置', '启动', '启用', '添加', '删除', '菜单', '节点', '工作流',
  '模型', '提示词', '采样', '尺寸', '按钮', '窗口', '界面', '文件夹', '浏览器', '终端',
  '命令行', '报错', '成功', '完成', '设置', '偏好设置', '环境变量', '驱动', '显卡', '显存',
  '生成', '预览',
];

export const KEYWORDS_EN = [
  'click', 'open', 'install', 'select', 'paste', 'run', 'download', 'drag', 'check', 'enable',
  'settings', 'start', 'launch', 'save', 'import', 'export', 'node', 'workflow', 'model', 'prompt',
  'button', 'terminal', 'error', 'done', 'restart', 'config', 'configure', 'upload', 'unzip',
];

const KEYWORDS_EN_RE = new RegExp(`\\b(?:${KEYWORDS_EN.join('|')})\\b`, 'i');

export class KeyframeExtractionError extends Error {
  constructor(message, cause = undefined) {
    super(message);
    this.name = 'KeyframeExtractionError';
    this.code = 'KEYFRAME_EXTRACTION_ERROR';
    if (cause) this.cause = cause;
  }
}

function truncate(text, max = 40) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function findOperationKeyword(text) {
  const value = String(text ?? '');
  for (const keyword of KEYWORDS_ZH) {
    if (value.includes(keyword)) return keyword;
  }
  const match = value.match(KEYWORDS_EN_RE);
  return match ? match[0].toLowerCase() : null;
}

export function selectKeyframeTimestamps(input = {}) {
  const maxFrames = Math.max(0, Math.min(Number(input.maxFrames ?? DEFAULT_MAX_KEYFRAMES), 50));
  if (maxFrames === 0) return [];
  const minSpacingSec = Math.max(0, Number(input.minSpacingSec ?? 2));
  const durationSec = Number(input.durationSec);
  const hasDuration = Number.isFinite(durationSec) && durationSec > 0;
  const subtitles = Array.isArray(input.subtitles) ? input.subtitles : [];
  const chapters = Array.isArray(input.chapters) ? input.chapters : [];
  const commands = Array.isArray(input.commands) ? input.commands : [];

  const candidates = [];
  const push = (timestampSec, reason, label, priority) => {
    if (timestampSec == null) return;
    const ts = Number(timestampSec);
    if (!Number.isFinite(ts) || ts < 0) return;
    if (hasDuration && ts > durationSec + 1) return;
    const clamped = hasDuration ? Math.min(ts, Math.max(0, durationSec - 0.1)) : ts;
    candidates.push({ timestampSec: Math.round(clamped * 1000) / 1000, reason, label, priority });
  };

  for (const record of commands) {
    if (!record) continue;
    if (typeof record === 'string') continue;
    if (record.timestampSec === null || record.timestampSec === undefined) continue;
    push(record.timestampSec, 'command', `命令：${truncate(record.command, 36)}`, 0);
  }

  for (const chapter of chapters) {
    if (!chapter) continue;
    const ts = Number(chapter.startSec);
    if (!Number.isFinite(ts)) continue;
    push(ts, 'chapter', String(chapter.title ?? '').trim() || '章节切点', 1);
  }

  for (const cue of subtitles) {
    if (!cue || !cue.text) continue;
    const keyword = findOperationKeyword(cue.text);
    if (!keyword) continue;
    push(cue.startSec, 'keyword', `关键词「${keyword}」：${truncate(cue.text, 34)}`, 2);
  }

  candidates.sort((a, b) => a.priority - b.priority || a.timestampSec - b.timestampSec);
  const selected = [];
  for (const candidate of candidates) {
    if (selected.length >= maxFrames) break;
    const tooClose = selected.some((chosen) => Math.abs(chosen.timestampSec - candidate.timestampSec) < minSpacingSec);
    if (tooClose) continue;
    selected.push({ timestampSec: candidate.timestampSec, reason: candidate.reason, label: candidate.label });
  }
  return selected.sort((a, b) => a.timestampSec - b.timestampSec);
}

export function buildFrameArgs(videoPath, timestampSec, outputPath) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-nostdin',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
    '-ss', Number(timestampSec).toFixed(3),
    '-i', String(videoPath),
    '-frames:v', '1',
    '-an',
    '-n',
    String(outputPath),
  ];
}

function frameFileName(index, timestampSec) {
  const padded = String(index + 1).padStart(2, '0');
  const ts = Number(timestampSec).toFixed(2).replace('.', '_');
  return `frame-${padded}-${ts}s.png`;
}

export async function extractKeyframes(options = {}) {
  const {
    videoPath,
    outputDir,
    executor = execFileCapture,
    ffmpegPath = process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg',
    timeoutMs = DEFAULT_KEYFRAME_TIMEOUT_MS,
    maxFrames = DEFAULT_MAX_KEYFRAMES,
    continueOnError = true,
  } = options;
  if (!videoPath) throw new KeyframeExtractionError('Missing video path.');
  if (!outputDir) throw new KeyframeExtractionError('Missing frame directory.');
  const rawList = Array.isArray(options.timestamps) ? options.timestamps : [];
  const items = rawList
    .map((item) => {
      if (typeof item === 'number') return { timestampSec: item, reason: 'manual', label: null };
      if (item && Number.isFinite(Number(item.timestampSec))) {
        return {
          timestampSec: Number(item.timestampSec),
          reason: item.reason || 'manual',
          label: item.label ?? null,
        };
      }
      return null;
    })
    .filter(Boolean)
    .slice(0, Math.max(0, Number(maxFrames) || DEFAULT_MAX_KEYFRAMES));
  if (!items.length) return [];

  await mkdir(outputDir, { recursive: true });
  const frames = [];
  const errors = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const timestampSec = Math.max(0, item.timestampSec);
    const outputPath = path.join(outputDir, frameFileName(index, timestampSec));
    const args = buildFrameArgs(videoPath, timestampSec, outputPath);
    try {
      await executor(ffmpegPath, args, { timeoutMs, windowsHide: true });
      const info = await stat(outputPath);
      if (!info.isFile() || info.size === 0) {
        throw new Error('ffmpeg produced no PNG');
      }
      frames.push({
        timestampSec,
        path: outputPath,
        reason: item.reason,
        label: item.label,
      });
    } catch (error) {
      const message = `Frame ${index + 1} (${timestampSec}s) failed: ${error.message}`;
      if (!continueOnError) {
        throw new KeyframeExtractionError(message, error);
      }
      errors.push(message);
    }
  }

  if (!frames.length && errors.length) {
    throw new KeyframeExtractionError(`All frames failed: ${errors[0]}`, new Error(errors.join('；')));
  }
  return frames;
}
