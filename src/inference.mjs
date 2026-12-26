import { providers, localModels } from './providers.mjs';

const OLLAMA = 'http://127.0.0.1:11434';
const MiB = 1024 * 1024;
const MAX_REQUEST = 24 * MiB;
const MAX_TEXT = 2 * MiB;
const MAX_IMAGES = 50;
const cloudTag = /(^|[^a-z0-9])cloud($|[^a-z0-9])/i;
const localHosts = new Set(['127.0.0.1', '[::1]', 'localhost']);
const byteLength = text => typeof Buffer === 'undefined' ?
  new TextEncoder().encode(text).length : Buffer.byteLength(text);

// Only our own error messages can leave the client. Transport errors, response
// bodies and JSON parser diagnostics may contain credentials or transcript data.
class ModelError extends Error {}

function endpoint(preset, baseUrl) {
  const raw = baseUrl === undefined || baseUrl === '' ? preset.baseUrl : baseUrl;
  let url;
  if (typeof raw === 'string' && raw.length <= 2048 && /^https?:\/\//i.test(raw)
      && !/[\s\\@?#\x00-\x1f\x7f]/.test(raw)) {
    try { url = new URL(raw); } catch { /* Report a fixed error below. */ }
  }
  if (!url || url.username || url.password) {
    throw new ModelError('Enter an API base URL without credentials, query or fragment.');
  }
  const local = localHosts.has(url.hostname);
  if (!local && url.protocol !== 'https:') throw new ModelError('Remote APIs require HTTPS.');
  if (!local && ['ollama', 'lmstudio', 'llama'].includes(preset.id)) {
    throw new ModelError('Local providers require a loopback URL.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const base = url.href.replace(/\/+$/, '');
  if (/\/(chat\/completions|messages)$/i.test(base)) {
    throw new ModelError('Use the base URL without /chat/completions or /messages.');
  }
  const ollama = preset.id === 'ollama' || (local && url.port === '11434');
  if (ollama && base !== url.origin + '/v1') {
    throw new ModelError('Use the Ollama base URL ending in /v1.');
  }
  return { base, local, ollama, origin: url.origin };
}

function apiHeaders(preset, { base, local }, apiKey) {
  // An override must never inherit a provider's key, even on a different port.
  const env = base === preset.baseUrl ? preset.keyEnv :
    (preset.keyEnv ? 'VIDEO2SKILL_API_KEY' : '');
  // The Studio passes an explicit empty string to opt out of all environment keys.
  const key = apiKey === undefined ? (env && globalThis.process?.env?.[env]) || '' : apiKey;
  if (typeof key !== 'string' || key.length > 4096 || /[^\x21-\x7e]/.test(key)) {
    throw new ModelError('Invalid API key.');
  }
  if (!key && !local) {
    throw new ModelError(apiKey === undefined ? 'Provide an API key or set ' + env + '.' : 'Provide an API key.');
  }
  if (preset.id === 'anthropic') {
    return { 'anthropic-version': '2026-10-21', ...(key && { 'x-api-key': key }) };
  }
  return key ? { Authorization: 'Bearer ' + key } : {};
}

async function request(url, { signal, body, headers, pull = false }) {
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', body, signal,
      redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
    });
    const limit = pull ? 8 * MiB : 2 * MiB;
    if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      if (!response.ok) throw new ModelError('Model API returned HTTP ' + response.status + '.');
      if (response.redirected) throw new ModelError('Model API redirects are blocked.');
      throw new ModelError('Model response is too large.');
    }
    const decoder = new TextDecoder();
    let length = 0;
    let text = '';
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > limit) throw new ModelError('Model response is too large.');
      text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
    // Ollama streams NDJSON during long downloads. Never expose its raw log.
    let data;
    for (const line of pull ? text.trim().split('\n') : [text]) {
      data = JSON.parse(line);
      if (data?.error) throw new ModelError('Model API reported an error. Check the model and server.');
    }
    return data;
  } catch (error) {
    if (signal.aborted) throw new ModelError('Model request timed out.');
    if (error instanceof ModelError) throw error;
    if (error instanceof SyntaxError) throw new ModelError('Model API returned invalid JSON.');
    throw new ModelError('Model request failed. Check the server, API base URL and connection.');
  }
}

export async function pullModel(id) {
  if (!localModels.some(item => item.id === id)) throw new ModelError('Unsupported Ollama download.');
  const result = await request(OLLAMA + '/api/pull', {
    signal: AbortSignal.timeout(60 * 60_000),
    body: JSON.stringify({ model: id, stream: true }), pull: true,
  });
  if (result?.status !== 'success') throw new ModelError('Ollama did not confirm installation.');
  return { model: id, status: 'success' };
}

function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 256 &&
    !/[\s\\?#\x00-\x1f\x7f]/.test(name) && !name.includes('..');
}

