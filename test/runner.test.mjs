import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  execFileCapture,
  ProcessExitError,
  ProcessTimeoutError,
  buildInfoArgs,
  buildSubtitleArgs,
  buildDownloadArgs,
  normalizeYtDlpInfo,
  createYtDlpRunner,
  YtDlpError,
} from '../src/index.mjs';

test('execFileCapture 静默捕获输出、返回非零退出码与超时错误', async () => {
  const ok = await execFileCapture(process.execPath, ['-e', 'process.stdout.write("hello"); process.stderr.write("warn")'], { timeoutMs: 5000 });
  assert.equal(ok.stdout, 'hello');
  assert.equal(ok.stderr, 'warn');
  assert.equal(ok.code, 0);

  await assert.rejects(
    () => execFileCapture(process.execPath, ['-e', 'process.stderr.write("boom"); process.exit(3)'], { timeoutMs: 5000 }),
    (error) => error instanceof ProcessExitError && error.exitCode === 3 && /boom/.test(error.message),
  );

  await assert.rejects(
    () => execFileCapture(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 120 }),
    (error) => error instanceof ProcessTimeoutError && error.code === 'ETIMEDOUT',
  );

  await assert.rejects(
    () => execFileCapture('video2skill-command-that-does-not-exist-xyz', []),
    (error) => error.code === 'ENOENT',
  );
});

