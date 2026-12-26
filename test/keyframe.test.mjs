import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  selectKeyframeTimestamps,
  extractKeyframes,
  buildFrameArgs,
  KeyframeExtractionError,
} from '../src/index.mjs';

function createMockFfmpeg({ failAfter = Infinity } = {}) {
  const calls = [];
  let count = 0;
  const executor = async (command, args, options) => {
    calls.push({ command, args, options });
    count += 1;
    if (count > failAfter) throw new Error('mock ffmpeg failure');
    const outPath = args[args.length - 1];
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    return { stdout: '', stderr: '', code: 0 };
  };
  return { executor, calls };
}

test('selectKeyframeTimestamps 只挑章节切点与命令/操作关键词时间点并控制上限', () => {
  const chapters = [
    { title: '开场', startSec: 0 },
    { title: '安装', startSec: 60 },
    { title: '配置', startSec: 120 },
    { title: '生成', startSec: 180 },
  ];
  const commands = [
    { command: 'pip install torch', timestampSec: 30 },
    { command: 'python main.py', timestampSec: 61 },
    { command: 'winget install Git.Git', timestampSec: 121 },
  ];
  const subtitles = [
    { startSec: 10, endSec: 12, text: '点击这里打开设置' },
    { startSec: 31, endSec: 33, text: '输入模型名称' },
    { startSec: 62.5, endSec: 64, text: '选择对应文件夹' },
    { startSec: 90, endSec: 92, text: '等待加载完成' },
    { startSec: 122, endSec: 124, text: '点击保存按钮' },
    { startSec: 200, endSec: 202, text: '查看生成结果' },
    { startSec: 210, endSec: 212, text: '今天天气真不错，随便聊聊天。' },
  ];
  const selected = selectKeyframeTimestamps({ chapters, commands, subtitles, maxFrames: 12, minSpacingSec: 2 });
  assert.deepEqual(selected.map((item) => item.timestampSec), [0, 10, 30, 61, 90, 121, 180, 200]);
  assert.deepEqual(selected.map((item) => item.reason), ['chapter', 'keyword', 'command', 'command', 'keyword', 'command', 'chapter', 'keyword']);
  assert.ok(selected.some((item) => item.label.includes('pip install torch')));
  assert.ok(selected.some((item) => item.label.includes('章节') || item.label === '生成'));
  // 任意两帧间距不小于 2 秒（相邻时间点没有落在 2 秒内）
  for (let i = 1; i < selected.length; i += 1) {
    assert.ok(selected[i].timestampSec - selected[i - 1].timestampSec >= 2);
  }

  // 上限 12 张（默认）与显式上限
  const manyChapters = Array.from({ length: 30 }, (_, index) => ({ title: `章节 ${index + 1}`, startSec: index * 10 }));
  const capped = selectKeyframeTimestamps({ chapters: manyChapters, commands: [], subtitles: [] });
  assert.equal(capped.length, 12);
  assert.equal(selectKeyframeTimestamps({ chapters: manyChapters, commands: [], subtitles: [], maxFrames: 5 }).length, 5);
  assert.deepEqual(selectKeyframeTimestamps({ chapters: manyChapters, commands: [], subtitles: [], maxFrames: 0 }), []);

  // 超出视频时长的时间点被过滤
  const bounded = selectKeyframeTimestamps({
    chapters: [{ title: '片头', startSec: 0 }, { title: '不存在', startSec: 500 }],
    commands: [{ command: 'pip install a', timestampSec: 40 }, { command: 'pip install b', timestampSec: 600 }],
    subtitles: [],
    durationSec: 100,
  });
  assert.deepEqual(bounded.map((item) => item.timestampSec), [0, 40]);
});

test('selectKeyframeTimestamps 命令优先，上限优先保留命令时间点', () => {
  const selected = selectKeyframeTimestamps({
    chapters: [{ title: '一', startSec: 0 }, { title: '二', startSec: 60 }, { title: '三', startSec: 120 }],
    commands: [
      { command: 'pip install torch', timestampSec: 30 },
      { command: 'git clone url', timestampSec: 61 },
      { command: 'python main.py', timestampSec: 121 },
    ],
    subtitles: [],
    maxFrames: 3,
  });
  assert.deepEqual(selected.map((item) => item.timestampSec), [30, 61, 121]);
  assert.ok(selected.every((item) => item.reason === 'command'));
});

