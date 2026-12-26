import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { providers, localModels } from '../src/providers.mjs';

test('provider presets are public data shared with the browser', async () => {
  const source = await readFile(new URL('../src/providers.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b(process|fetch|Buffer|import)\b|node:/);
  assert.equal(providers.length, new Set(providers.map(item => item.id)).size);
  for (const id of ['ollama', 'lmstudio', 'llama', 'openai', 'deepseek', 'gemini', 'qwen', 'openrouter', 'anthropic', 'custom']) {
    const item = providers.find(p => p.id === id);
    assert.ok(item?.label, id);
    assert.equal(typeof item.vision, 'boolean');
    assert.ok(Object.isFrozen(item));
    if (id === 'custom') {
      assert.equal(item.keyEnv, 'VIDEO2SKILL_API_KEY');
      assert.equal(item.baseUrl, '');
      assert.equal(item.model, '');
      continue;
    }
    assert.ok(item.model);
    assert.doesNotMatch(item.baseUrl, /\/(chat\/completions|messages)\/?$/);
    if (['ollama', 'lmstudio', 'llama'].includes(id)) {
      assert.equal(new URL(item.baseUrl).hostname, '127.0.0.1');
      assert.equal(item.keyEnv, '');
    } else {
      assert.equal(new URL(item.baseUrl).protocol, 'https:');
      assert.match(item.keyEnv, /^[A-Z_]+_API_KEY$/);
    }
  }
});

test('the local download list contains small text and vision models and the default model', () => {
  assert.ok(Object.isFrozen(localModels));
  assert.ok(localModels.length >= 3);
  assert.equal(localModels.length, new Set(localModels.map(item => item.id)).size);
  const ollama = providers.find(p => p.id === 'ollama');
  assert.ok(localModels.some(item => item.vision && item.id === ollama.model));
  assert.ok(localModels.some(item => !item.vision));
  for (const item of localModels) {
    assert.ok(Object.isFrozen(item));
    assert.ok(item.label);
    assert.match(item.id, /^[a-z0-9.-]+:[a-z0-9.-]+$/);
    assert.doesNotMatch(item.id, /cloud/i);
    assert.match(item.size, /^[\d.]+ [MG]B$/);
  }
});