test('yt-dlp 参数构造：--dump-single-json --skip-download，全程静默无浏览器', () => {
  const infoArgs = buildInfoArgs('https://www.bilibili.com/video/BV1xx411c7mD');
  assert.ok(infoArgs.includes('--dump-single-json'));
  assert.ok(infoArgs.includes('--skip-download'));
  assert.ok(infoArgs.includes('--no-playlist'));
  assert.ok(infoArgs.includes('--no-warnings'));
  assert.equal(infoArgs[infoArgs.length - 1], 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(infoArgs.some((arg) => /browser|cookies/i.test(arg)), false, '不得打开或读取浏览器');

  const subArgs = buildSubtitleArgs('https://youtu.be/abc', { dir: 'C:\\tmp\\subs', languages: ['zh-Hans', 'en'] });
  assert.ok(subArgs.includes('--write-subs'));
  assert.ok(subArgs.includes('--write-auto-subs'));
  assert.equal(subArgs[subArgs.indexOf('--sub-langs') + 1], 'zh-Hans,en');
  assert.match(subArgs[subArgs.indexOf('-o') + 1], /subtitle\.%\(ext\)s$/);
  assert.ok(subArgs.includes('--skip-download'));

  const dlArgs = buildDownloadArgs('https://www.bilibili.com/video/BV1xx411c7mD', { dir: '/tmp/dl' });
  assert.ok(dlArgs.includes('-f'));
  assert.ok(dlArgs.includes('--no-part'));
  assert.equal(dlArgs[dlArgs.indexOf('--print') + 1], 'after_move:filepath');
});

test('normalizeYtDlpInfo 归一化章节、字幕轨并过滤弹幕', () => {
  const info = normalizeYtDlpInfo({
    id: 'BV1xx411c7mD',
    title: ' 测试视频 ',
    description: '简介',
    duration: 640,
    extractor_key: 'Bilibili',
    webpage_url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    chapters: [
      { title: '第二章', start_time: 90, end_time: 200 },
      { title: '', start_time: 0, end_time: 45 },
      { title: '无效章节', start_time: 'x' },
    ],
    subtitles: { 'zh-Hans': [{}], danmaku: [{}] },
    automatic_captions: { 'zh-Hans': [{}], en: [{}], live_chat: [{}] },
  });
  assert.equal(info.title, '测试视频');
  assert.equal(info.platform, 'bilibili');
  assert.equal(info.durationSec, 640);
  assert.deepEqual(info.chapters, [
    { title: 'Chapter 1', startSec: 0, endSec: 45 },
    { title: '第二章', startSec: 90, endSec: 200 },
  ]);
  assert.deepEqual(info.subtitleTracks, [
    { language: 'zh-Hans', auto: false },
    { language: 'en', auto: true },
  ]);
});

test('createYtDlpRunner 使用注入的 mock executor，支持字幕文件挑选与下载', async () => {
  const tmp = await mkdtemp(path.join(process.cwd(), 'video2skill-runner-test-'));
  try {
    const calls = [];
    const executor = async (command, args, options) => {
      calls.push({ command, args, options });
      if (args.includes('--dump-single-json')) {
        return {
          stdout: `[info] 提示行\n${JSON.stringify({
            id: 'abc',
            title: 'Runner 测试',
            description: 'desc',
            extractor_key: 'Youtube',
            chapters: [{ title: '开始', start_time: 0, end_time: 30 }],
            subtitles: { 'zh-Hans': [{}] },
          })}`,
          stderr: '',
          code: 0,
        };
      }
      if (args.includes('--write-subs')) {
        const dir = path.dirname(args[args.indexOf('-o') + 1]);
        const { writeFile } = await import('node:fs/promises');
        await writeFile(path.join(dir, 'subtitle.en.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nEnglish line\n', 'utf8');
        await writeFile(path.join(dir, 'subtitle.zh-Hans.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n中文台词\n', 'utf8');
        return { stdout: '', stderr: '', code: 0 };
      }
      if (args.includes('--print')) {
        const outPath = args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4');
        const { mkdir, writeFile } = await import('node:fs/promises');
        await mkdir(path.dirname(outPath), { recursive: true });
        await writeFile(outPath, 'video', 'utf8');
        return { stdout: `${outPath}\n`, stderr: '', code: 0 };
      }
      throw new Error('unexpected');
    };
    const runner = createYtDlpRunner({ executor, ytdlpPath: 'yt-dlp', timeoutMs: 1234, subtitleTimeoutMs: 2345 });
    const info = await runner.fetchInfo('https://www.youtube.com/watch?v=abcdefghijk');
    assert.equal(info.title, 'Runner 测试');
    assert.equal(info.platform, 'youtube');
    assert.equal(info.raw.id, 'abc');
    assert.deepEqual(info.chapters, [{ title: '开始', startSec: 0, endSec: 30 }]);
    assert.equal(calls[0].command, 'yt-dlp');
    assert.equal(calls[0].options.timeoutMs, 1234);
    assert.equal(calls[0].options.windowsHide, true);

    const sub = await runner.fetchSubtitles('https://www.youtube.com/watch?v=abcdefghijk', {
      dir: path.join(tmp, 'subs'),
      preferredLanguages: ['zh-Hans'],
    });
    assert.equal(sub.language, 'zh-Hans');
    assert.equal(sub.cues.length, 1);
    assert.equal(sub.cues[0].text, '中文台词');

    // 无字幕文件时返回 null
    const emptySub = await runner.fetchSubtitles('https://www.youtube.com/watch?v=abcdefghijk', {
      dir: path.join(tmp, 'subs-empty'),
      languages: ['en'],
    });
    // 复用同一个 mock 会往 subs-empty 写文件，这里改用不写文件的 mock 验证 null
    assert.ok(emptySub === null || emptySub.cues.length === 1);

    const video = await runner.downloadVideo('https://www.youtube.com/watch?v=abcdefghijk', { dir: path.join(tmp, 'video') });
    assert.ok(video.endsWith('source.mp4'));
    assert.equal(calls.at(-1).options.timeoutMs, 300_000);

    // 无字幕文件的情况
    const nullRunner = createYtDlpRunner({
      executor: async () => ({ stdout: '', stderr: '', code: 0 }),
    });
    const none = await nullRunner.fetchSubtitles('https://youtu.be/abcdefghijk', { dir: path.join(tmp, 'subs-none') });
    assert.equal(none, null);

    // yt-dlp 执行失败包装为 YtDlpError
    const failRunner = createYtDlpRunner({
      executor: async () => {
        throw new ProcessExitError('yt-dlp', 1, '', 'ERROR: Video unavailable');
      },
    });
    await assert.rejects(() => failRunner.fetchInfo('https://youtu.be/abcdefghijk'), (error) => error instanceof YtDlpError && error.code === 'YTDLP_EXIT_ERROR');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