test('buildFrameArgs 生成静默 ffmpeg 抽帧参数', () => {
  const args = buildFrameArgs('D:\\Videos\\demo.mp4', 12.3456, 'D:\\frames\\a.png');
  assert.deepEqual(args, [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
    '-ss', '12.346', '-i', 'D:\\Videos\\demo.mp4',
    '-frames:v', '1', '-an', '-n', 'D:\\frames\\a.png',
  ]);
});

test('extractKeyframes 调用 mock ffmpeg 按时间戳生成 PNG 并遵守上限', async () => {
  const dir = await mkdtemp(path.join(process.cwd(), 'video2skill-keyframe-test-'));
  try {
    const mock = createMockFfmpeg();
    const frames = await extractKeyframes({
      videoPath: 'D:\\Videos\\demo.mp4',
      timestamps: [
        0,
        12.34,
        { timestampSec: 30, reason: 'chapter', label: '第二章' },
        { timestampSec: 45, reason: 'command', label: '命令：pip install' },
      ],
      outputDir: dir,
      executor: mock.executor,
      ffmpegPath: 'ffmpeg',
      maxFrames: 3,
    });
    assert.equal(frames.length, 3);
    assert.equal(mock.calls.length, 3);
    assert.deepEqual(frames.map((frame) => frame.timestampSec), [0, 12.34, 30]);
    assert.equal(frames[0].reason, 'manual');
    assert.equal(frames[2].reason, 'chapter');
    assert.equal(frames[2].label, '第二章');

    const files = await readdir(dir);
    assert.deepEqual(files.sort(), ['frame-01-0_00s.png', 'frame-02-12_34s.png', 'frame-03-30_00s.png']);
    for (let i = 0; i < frames.length; i += 1) {
      const bytes = await readFile(frames[i].path);
      assert.equal(bytes[0], 0x89);
      const call = mock.calls[i];
      assert.equal(call.command, 'ffmpeg');
      assert.equal(call.options.windowsHide, true);
      assert.equal(call.options.timeoutMs, 30_000);
      assert.equal(call.args[call.args.indexOf('-ss') + 1], [0, 12.34, 30][i].toFixed(3));
      assert.ok(call.args.includes('-nostdin'));
    }

    // 空时间戳列表不调用 ffmpeg
    const emptyMock = createMockFfmpeg();
    assert.deepEqual(await extractKeyframes({ videoPath: 'x.mp4', timestamps: [], outputDir: dir, executor: emptyMock.executor }), []);
    assert.equal(emptyMock.calls.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('extractKeyframes 单帧失败时继续，全部失败时抛错', async () => {
  const dir = await mkdtemp(path.join(process.cwd(), 'video2skill-keyframe-fail-'));
  try {
    const partial = createMockFfmpeg({ failAfter: 1 });
    const frames = await extractKeyframes({
      videoPath: 'demo.mp4',
      timestamps: [1, 2, 3],
      outputDir: path.join(dir, 'partial'),
      executor: partial.executor,
      continueOnError: true,
    });
    assert.equal(frames.length, 1);
    assert.equal(frames[0].timestampSec, 1);

    const failing = createMockFfmpeg({ failAfter: 0 });
    await assert.rejects(
      () => extractKeyframes({ videoPath: 'demo.mp4', timestamps: [1, 2], outputDir: path.join(dir, 'all-fail'), executor: failing.executor, continueOnError: true }),
      (error) => error instanceof KeyframeExtractionError && /All frames failed/.test(error.message),
    );
    await assert.rejects(
      () => extractKeyframes({ videoPath: 'demo.mp4', timestamps: [1, 2], outputDir: path.join(dir, 'strict'), executor: failing.executor, continueOnError: false }),
      (error) => error instanceof KeyframeExtractionError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