async function installed(origin, signal) {
  const data = await request(origin + '/api/tags', { signal });
  if (!Array.isArray(data?.models)) throw new ModelError('Invalid Ollama model list.');
  // Local Ollama can proxy cloud models under innocuous names. Check metadata
  // before disclosing any prompt, even when the supplied model looks local.
  return data.models.filter(item => validName(item?.name) && !cloudTag.test(item.name)
    && !item.remote_host && !item.remote_model && !cloudTag.test(item.model || ''));
}

export async function listModels() {
  const models = await installed(OLLAMA, AbortSignal.timeout(10_000));
  return models.map(item => item.name);
}

function validateInput(system, prompt, images) {
  if (typeof prompt !== 'string' || !prompt.trim() || typeof system !== 'string') {
    throw new ModelError('Provide a non-empty text prompt and an optional text system message.');
  }
  if (system.length + prompt.length > MAX_TEXT || byteLength(system) + byteLength(prompt) > MAX_TEXT) {
    throw new ModelError('Model input text exceeds 2 MiB.');
  }
  if (!Array.isArray(images) || images.length > MAX_IMAGES) {
    throw new ModelError('Provide at most 50 images.');
  }
  let total = 0;
  for (const image of images) {
    if (!['image/jpeg', 'image/png'].includes(image?.mime) || typeof image.data !== 'string') {
      throw new ModelError('Expected a JPEG or PNG image.');
    }
    total += image.data.length;
    if (total > MAX_REQUEST) throw new ModelError('Model request exceeds 24 MiB.');
    if (image.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) {
      throw new ModelError('Expected base64 image data.');
    }
  }
}

function chatBody(model, system, prompt, images, anthropic) {
  const text = { type: 'text', text: prompt };
  if (anthropic) {
    const content = images.map(({ mime, data }) => ({
      type: 'image', source: { type: 'base64', media_type: mime, data },
    }));
    return { model, system: system || undefined, max_tokens: 8192,
      messages: [{ role: 'user', content: [...content, text] }] };
  }
  const parts = images.map(({ mime, data }) => ({
    type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + data },
  }));
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: images.length ? [text, ...parts] : prompt });
  return { model, messages, stream: false };
}

function answer(data, anthropic) {
  const choice = data?.choices?.[0];
  const reason = anthropic ? data?.stop_reason : choice?.finish_reason;
  if (reason && !['stop', 'end_turn', 'stop_sequence'].includes(reason)) {
    throw new ModelError('Model did not finish. Check output limits or input restrictions.');
  }
  const content = anthropic ? data?.content : choice?.message?.content;
  const value = Array.isArray(content) ? content
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('\n') : content;
  if (typeof value !== 'string' || !value.trim()) throw new ModelError('Model returned no text.');
  return value.trim();
}

export async function complete({
  provider, model, baseUrl, apiKey, system = '', prompt, images = [], timeoutMs = 180_000, schema,
} = {}) {
  const preset = providers.find(item => item.id === provider);
  if (!preset) throw new ModelError('Choose a known model provider.');
  const target = endpoint(preset, baseUrl);
  const name = model === undefined || model === '' ? preset.model : model;
  if (!validName(name)) throw new ModelError('Provide a valid model name.');
  if (target.local && cloudTag.test(name)) throw new ModelError('Cloud models are blocked on local endpoints.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60 * 60_000) {
    throw new ModelError('Invalid model timeout.');
  }
  validateInput(system, prompt, images);
  const headers = apiHeaders(preset, target, apiKey);
  const anthropic = provider === 'anthropic';
  const payload = chatBody(name, system, prompt, images, anthropic);
  if (schema !== undefined && (provider === 'llama' || provider === 'ollama')) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      throw new ModelError('Expected an object for the workflow schema.');
    }
    payload.response_format = { type: 'json_schema', json_schema: { name: 'workflow', strict: true, schema } };
    payload.temperature = 0;
  }
  let body;
  try { body = JSON.stringify(payload); }
  catch { throw new ModelError('Workflow schema must be JSON-serializable.'); }
  if (byteLength(body) > MAX_REQUEST) throw new ModelError('Model request exceeds 24 MiB.');
  const signal = AbortSignal.timeout(timeoutMs);
  if (target.ollama) {
    const models = await installed(target.origin, signal);
    const entry = models.find(m => m.name === name || m.name === name + ':latest');
    if (!entry) throw new ModelError('Choose an installed local Ollama model or download one first.');
    const known = localModels.find(m => m.id === entry.name);
    if (images.length && (known?.vision === false ||
        (Array.isArray(entry.capabilities) && !entry.capabilities.includes('vision')))) {
      throw new ModelError('Choose a vision model to analyze frames.');
    }
  }
  const route = anthropic ? '/messages' : '/chat/completions';
  const data = await request(target.base + route, { signal, body, headers });
  return answer(data, anthropic);
}
