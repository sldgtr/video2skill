import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { speechProviders, transcribeApi } from '../src/speech-api.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'v2s-api-'));
  const videoPath = path.join(dir, '--private & lesson.mp4');
  await writeFile(videoPath, 'offline fixture');
  const original = process.env;
  process.env = {};
  t.after(async () => {
    process.env = original;
    await rm(dir, { recursive: true, force: true });
  });
  const mock = {
    media: [], uploads: [],
    metadata: { streams: [{ codec_type: 'audio', duration: '10' }], format: { duration: '10' } },
    encoded: Buffer.from([255, 243, 100, 192]), progress: 'out_time_us=10000000\nprogress=end\n',
    reply: () => Response.json({ text: ' plain text ' }),
  };
  t.mock.method(childProcess, 'execFile', (exe, args, opts, done) => {
    mock.media.push({ exe, args, opts });
    if (exe === 'ffprobe') done(null, Buffer.from(JSON.stringify(mock.metadata)), Buffer.alloc(0));
    else done(mock.error, mock.encoded, Buffer.from(mock.progress));
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    mock.uploads.push({ url, ...options });
    return mock.reply();
  });
  mock.run = (options = {}) => transcribeApi({ videoPath, provider: 'openai', apiKey: 'test', ...options });
  return { mock, videoPath };
}

test('send only a generic audio file once, without metadata, raw video or media credentials', async t => {
  const { mock, videoPath } = await fixture(t);
  process.env.OPENAI_API_KEY = 'env-test';
  assert.deepEqual(await mock.run({ apiKey: undefined, language: 'EN' }), [
    { text: 'plain text', startSec: null, endSec: null },
  ]);
  assert.deepEqual(mock.media.map(c => c.exe), ['ffprobe', 'ffmpeg']);
  for (const { args, opts } of mock.media) {
    assert.equal(opts.shell, false);
    assert.equal(opts.windowsHide, true);
    assert.ok(opts.timeout > 0);
    assert.equal(opts.env.OPENAI_API_KEY, undefined);
    assert.equal(args[args.indexOf('-i') + 1], videoPath);
    assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
    assert.equal(args[args.indexOf('-format_whitelist') + 1], 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm');
  }
  const { args, opts } = mock.media[1];
  assert.equal(opts.encoding, 'buffer');
  assert.equal(opts.maxBuffer, 24_000_000);
  assert.ok(['-nostdin', '-xerror', '-vn', '-sn', '-dn', '0:a:0', '-map_metadata', '-map_chapters'].every(f => args.includes(f)));
  assert.equal(args.at(-1), 'pipe:1');
  assert.ok(!args.includes('-t') && !args.includes('-fs'));
  assert.equal(mock.uploads.length, 1);
  const [request] = mock.uploads;
  assert.equal(request.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(request.method, 'POST');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.referrerPolicy, 'no-referrer');
  assert.ok(request.signal instanceof AbortSignal);
  assert.deepEqual(request.headers, { Authorization: 'Bearer env-test' });
  assert.deepEqual([...request.body.keys()], ['file', 'model', 'response_format', 'languages[]']);
  assert.equal(request.body.get('model'), 'gpt-transcribe');
  assert.equal(request.body.get('response_format'), 'json');
  assert.equal(request.body.get('languages[]'), 'en');
  const file = request.body.get('file');
  assert.equal(file.name, 'audio.mp3');
  assert.equal(file.type, 'audio/mpeg');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), mock.encoded);
});

test('long plain transcripts remain reviewable without inventing timestamps or losing sentences', async t => {
  const { mock } = await fixture(t);
  const text = 'Open the panel. Check the result. '.repeat(300).trim();
  mock.reply = () => Response.json({ text });
  const cues = await mock.run();
  assert.ok(cues.length > 1);
  assert.ok(cues.every(c => c.text.endsWith('.') && c.startSec === null && c.endSec === null));
  assert.equal(cues.map(c => c.text).join(' '), text);
});

