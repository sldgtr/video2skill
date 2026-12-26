import path from 'node:path';
import os from 'node:os';
import { lstat, stat, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFileCapture } from './silent-exec.mjs';

export const speechModels = [
  { id: 'tiny', label: 'Whisper Tiny', size: '75 MB' },
  { id: 'base', label: 'Whisper Base', size: '145 MB' },
  { id: 'small', label: 'Whisper Small', size: '485 MB' },
];

const worker = fileURLToPath(new URL('./speech-worker.py', import.meta.url));
const dependency = 'faster-whisper==1.2.1';
const setups = new Map();

function runtime(options) {
  const home = options.home || process.env.VIDEO2SKILL_SPEECH_HOME || path.join(os.homedir(), '.video2skill', 'speech');
  const dir = path.resolve(home, 'venv');
  const custom = process.env.VIDEO2SKILL_PYTHON;
  const python = custom || path.join(dir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const run = (command, args, env) => (options.executor || execFileCapture)(command, args, {
    timeoutMs: options.timeoutMs ?? 60 * 60_000, windowsHide: true, env,
  });
  return { dir, python, custom, run };
}

async function findPython(run) {
  const candidates = process.platform === 'win32'
    ? [['py', '-3.12'], ['py', '-3'], ['python']]
    : [['python3'], ['python']];
  for (const [command, ...args] of candidates) {
    try {
      const { stdout } = await run(command, [...args, '-I', '-c', 'import sys; print(sys.executable)']);
      if (stdout.trim()) return stdout.trim();
    } catch (error) {
      if (!['ENOENT', 'EPROCESS'].includes(error.code)) throw error;
    }
  }
  throw new Error('Install uv or Python 3.12, then retry the speech model installation.');
}

async function prepare({ dir, python, run }) {
  const root = await lstat(dir).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (root && !root.isDirectory()) throw new Error('Expected a private speech environment directory.');
  const existing = await stat(python).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (!(await lstat(path.join(dir, 'pyvenv.cfg')).catch(() => null))?.isFile()) {
      throw new Error('The speech environment is not a virtual environment. Check VIDEO2SKILL_SPEECH_HOME.');
    }
    try {
      await run(python, ['-I', '-B', '-c', 'import faster_whisper']);
      return;
    } catch (error) {
      if (error.code !== 'EPROCESS') throw error;
    }
  }
  // Always target our own venv, even when the parent shell has another one active.
  const uv = await run('uv', ['--version']).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (uv) {
    if (!existing) await run('uv', ['--no-config', 'venv', '--python', '3.12', dir]);
    const args = ['--no-config', 'pip', 'install', '--python', python, '--only-binary', ':all:', dependency];
    try {
      await run('uv', ['--offline', ...args]);
    } catch (error) {
      if (error.code !== 'EPROCESS') throw error;
      await run('uv', args);
    }
  } else {
    if (!existing) await run(await findPython(run), ['-I', '-m', 'venv', dir]);
    await run(python, ['-I', '-m', 'pip', '--isolated', '--require-virtualenv', '--disable-pip-version-check',
      'install', '--only-binary', ':all:', dependency]);
  }
}

async function invoke({ python, custom, run }, mode, ...args) {
  const env = { HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_IMPLICIT_TOKEN: '1' };
  if (mode === 'transcribe') Object.assign(env, { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' });
  let stdout;
  try {
    // An explicitly supplied interpreter may use packages from the user's site directory.
    ({ stdout } = await run(python, [custom ? '-E' : '-I', '-B', '-X', 'utf8', worker, mode, ...args], env));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(custom ? 'Check VIDEO2SKILL_PYTHON. The interpreter was not found.'
        : 'Install a speech model first. Run node bin/video2skill.mjs models pull whisper:small.');
    }
    if (error.code === 'EPROCESS' && error.stderr) throw new Error(error.stderr.trim().split(/\r?\n/).at(-1));
    throw error;
  }
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error('Invalid response from the local speech worker.');
  }
}

export async function installSpeechModel(id, options = {}) {
  const model = speechModels.find(entry => entry.id === id);
  if (!model) throw new Error('Choose a speech model: tiny, base or small.');
  const env = runtime(options);
  if (!env.custom) {
    if (!setups.has(env.dir)) setups.set(env.dir, prepare(env).finally(() => setups.delete(env.dir)));
    try {
      await setups.get(env.dir);
    } catch (error) {
      // Package-manager output may include credentials in a private index URL.
      if (error.code !== 'EPROCESS') throw error;
      throw new Error('Could not prepare faster-whisper. Check Python 3.12 or uv, package access and disk space.');
    }
  }
  const result = await invoke(env, 'install', id);
  if (typeof result?.cached !== 'boolean') throw new Error('Speech model installation could not be verified.');
  return { ...model, installed: true, cached: result.cached };
}

function localPath(value) {
  return typeof value === 'string' && value.trim() && !/^[a-z][a-z\d+.-]*:\/\//i.test(value)
    && !/^[\\/]{2}/.test(value) && !value.includes('\0');
}

export async function transcribeLocal(options = {}) {
  const { videoPath, model = 'small', language } = options;
  if (!localPath(videoPath) || !(await stat(videoPath)).isFile()) throw new Error('Expected a local media file.');
  if (!speechModels.some(entry => entry.id === model)
    && (!localPath(model) || !path.isAbsolute(model) || !(await stat(model)).isDirectory())) {
    throw new Error('Choose tiny, base, small or an absolute path to a local Whisper model directory.');
  }
  const lang = language === 'auto' || language == null ? '' : language;
  if (typeof lang !== 'string' || (lang && !/^[a-z]{2,3}$/i.test(lang))) {
    throw new Error('Use a language code such as en or zh, or auto for detection.');
  }
  const cues = await invoke(runtime(options), 'transcribe', model, path.resolve(videoPath), lang.toLowerCase());
  if (!Array.isArray(cues) || !cues.every(cue => typeof cue?.text === 'string' && cue.text.trim()
    && Number.isFinite(cue.startSec) && Number.isFinite(cue.endSec)
    && cue.startSec >= 0 && cue.endSec >= cue.startSec)) {
    throw new Error('Invalid timestamps or text from the local speech worker.');
  }
  if (!cues.length) throw new Error('No speech detected in the audio track.');
  return cues;
}

/** Offline availability hint. Only install/transcribe actually load the weights. */
export async function availableSpeechModels() {
  const { python } = runtime({});
  const hub = process.env.HF_HUB_CACHE || process.env.HUGGINGFACE_HUB_CACHE ||
    path.join(process.env.HF_HOME || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'huggingface'), 'hub');
  return Promise.all(speechModels.map(async m => {
    const dir = path.join(hub, 'models--Systran--faster-whisper-' + m.id);
    try {
      const hash = (await readFile(path.join(dir, 'refs', 'main'), 'utf8')).trim();
      if (/^[a-f0-9]{40}$/i.test(hash) && (await stat(python)).isFile()) {
        const files = await Promise.all(['model.bin','config.json','tokenizer.json'].map(
          name => stat(path.join(dir,'snapshots',hash,name))));
        return { ...m, installed: files.every(file => file.isFile() && file.size > 0) };
      }
    } catch { /* No compatible cache and runtime were detected. */ }
    return { ...m, installed:false };
  }));
}
