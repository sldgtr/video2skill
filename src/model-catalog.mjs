import { providers, localModels } from './providers.mjs';
import { listModels, pullModel } from './inference.mjs';
import { installSpeechModel, speechModels, availableSpeechModels } from './speech.mjs';

export async function catalog() {
  const { speechProviders } = await import('./speech-api.mjs');
  const { managedModel, managedStatus } = await import('./managed.mjs');
  let installed = [], ollamaError = '';
  try { installed = await listModels(); }
  catch { ollamaError = 'Ollama unavailable at 127.0.0.1:11434'; }
  const managed = { ...managedModel, ...await managedStatus() };
  return {
    providers: [{ id: 'managed', label: 'Qwen3-VL · local', model: managed.id, baseUrl: '', vision: true }, ...providers],
    localModels, speechModels: await availableSpeechModels(), speechProviders, managed, installed, ollamaError
  };
}

export async function install(id) {
  if (typeof id !== 'string' || !id) throw new Error('Provide a model ID from the catalog.');
  if (id.startsWith('whisper:')) return installSpeechModel(id.slice(8));
  if (id === 'managed:qwen3-vl-2b') return (await import('./managed.mjs')).installManaged();
  return pullModel(id);
}

export async function modelsCli(args) {
  if (args[0] === 'pull' && args.length === 2) {
    console.error('Preparing local model. The first download may take a few minutes…');
    return console.log(JSON.stringify(await install(args[1])));
  }
  if (args.length) throw new Error('Usage: models [pull ID]');
  const list = await catalog();
  console.log('Local downloads · models pull ID');
  for (const [prefix, entries] of [['whisper:', speechModels], ['managed:', [list.managed]], ['', localModels]]) {
    for (const m of entries) console.log('  ' + (prefix + m.id).padEnd(26) + m.size + '  ' + m.label + (m.vision ? ' · vision' : ''));
  }
  console.log('Managed model: ' + (list.managed.installed ? 'downloaded' : 'not installed') + ' · llama-server ' +
    (list.managed.runtime ? 'available' : 'not found'));
  console.log(list.ollamaError || 'Installed in Ollama: ' + (list.installed.join(', ') || 'none'));
  console.log('Speech APIs · --speech-provider ID [--speech-model NAME] [--speech-base-url URL]');
  for (const p of list.speechProviders) console.log('  ' + p.id.padEnd(14) + [p.model, p.baseUrl, p.keyEnv].filter(Boolean).join('  '));
  console.log('Providers · --provider ID [--model NAME] [--base-url URL]');
  for (const p of list.providers) console.log('  ' + p.id.padEnd(14) + [p.model, p.baseUrl, p.keyEnv].filter(Boolean).join('  '));
}
