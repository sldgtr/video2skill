import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  parseVideoSource,
  parseTimeParam,
  isLocalVideoPath,
  isSupportedVideoSource,
  VideoSourceError,
  LOCAL_VIDEO_EXTENSIONS,
} from '../src/index.mjs';

test('识别 B站 BV 链接并规范化（保留分 P，剥离追踪参数）', () => {
  const source = parseVideoSource('https://www.bilibili.com/video/BV1xx411c7mD/?p=2&spm_id_from=333.999&vd_source=abc&t=90s');
  assert.equal(source.platform, 'bilibili');
  assert.equal(source.sourceType, 'video-url');
  assert.equal(source.videoId, 'BV1xx411c7mD');
  assert.equal(source.page, 2);
  assert.equal(source.startSec, 90);
  assert.equal(source.canonicalUrl, 'https://www.bilibili.com/video/BV1xx411c7mD?p=2');
  assert.equal(source.sourceUrl, source.canonicalUrl);
  assert.equal(source.isShortLink, false);
});

test('识别 B站 av 号与无协议头链接', () => {
  const av = parseVideoSource('https://m.bilibili.com/video/av170001?t=30');
  assert.equal(av.platform, 'bilibili');
  assert.equal(av.videoId, 'av170001');
  assert.equal(av.canonicalUrl, 'https://www.bilibili.com/video/av170001');
  assert.equal(av.startSec, 30);

  const bare = parseVideoSource('www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(bare.platform, 'bilibili');
  assert.equal(bare.videoId, 'BV1xx411c7mD');
});

test('识别 b23.tv / bili2233.cn 短链', () => {
  const short = parseVideoSource('https://b23.tv/AbCdEf1');
  assert.equal(short.platform, 'bilibili');
  assert.equal(short.isShortLink, true);
  assert.equal(short.shortCode, 'AbCdEf1');
  assert.equal(short.videoId, null);
  assert.equal(short.sourceUrl, 'https://b23.tv/AbCdEf1');

  const noScheme = parseVideoSource('b23.tv/XyZ987');
  assert.equal(noScheme.platform, 'bilibili');
  assert.equal(noScheme.isShortLink, true);
  assert.equal(noScheme.shortCode, 'XyZ987');

  const bili2233 = parseVideoSource('https://www.bili2233.cn/9a8b7c');
  assert.equal(bili2233.platform, 'bilibili');
  assert.equal(bili2233.isShortLink, true);
  assert.equal(bili2233.sourceUrl, 'https://bili2233.cn/9a8b7c');
});

test('识别 YouTube watch / youtu.be / shorts 链接并规范化', () => {
  const watch = parseVideoSource('https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=90s');
  assert.equal(watch.platform, 'youtube');
  assert.equal(watch.videoId, 'dQw4w9WgXcQ');
  assert.equal(watch.canonicalUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(watch.startSec, 90);

  const short = parseVideoSource('https://youtu.be/dQw4w9WgXcQ?si=xyz');
  assert.equal(short.platform, 'youtube');
  assert.equal(short.videoId, 'dQw4w9WgXcQ');
  assert.equal(short.sourceUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  const shorts = parseVideoSource('https://www.youtube.com/shorts/abcDEF12345');
  assert.equal(shorts.platform, 'youtube');
  assert.equal(shorts.videoId, 'abcDEF12345');
  assert.equal(shorts.kind, 'shorts');

  const noScheme = parseVideoSource('youtube.com/watch?v=abcDEF12345');
  assert.equal(noScheme.platform, 'youtube');
  assert.equal(noScheme.videoId, 'abcDEF12345');
});

test('识别本地视频文件路径（Windows / 相对路径 / file URL）', () => {
  const win = parseVideoSource('D:\\Videos\\demo.MP4');
  assert.equal(win.platform, 'local');
  assert.equal(win.sourceType, 'local');
  assert.equal(win.localPath, path.resolve('D:\\Videos\\demo.MP4'));
  assert.equal(win.extension, '.mp4');
  assert.equal(win.fileName, 'demo.MP4');

  const quoted = parseVideoSource('"./clips/教程录屏.mkv"', { cwd: 'D:\\work' });
  assert.equal(quoted.platform, 'local');
  assert.equal(quoted.localPath, path.resolve('D:\\work', './clips/教程录屏.mkv'));

  const webm = parseVideoSource('file:///D:/Videos/clip.webm');
  assert.equal(webm.platform, 'local');
  assert.ok(webm.localPath.toLowerCase().endsWith('clip.webm'));

  for (const ext of LOCAL_VIDEO_EXTENSIONS) {
    assert.equal(isLocalVideoPath(`C:\\tmp\\a${ext}`), true);
  }
  assert.equal(isLocalVideoPath('https://example.com/a.mp4'), false);
  assert.equal(parseVideoSource('C:\\tmp\\a.mov').platform, 'local');
});

test('不支持的链接或空输入抛出带错误码的 VideoSourceError', () => {
  assert.throws(() => parseVideoSource('ftp://example.com/watch?v=1'), (error) => {
    assert.ok(error instanceof VideoSourceError);
    assert.equal(error.code, 'UNSUPPORTED_VIDEO_SOURCE');
    return true;
  });
  assert.throws(() => parseVideoSource('   '), (error) => error.code === 'EMPTY_VIDEO_SOURCE');
  assert.throws(() => parseVideoSource('https://www.bilibili.com/video/xx123'), (error) => error.code === 'INVALID_BILIBILI_URL');
  assert.throws(() => parseVideoSource('https://www.youtube.com/watch?v='), (error) => error.code === 'INVALID_YOUTUBE_URL');
  assert.throws(() => parseVideoSource('not-a-video'), (error) => error.code === 'UNSUPPORTED_VIDEO_SOURCE');
});

test('辅助函数：时间参数解析与支持判断', () => {
  assert.equal(parseTimeParam('90'), 90);
  assert.equal(parseTimeParam('90s'), 90);
  assert.equal(parseTimeParam('1h2m3s'), 3723);
  assert.equal(parseTimeParam('1m30s'), 90);
  assert.equal(parseTimeParam('abc'), null);
  assert.equal(parseTimeParam(null), null);

  assert.equal(isSupportedVideoSource('https://b23.tv/abc'), true);
  assert.equal(isSupportedVideoSource('D:\\a\\b.webm'), true);
  assert.equal(isSupportedVideoSource('https://vimeo.com/123'), true);
});
