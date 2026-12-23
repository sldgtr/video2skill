import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseSubtitle,
  parseVtt,
  parseSrt,
  parseJson3,
  parseBcc,
  parseSubtitleFile,
  normalizeCues,
  parseTimestamp,
  cleanSubtitleText,
} from '../src/index.mjs';
import { sampleVtt, sampleSrt, sampleJson3, sampleBcc } from './fixtures.mjs';

test('解析 WebVTT：跳过 NOTE/STYLE，去样式标签与实体，自动去重并合并重叠行', () => {
  const content = [
    'WEBVTT',
    '',
    'NOTE 这是注释',
    '',
    'STYLE',
    '::cue { color: white }',
    '',
    '1',
    '00:00:01.000 --> 00:00:03.000 align:start position:0%',
    '<v 旁白>大家好 &amp; 欢迎</v>',
    '',
    '2',
    '00:00:03.000 --> 00:00:05.000',
    '<v 旁白>大家好 &amp; 欢迎</v>',
    '',
    '00:00:05.500 --> 00:00:08.000',
    '今天讲 <c.color>ComfyUI</c>',
    '',
    '00:00:07.000 --> 00:00:09.000',
    '安装和配置',
  ].join('\n');
  const cues = parseVtt(content);
  assert.deepEqual(cues, [
    { startSec: 1, endSec: 5, text: '大家好 & 欢迎' },
    { startSec: 5.5, endSec: 9, text: '今天讲 ComfyUI\n安装和配置' },
  ]);
});

test('WebVTT 滚动字幕（后一条包含前一条）合并为更完整的一条', () => {
  const content = [
    'WEBVTT',
    '',
    '00:00:01.000 --> 00:00:02.500',
    'hello world',
    '',
    '00:00:02.000 --> 00:00:04.000',
    'hello world again',
  ].join('\n');
  assert.deepEqual(parseVtt(content), [
    { startSec: 1, endSec: 4, text: 'hello world again' },
  ]);
});

test('解析 SRT：兼容 BOM/CRLF，去重相邻重复行，合并时间重叠行', () => {
  const cues = parseSrt(sampleSrt);
  assert.deepEqual(cues, [
    { startSec: 0.5, endSec: 4, text: '第一步：安装 Python' },
    { startSec: 4, endSec: 8, text: '第二步：安装 ComfyUI\n打开 ComfyUI 文件夹' },
    { startSec: 9, endSec: 11.25, text: '运行 pip install torch' },
  ]);
});

test('解析 YouTube .json3：合并 segs、去掉空事件与重复事件', () => {
  assert.deepEqual(parseJson3(sampleJson3), [
    { startSec: 1, endSec: 3, text: '打开 GitHub' },
    { startSec: 3, endSec: 5, text: '运行 pip install torch' },
  ]);
});

test('解析 Bilibili .bcc：去重、合并重叠并还原字面量换行', () => {
  const cues = parseBcc(sampleBcc);
  assert.deepEqual(cues, [
    { startSec: 0.5, endSec: 4, text: '先把模型放到 ComfyUI 的 models 目录' },
    { startSec: 4, endSec: 7, text: '然后运行 python main.py\n最后打开浏览器访问' },
    { startSec: 10, endSec: 12, text: '第一行\n第二行' },
  ]);
});

test('parseSubtitle 自动识别格式与真实教程字幕', () => {
  const fromVtt = parseSubtitle(sampleVtt);
  assert.ok(fromVtt.length >= 8);
  assert.equal(fromVtt[0].text, '大家好，欢迎来到本期教程，今天带大家从零部署 ComfyUI 和 FLUX 模型。');

  const fromSrt = parseSubtitle(sampleSrt, { filename: 'lesson.srt' });
  assert.equal(fromSrt.length, 3);

  const fromJson3 = parseSubtitle(sampleJson3);
  assert.equal(fromJson3.length, 2);

  const fromBcc = parseSubtitle(sampleBcc, { format: 'bcc' });
  assert.equal(fromBcc.length, 3);

  const byFilename = parseSubtitle(sampleJson3, { filename: 'video.zh-Hans.json3' });
  assert.equal(byFilename[0].text, '打开 GitHub');
});

test('重复字幕合并后时间轴不交叉且按开始时间排序', () => {
  const cues = normalizeCues([
    { startSec: 5, endSec: 7, text: 'B' },
    { startSec: 0, endSec: 2, text: 'A' },
    { startSec: 2, endSec: 3, text: 'A' },
    { startSec: 1, endSec: 4, text: 'A 延长版' },
    { startSec: 5, endSec: 6, text: 'B' },
    { startSec: 6, endSec: 8, text: '  ' },
  ]);
  assert.deepEqual(cues, [
    { startSec: 0, endSec: 4, text: 'A 延长版' },
    { startSec: 5, endSec: 7, text: 'B' },
  ]);
  for (let i = 1; i < cues.length; i += 1) {
    assert.ok(cues[i].startSec >= cues[i - 1].endSec, '相邻字幕时间不应重叠');
  }
});

test('parseTimestamp 与 cleanSubtitleText 边界情况', () => {
  assert.equal(parseTimestamp('00:01:02.500'), 62.5);
  assert.equal(parseTimestamp('01:02,250'), 62.25);
  assert.equal(parseTimestamp('1:02:03'), 3723);
  assert.equal(parseTimestamp('00:99:00'), null);
  assert.equal(parseTimestamp('bad'), null);

  // 占位符 <YOUR_API_KEY> 不应被当成样式标签删掉
  assert.equal(cleanSubtitleText('<font color="#fff">运行</font> pip install &lt;YOUR_API_KEY&gt;'), '运行 pip install <YOUR_API_KEY>');
  assert.equal(cleanSubtitleText('<i>斜体</i> &nbsp; &quot;引号&quot;'), '斜体 "引号"');
});

test('parseSubtitleFile 按文件后缀读取并解析', async () => {
  const dir = await mkdtemp(path.join(process.cwd(), 'video2skill-sub-test-'));
  try {
    const file = path.join(dir, 'demo.bcc');
    await writeFile(file, sampleBcc, 'utf8');
    const cues = await parseSubtitleFile(file);
    assert.equal(cues.length, 3);
    assert.equal(cues[2].text, '第一行\n第二行');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('无法识别的字幕内容会报错', () => {
  assert.throws(() => parseSubtitle('这不是字幕'), /Expected VTT/);
});
