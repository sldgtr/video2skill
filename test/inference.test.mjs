import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, listModels, pullModel } from '../src/inference.mjs';
import { providers } from '../src/providers.mjs';

const images = [
  { mime: 'image/jpeg', data: '/9j/2Q==' },
  { mime: 'image/png', data: 'iVBORw0KGgo=' },
];
const prompt = 'Compare both frames.';
const chat = () => Response.json({ choices: [{ message: { content: '  done  ' }, finish_reason: 'stop' }] });

// Tests never contact a provider or read the caller's API keys.
function mockApi(t, handler = chat) {
  const original = process.env;
  process.env = {};
  t.after(() => { process.env = original; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ ...options, url, data: options.body && JSON.parse(options.body) });
    return handler(url, options);
  });
  return calls;
}

test('OpenAI-compatible providers send all images in one ordered message and use only their own key', async t => {
  const calls = mockApi(t);
  const endpoints = {
    openai: 'https://api.openai.com/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  };
  for (const item of providers) if (item.keyEnv) process.env[item.keyEnv] = item.id + '-test';
  for (const [provider, endpoint] of Object.entries(endpoints)) {
    assert.equal(await complete({ provider, system: 'instructions', prompt, images }), 'done');
    const call = calls.at(-1);
    assert.equal(call.url, endpoint);
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(call.credentials, 'omit');
    assert.equal(call.headers.Authorization, 'Bearer ' + provider + '-test');
    assert.equal(call.data.model, providers.find(p => p.id === provider).model);
    assert.deepEqual(call.data.messages, [
      { role: 'system', content: 'instructions' },
      { role: 'user', content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==' } },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      ] },
    ]);
  }
  assert.equal(calls.length, Object.keys(endpoints).length);
});

test('Anthropic uses Messages with base64 blocks and returns only text', async t => {
  const calls = mockApi(t, () => Response.json({
    stop_reason: 'end_turn', content: [
      { type: 'thinking', thinking: 'omit' }, { type: 'text', text: 'first' }, { type: 'text', text: 'second' },
    ],
  }));
  process.env.ANTHROPIC_API_KEY = 'env-test';
  const result = await complete({ provider: 'anthropic', apiKey: 'explicit', system: 'system', prompt, images });
  assert.equal(result, 'first\nsecond');
  const [call] = calls;
  assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(call.headers['x-api-key'], 'explicit');
  assert.ok(call.headers['anthropic-version']);
  assert.equal(call.headers.Authorization, undefined);
  assert.equal(call.data.system, 'system');
  assert.ok(call.data.max_tokens > 0);
  assert.deepEqual(call.data.messages, [{ role: 'user', content: [
    ...images.map(({ mime, data }) => ({ type: 'image', source: { type: 'base64', media_type: mime, data } })),
    { type: 'text', text: prompt },
  ] }]);
});

test('overrides cannot receive provider credentials, including on alternate ports and API paths', async t => {
  const calls = mockApi(t);
  process.env.OPENAI_API_KEY = 'private-provider-key';
  const options = { provider: 'openai', model: 'demo', prompt };
  for (const baseUrl of ['https://api.openai.com.example/v1', 'https://api.openai.com:8443/v1', 'https://api.openai.com/other']) {
    await assert.rejects(complete({ ...options, baseUrl }), /VIDEO2SKILL_API_KEY/);
  }
  assert.equal(calls.length, 0);
  process.env.VIDEO2SKILL_API_KEY = 'custom-test-key';
  const baseUrl = 'https://example.test/v1/';
  await complete({ ...options, baseUrl });
  await complete({ ...options, provider: 'custom', baseUrl });
  await complete({ ...options, provider: 'custom', baseUrl, apiKey: 'explicit' });
  assert.deepEqual(calls.map(c => c.headers.Authorization), [
    'Bearer custom-test-key', 'Bearer custom-test-key', 'Bearer explicit',
  ]);
  assert.ok(calls.every(c => c.url === 'https://example.test/v1/chat/completions'));
  await complete({ provider: 'lmstudio', prompt });
  assert.equal(calls.at(-1).headers.Authorization, undefined);
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.deepEqual(calls.at(-1).data.messages, [{ role: 'user', content: prompt }]);
});

test('explicitly empty API keys disable environment credentials, including on custom endpoints', async t => {
  const calls = mockApi(t);
  for (const item of providers) {
    if (!item.keyEnv) continue;
    process.env[item.keyEnv] = 'environment-test';
    const options = item.id === 'custom' ? { baseUrl: 'https://example.test/v1', model: 'demo' } : {};
    await assert.rejects(complete({ provider: item.id, prompt, ...options, apiKey: '' }),
      { message: 'Provide an API key.' });
  }
  assert.equal(calls.length, 0);
  await complete({ provider: 'custom', baseUrl: 'http://localhost:8123/v1', model: 'demo', prompt, apiKey: '' });
  await complete({ provider: 'llama', prompt, images });
  assert.ok(calls.every(c => !c.headers.Authorization && !c.headers['x-api-key']));
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:8080/v1/chat/completions');
  assert.equal(calls.at(-1).data.model, 'local');
});

test('reject unsafe URLs, missing configuration and invalid request sizes before network access', async t => {
  const calls = mockApi(t);
  const options = { provider: 'custom', model: 'demo', prompt, apiKey: 'test' };
  for (const baseUrl of [
    'http://127.0.0.1.evil.test', 'http://localhost.evil.test', 'http://10.0.0.1', 'http://[2001:db8::1]',
    'http://localhost@api.example', 'ftp://localhost', 'https://user:password@example.test',
    'https://example.test?token=value', 'https://example.test#fragment', 'https://example.test/v1/chat/completions',
    'bad', '', 'file:///etc/passwd',
  ]) {
    await assert.rejects(complete({ ...options, baseUrl }), /base URL|HTTPS/);
  }
  for (const provider of ['ollama', 'lmstudio', 'llama']) {
    await assert.rejects(complete({ provider, prompt, baseUrl: 'https://example.test' }), /loopback/);
  }
  await assert.rejects(complete({ prompt }), /provider/);
  await assert.rejects(complete({ provider: 'openai', prompt }), /OPENAI_API_KEY/);
  await assert.rejects(complete({ provider: 'custom', baseUrl: 'http://localhost:3000', prompt }), /model name/);
  for (const inputs of [
    { timeoutMs: 0 }, { timeoutMs: Infinity }, { prompt: '  ' }, { prompt: '中'.repeat(710_000) },
    { apiKey: 'test\r\nheader' }, { images: Array(51).fill(images[0]) },
    { images: [{ mime: 'image/svg+xml', data: 'YWJj' }] },
    { images: [{ mime: 'image/jpeg', data: 'https://a.test/image.jpg' }] },
    { images: [{ mime: 'image/png', data: 'A'.repeat(24 * 1024 * 1024 + 4) }] },
  ]) {
    await assert.rejects(complete({ provider: 'lmstudio', prompt, ...inputs }), /timeout|prompt|MiB|key|images|JPEG|base64/);
  }
  assert.equal(calls.length, 0);
});

test('Ollama lists installed local models and blocks disguised remote aliases before sending evidence', async t => {
  const models = [
    { name: 'qwen3-vl:2b', capabilities: ['vision'] }, { name: 'local:latest' },
    { name: 'qwen2.5:0.5b' }, { name: 'foo:cloud' }, { name: 'foo:7b-cloud' },
    { name: 'copy', remote_host: 'https://ollama.com' }, { name: 'alias', remote_model: 'foo' },
    { name: 'unsafe', model: 'foo:cloud' }, { name: 'no-pictures', capabilities: ['completion'] }, null,
  ];
  const calls = mockApi(t, url => url.endsWith('/api/tags') ? Response.json({ models }) : chat());
  process.env.OLLAMA_API_KEY = 'must-stay-private';
  assert.deepEqual(await listModels(), ['qwen3-vl:2b', 'local:latest', 'qwen2.5:0.5b', 'no-pictures']);
  for (const model of ['foo:CLOUD', 'foo:7b-cloud', 'other@cloud', 'cloud/model']) {
    await assert.rejects(complete({ provider: 'ollama', model, prompt }), /Cloud/);
  }
  assert.equal(calls.length, 1);
  for (const model of ['copy', 'alias', 'unsafe', 'uninstalled']) {
    await assert.rejects(complete({ provider: 'ollama', model, prompt, images }), /installed/);
  }
  for (const model of ['qwen2.5:0.5b', 'no-pictures']) {
    await assert.rejects(complete({ provider: 'ollama', model, prompt, images }), /vision/);
  }
  await assert.rejects(complete({
    provider: 'custom', baseUrl: 'http://localhost:11434/v1', model: 'copy', prompt,
  }), /installed/);
  assert.ok(calls.every(c => c.url === 'http://127.0.0.1:11434/api/tags' && !c.body && !c.headers));
  assert.equal(await complete({ provider: 'ollama', prompt, images }), 'done');
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(calls.at(-1).data.messages[0].content.length, 3);
  assert.equal(calls.at(-1).headers.Authorization, undefined);
  await complete({ provider: 'ollama', baseUrl: 'http://[::1]:12500/v1', model: 'local', prompt });
  assert.deepEqual(calls.slice(-2).map(c => c.url), [
    'http://[::1]:12500/api/tags', 'http://[::1]:12500/v1/chat/completions',
  ]);
});

test('only llama.cpp and Ollama use constrained workflow output when a schema is supplied', async t => {
  const calls = mockApi(t, url => url.endsWith('/api/tags')
    ? Response.json({ models: [{ name: 'qwen3-vl:2b' }] }) : chat());
  const schema = { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'] };
  for (const provider of ['llama', 'ollama']) {
    await complete({ provider, prompt, images, schema });
    const { data } = calls.at(-1);
    assert.deepEqual(data.response_format, {
      type: 'json_schema', json_schema: { name: 'workflow', strict: true, schema },
    });
    assert.equal(data.temperature, 0);
    assert.equal(data.messages[0].content.length, 3);
  }
  for (const options of [{ provider: 'llama' }, { provider: 'lmstudio', schema },
    { provider: 'openai', apiKey: 'test', schema }]) {
    await complete({ ...options, prompt });
    const { data } = calls.at(-1);
    assert.equal(data.response_format, undefined);
    assert.equal(data.temperature, undefined);
  }
});

test('Ollama pulls exact allowlisted tags only, checks the final status and hides raw logs', async t => {
  const id = 'qwen3-vl:2b';
  const responses = [
    '{"status":"pulling manifest"}\n{"status":"success"}\n',
    '{"status":"pulling manifest"}\n',
    '{"error":"sensitive"}\n{"status":"success"}\n',
  ];
  const calls = mockApi(t, () => new Response(responses.shift()));
  for (const bad of ['other', id + ';echo test', id + ':cloud', '../model', undefined]) {
    await assert.rejects(pullModel(bad), /Unsupported/);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await pullModel(id), { model: id, status: 'success' });
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/pull');
  assert.equal(calls[0].redirect, 'error');
  assert.deepEqual(calls[0].data, { model: id, stream: true });
  await assert.rejects(pullModel(id), /confirm installation/);
  await assert.rejects(pullModel(id), /reported an error/);
});

test('bound streamed and declared sizes, reject incomplete replies and redact provider failures', async t => {
  const secret = 'sentinel-data';
  const cases = [
    [() => { throw new Error(secret); }, /request failed/],
    [() => new Response(secret, { status: 401, statusText: secret }), /HTTP 401/],
    [() => Response.redirect('https://example.test/' + secret), /HTTP 302/],
    [() => new Response(secret), /invalid JSON/],
    [() => Response.json({ error: { message: secret } }), /reported an error/],
    [() => Response.json({ choices: [{ message: { content: secret }, finish_reason: 'length' }] }), /did not finish/],
    [() => Response.json({ choices: [{ message: { reasoning_content: secret } }] }), /no text/],
    [() => new Response(secret, { headers: { 'content-length': '99999999' } }), /too large/],
    [() => new Response(new Uint8Array(2 * 1024 * 1024 + 1)), /too large/],
  ];
  let index = 0;
  const calls = mockApi(t, () => cases[index++][0]());
  for (const [, pattern] of cases) {
    await assert.rejects(complete({ provider: 'openai', apiKey: secret, prompt }), err => {
      assert.match(err.message, pattern);
      assert.doesNotMatch(err.stack, /sentinel-data/);
      assert.equal(err.cause, undefined);
      return true;
    });
  }
  assert.equal(calls.length, cases.length);
  assert.ok(calls.every(c => c.redirect === 'error'));
});

test('abort stalled requests without exposing transport details', async t => {
  mockApi(t, (_, { signal }) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(chat()), 1000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  }));
  await assert.rejects(complete({ provider: 'lmstudio', prompt, timeoutMs: 10 }), /timed out/);
});
