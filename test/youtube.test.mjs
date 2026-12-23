import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchYouTube, ingest } from '../src/index.mjs';
import { sampleJson3, sampleVtt } from './fixtures.mjs';

const url = 'https://youtu.be/dQw4w9WgXcQ';
function mock(body, baseUrl = 'https://www.youtube.com/api/timedtext?v=1') {
  const data = { videoDetails: { title: 'A "}" test', shortDescription: '00:00 Intro\n1:02:03 - Run\nnpm test' },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl }] } } };
  return async (address, options) => {
    assert.ok(options.signal && options.headers['User-Agent']);
    if (address.includes('/watch?')) return new Response('var ytInitialPlayerResponse = ' + JSON.stringify(data) + ';');
    assert.match(address, /^https:\/\/www.youtube.com\/api\/timedtext\?v=1&fmt=/);
    return new Response(typeof body === 'function' ? body(address) : body);
  };
}
for (const body of [sampleVtt, x => x.endsWith('json3') ? sampleJson3 : '']) {
  test('parse public captions and chapter offsets', async () => {
    const result = await fetchYouTube(url, { fetchImpl: mock(body) });
    assert.ok(result.cues.length);
    assert.equal(result.info.chapters[1].startSec, 3723);
  });
}
test('missing binary switches to HTTP, blocks arbitrary caption hosts, warns on metadata only', async () => {
  const runner = { fetchInfo: async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); } };
  let calls = 0;
  const result = await ingest(url, { runner, fetchImpl: (...args) => {
    calls++;
    return mock('', 'https://youtube.com.invalid/api')(...args);
  } });
  assert.equal(calls, 1);
  assert.match(result.warnings.join(' '), /metadata only/);
  assert.ok(result.steps.some(s => s.command === 'npm test'));
});
test('HTTP and player errors remain visible', async () => {
  await assert.rejects(fetchYouTube(url, { fetchImpl: async () => new Response('', { status: 403 }) }), /403/);
  await assert.rejects(fetchYouTube(url, { fetchImpl: async () => new Response('consent') }), /public player/);
});
test('timeout applies while fetching page', async () => {
  await assert.rejects(fetchYouTube(url, { timeoutMs: 5, fetchImpl: async (_, { signal }) => {
    await new Promise(resolve => setTimeout(resolve, 20));
    signal.throwIfAborted();
  } }), { name: 'TimeoutError' });
});