test('Groq and Whisper use segment timestamps. Missing or implausible times stay unknown', async t => {
  const { mock } = await fixture(t);
  process.env.GROQ_API_KEY = 'groq-test';
  mock.reply = () => Response.json({ segments: [
    { text: ' first ', start: 0, end: 1.25 }, { text: 'second', start: 1.5, end: 3 },
    { text: 'missing', start: null, end: 4 }, { text: 'order', start: 0.1, end: 0.5 },
    { text: 'negative', start: -1, end: 1 }, { text: 'reverse', start: 5, end: 3 },
    { text: 'beyond', start: 7, end: 1000 }, { text: 'unknown' },
  ] });
  const result = await mock.run({ provider: 'groq', language: 'zh', apiKey: undefined });
  assert.deepEqual(result.slice(0, 2), [
    { text: 'first', startSec: 0, endSec: 1.25 }, { text: 'second', startSec: 1.5, endSec: 3 },
  ]);
  assert.equal(result.length, 8);
  assert.ok(result.slice(2).every(c => c.startSec === null && c.endSec === null));
  const [request] = mock.uploads;
  assert.equal(request.url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(request.headers.Authorization, 'Bearer groq-test');
  assert.equal(request.body.get('model'), 'whisper-large-v3-turbo');
  assert.equal(request.body.get('language'), 'zh');
  assert.equal(request.body.get('response_format'), 'verbose_json');
  assert.equal(request.body.get('timestamp_granularities[]'), 'segment');
  await mock.run({ model: 'whisper-1', language: 'auto' });
  assert.equal(mock.uploads[1].body.get('response_format'), 'verbose_json');
  assert.equal(mock.uploads[1].body.has('language'), false);
});

test('custom URLs and endpoint overrides never inherit ordinary provider or reasoning keys', async t => {
  const { mock } = await fixture(t);
  process.env.OPENAI_API_KEY = 'provider-private';
  process.env.VIDEO2SKILL_API_KEY = 'inference-private';
  const baseUrl = 'https://gateway.example/api/v1/';
  const options = { provider: 'custom', baseUrl, model: 'my-model', apiKey: undefined };
  await assert.rejects(mock.run(options), /VIDEO2SKILL_SPEECH_API_KEY/);
  for (const url of [baseUrl, 'https://api.openai.com:8443/v1', 'https://api.openai.com/other']) {
    await assert.rejects(mock.run({ baseUrl: url, apiKey: undefined }), /VIDEO2SKILL_SPEECH_API_KEY/);
  }
  process.env.VIDEO2SKILL_SPEECH_API_KEY = 'speech-test';
  for (const { id, keyEnv } of speechProviders) {
    process.env[keyEnv] = 'speech-test';
    await assert.rejects(mock.run({ ...options, provider: id, apiKey: '' }), /Provide a speech API key/);
  }
  assert.equal(mock.media.length, 0);
  await mock.run(options);
  await mock.run({ ...options, provider: 'openai' });
  await mock.run({ ...options, apiKey: 'explicit' });
  assert.deepEqual(mock.uploads.map(r => r.headers.Authorization),
    ['Bearer speech-test', 'Bearer speech-test', 'Bearer explicit']);
  assert.ok(mock.uploads.every(r => r.url === baseUrl + 'audio/transcriptions' && r.body.get('model') === 'my-model'));
  await mock.run({ ...options, apiKey: '', baseUrl: 'http://localhost:8181/v1' });
  assert.equal(mock.uploads.at(-1).headers.Authorization, undefined);
  assert.equal(mock.uploads.at(-1).url, 'http://127.0.0.1:8181/v1/audio/transcriptions');
});

test('reject unsafe endpoints and malformed media options before probing or uploading', async t => {
  const { mock } = await fixture(t);
  for (const baseUrl of [
    'http://127.0.0.1.example', 'http://10.0.0.1/api', 'https://user:secret@example.test',
    'https://example.test?token=secret', 'https://example.test/#fragment', 'file:///dev/null',
    'https://example.test/v1/audio/transcriptions',
  ]) {
    await assert.rejects(mock.run({ baseUrl }), /base URL|HTTPS/);
  }
  for (const options of [
    { provider: 'unknown' }, { provider: 'custom' }, { model: 'bad\nmodel' }, { language: 'not-a-code' },
    { apiKey: 'x\r\ny' }, { videoPath: 'https://example.test/video' }, { videoPath: 'pipe:0' },
    { videoPath: '../escape.mp4' }, { model: 'demo:cloud', baseUrl: 'http://[::1]:8000/v1' },
  ]) {
    await assert.rejects(mock.run(options), /provider|base URL|model|language|key|local video/);
  }
  assert.equal(mock.media.length, 0);
  assert.equal(mock.uploads.length, 0);
});

test('refuse missing audio, long media, overflows and incomplete results without sending a partial clip', async t => {
  const { mock } = await fixture(t);
  const metadata = mock.metadata;
  mock.metadata = { streams: [] };
  await assert.rejects(mock.run(), /no audio/);
  mock.metadata = { ...metadata, format: { duration: '3601' } };
  await assert.rejects(mock.run(), /60 minutes/);
  assert.equal(mock.media.length, 2);
  mock.metadata = metadata;
  mock.progress = 'out_time_us=3602000000\nprogress=end\n';
  await assert.rejects(mock.run(), /60 minutes/);
  mock.progress = 'out_time_us=1000000\nprogress=end\n';
  await assert.rejects(mock.run(), /incomplete/);
  mock.progress = 'out_time_us=10000000\nprogress=continue\n';
  await assert.rejects(mock.run(), /incomplete/);
  mock.error = Object.assign(new Error('secret'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
  await assert.rejects(mock.run(), /exceed the limit/);
  mock.error = new Error('secret');
  await assert.rejects(mock.run(), /decode the complete/);
  assert.equal(mock.uploads.length, 0);
});

test('provider errors are bounded, sanitized and never retried', async t => {
  const { mock } = await fixture(t);
  const cases = [
    [() => { throw new Error('sentinel'); }, /request failed/],
    [() => new Response('sentinel', { status: 401, statusText: 'sentinel' }), /HTTP 401/],
    [() => Response.redirect('https://example.test/sentinel'), /HTTP 302/],
    [() => new Response('sentinel'), /invalid JSON/],
    [() => new Response('sentinel', { headers: { 'content-length': '9999999' } }), /oversized/],
    [() => new Response(new Uint8Array(4 * 1024 * 1024 + 1)), /4 MiB/],
    [() => Response.json({ error: { message: 'sentinel' } }), /reported an error/],
    [() => Response.json({ text: '   ' }), /no transcript/],
  ];
  for (const [reply, expected] of cases) {
    mock.reply = reply;
    await assert.rejects(mock.run(), error => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.stack, /sentinel/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  assert.equal(mock.uploads.length, cases.length);
});
