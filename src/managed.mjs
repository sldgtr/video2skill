import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const managedModel = Object.freeze({
  id: 'qwen3-vl-2b', label: 'Qwen3-VL 2B', size: '1.55 GB', vision: true,
});

const source = 'https://modelscope.cn/models/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/master/';
const files = [
  {
    name: 'Qwen3VL-2B-Instruct-Q4_K_M.gguf', bytes: 1107409952,
    sha256: '089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae',
  },
  {
    name: 'mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf', bytes: 445053216,
    sha256: 'f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82',
  },
];
const installs = new Map();
const verified = new Map();
const host = '127.0.0.1';
const windows = process.platform === 'win32';
const project = fileURLToPath(new URL('..', import.meta.url));

class ManagedError extends Error {}

function localPath(value) {
  return !/^[\\/]{2}/.test(value) && !value.split(/[\\/]/).includes('..');
}

function absoluteLocal(value) {
  return localPath(value) && (windows ? /^[a-z]:[\\/]/i.test(value) : path.isAbsolute(value));
}

function modelHome() {
  const root = process.env.VIDEO2SKILL_MODEL_HOME || path.join(homedir(), '.video2skill', 'models');
  if (!localPath(root)) {
    throw new ManagedError('Choose a local model directory without traversal.');
  }
  return path.resolve(root);
}

async function info(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function checkHome(home, create = false) {
  const root = path.parse(home).root;
  let dir = root;
  for (const part of home.slice(root.length).split(path.sep)) {
    dir = path.join(dir, part);
    let item = await info(dir);
    if (!item && !create) return false;
    if (!item) {
      await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      item = await lstat(dir);
    }
    if (!item.isDirectory() || item.isSymbolicLink()) {
      throw new ManagedError('Model paths must be directories without symbolic links.');
    }
  }
  return true;
}

async function verify(stream, spec, output) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.byteLength;
    if (bytes > spec.bytes) throw new ManagedError('Model exceeds its expected size.');
    hash.update(chunk);
    if (output) await output.writeFile(chunk);
  }
  if (bytes !== spec.bytes || hash.digest('hex') !== spec.sha256) {
    throw new ManagedError('Model size or SHA-256 mismatch for ' + spec.name + '. No existing file was replaced.');
  }
}

async function present(home, spec) {
  const file = path.join(home, spec.name);
  const item = await info(file);
  if (!item) return false;
  if (!item.isFile() || item.size !== spec.bytes) {
    throw new ManagedError('Refusing to replace invalid model file ' + spec.name + '.');
  }
  // Avoid re-reading 1.55 GB on every Studio status refresh.
  const stamp = [file, item.dev, item.ino, item.size, item.ctimeMs, item.mtimeMs].join('|');
  if (verified.get(spec.name) !== stamp) {
    await verify(createReadStream(file, { highWaterMark: 1024 * 1024 }), spec);
    verified.set(spec.name, stamp);
  }
  return true;
}

async function download(spec, signal) {
  let url = new URL(spec.name, source);
  for (let hop = 0; hop < 5; hop++) {
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/(^|\.)(modelscope\.cn|aliyuncs\.com)$/i.test(url.hostname)) {
      throw new ManagedError('Blocked an untrusted model download redirect.');
    }
    const response = await fetch(url.href, {
      signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'Accept-Encoding': 'identity' },
    });
    if (response.status === 200 && response.body && !response.redirected) {
      const length = response.headers.get('content-length');
      if (length === null || Number(length) === spec.bytes) return response.body;
      await response.body.cancel();
      throw new ManagedError('Unexpected model download size.');
    }
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.has('location')) {
      throw new ManagedError('ModelScope download failed (HTTP ' + response.status + ').');
    }
    url = new URL(response.headers.get('location'), url);
  }
  throw new ManagedError('Too many model download redirects.');
}

async function save(home, spec) {
  const temp = path.join(home, '.' + spec.name + '.' + randomBytes(12).toString('hex') + '.part');
  const output = await open(temp, 'wx', 0o600);
  const signal = AbortSignal.timeout(60 * 60_000);
  try {
    try {
      await verify(await download(spec, signal), spec, output);
      await output.sync();
    } finally { await output.close(); }
    // A same-directory hard link publishes complete bytes atomically and fails
    // if another process won the race. rename() could replace its destination.
    await link(temp, path.join(home, spec.name));
  } catch (error) {
    if (error instanceof ManagedError) throw error;
    if (signal.aborted) throw new ManagedError('Model download timed out.');
    if (error.code === 'EEXIST' && await present(home, spec)) return;
    throw new ManagedError('Model download failed. Check ModelScope access, free space and hard-link support.');
  } finally { await unlink(temp); }
}

async function install(home) {
  await checkHome(home, true);
  const missing = [];
  for (const spec of files) if (!await present(home, spec)) missing.push(spec);
  for (const spec of missing) await save(home, spec);
  return { model: managedModel.id, status: 'success' };
}

export async function installManaged() {
  const home = modelHome();
  if (!installs.has(home)) {
    installs.set(home, install(home).finally(() => installs.delete(home)));
  }
  return installs.get(home);
}

function inside(dir, child) {
  const relative = path.relative(dir, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

async function runtime() {
  const explicit = process.env.VIDEO2SKILL_LLAMA_SERVER;
  const name = windows ? 'llama-server.exe' : 'llama-server';
  const candidates = [];
  if (explicit) candidates.push(explicit);
  else {
    const local = process.env.LOCALAPPDATA;
    if (windows && local) candidates.push(path.join(local, 'Programs', 'Ollama', 'lib', 'ollama', name));
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (absoluteLocal(dir)) candidates.push(path.join(dir, name));
    }
  }
  const cwd = await realpath(process.cwd());
  for (const file of candidates) {
    if (!absoluteLocal(file)) continue;
    try {
      const target = await realpath(file);
      if (!absoluteLocal(target) || (windows && !/\.exe$/i.test(target))) continue;
      if (inside(project, target) || inside(cwd, target) || inside(cwd, file)) continue;
      if (!(await lstat(target)).isFile()) continue;
      await access(target, constants.X_OK);
      return target;
    } catch { /* Continue searching trusted absolute directories. */ }
  }
}

async function installed(home) {
  if (!await checkHome(home)) return false;
  for (const spec of files) if (!await present(home, spec)) return false;
  return true;
}

export async function managedStatus() {
  const executable = await runtime();
  let ready = false;
  try { ready = await installed(modelHome()); } catch { /* Invalid or unreadable files are not installed. */ }
  return { installed: ready, runtime: Boolean(executable) };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once('error', reject);
    socket.listen({ host, port: 0, exclusive: true }, () => {
      const port = socket.address().port;
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function probe(baseUrl, key) {
  const response = await fetch(baseUrl + '/models', {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(2000),
    headers: { Authorization: 'Bearer ' + key },
  });
  await response.body?.cancel();
  return response.status;
}

async function waitReady(settings, signal) {
  const deadline = Date.now() + 120_000;
  while (!signal.aborted && Date.now() < deadline) {
    // A service accepting arbitrary bearer tokens might own the port.
    const status = await probe(settings.baseUrl, 'invalid').catch(() => 0);
    if (status && status !== 503) {
      if (status === 401 && await probe(settings.baseUrl, settings.apiKey).catch(() => 0) === 200) return;
      throw new ManagedError('Local llama-server authentication check failed.');
    }
    await delay(200, undefined, { signal });
  }
  throw new ManagedError('Timed out waiting for the local llama-server.');
}

// Only load the plugin shipped alongside the trusted Windows Ollama runtime.
// Never accept library names, paths, environment overrides or device flags
// from a project or an MCP tool call.
async function bundledVulkan(executable) {
  if (process.env.VIDEO2SKILL_OLLAMA_VULKAN !== '1') return;
  const local = process.env.LOCALAPPDATA;
  const error = () => new ManagedError('Bundled Vulkan requires the Windows Ollama runtime and its own Vulkan library. Unset VIDEO2SKILL_OLLAMA_VULKAN to use CPU.');
  if (!windows || !local || !absoluteLocal(local)) throw error();
  const lib = path.join(local, 'Programs','Ollama','lib','ollama');
  if (path.relative(path.join(lib,'llama-server.exe'),executable)) throw error();
  const dir = path.join(lib,'vulkan');
  const plugin = path.join(dir,'ggml-vulkan.dll');
  const folder = await info(dir);
  const file = folder?.isDirectory() && !folder.isSymbolicLink() ? await info(plugin) : undefined;
  if (!file?.isFile() || file.isSymbolicLink() || path.relative(plugin,await realpath(plugin))) throw error();
  if (inside(project,plugin) || inside(await realpath(process.cwd()),plugin)) throw error();
  return plugin;
}

function childEnv(apiKey, plugin) {
  const env = { LLAMA_API_KEY: apiKey };
  if (plugin) env.GGML_BACKEND_PATH = plugin;
  // Do not inherit provider keys, custom llama flags or remote model settings.
  for (const key of ['SystemRoot', 'WINDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function watchParent(stop) {
  const listeners = new Map();
  process.once('exit', stop);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const interrupt = () => {
      stop();
      // Restore Node's normal signal behavior unless the host handles it.
      if (!process.listenerCount(signal)) process.kill(process.pid, signal);
    };
    listeners.set(signal, interrupt);
    process.once(signal, interrupt);
  }
  return () => {
    process.off('exit', stop);
    for (const [signal, interrupt] of listeners) process.off(signal, interrupt);
  };
}

export async function withManagedServer(callback) {
  if (typeof callback !== 'function') throw new ManagedError('Provide a local inference callback.');
  const home = modelHome();
  if (!await installed(home)) throw new ManagedError('Run models pull managed:qwen3-vl-2b first.');
  const executable = await runtime();
  if (!executable) throw new ManagedError('Set VIDEO2SKILL_LLAMA_SERVER to a trusted absolute llama-server path outside the workspace.');
  const plugin = await bundledVulkan(executable);
  const port = await freePort();
  const apiKey = randomBytes(32).toString('hex');
  const settings = { provider: 'llama', model: managedModel.id, baseUrl: 'http://' + host + ':' + port + '/v1', apiKey };
  const child = spawn(executable, [
    '-m', path.join(home, files[0].name), '--mmproj', path.join(home, files[1].name),
    '-c', '8192', '-t', '4', '--parallel', '1',
    ...(plugin ? ['--device','Vulkan0','-ngl','99'] : ['-ngl','0']), '--no-webui', '--offline',
    '--host', host, '--port', String(port), '--alias', managedModel.id,
  ], {
    env: childEnv(apiKey,plugin), cwd: path.dirname(executable), windowsHide: true,
    detached: false, shell: false, stdio: 'ignore',
  });
  const stop = () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  const closed = new Promise(resolve => {
    child.on('error', () => { /* A failed spawn also emits close. */ });
    child.once('close', resolve);
  });
  const failed = closed.then(() => { throw new ManagedError('Local llama-server stopped unexpectedly. Check runtime compatibility and available RAM.'); });
  const controller = new AbortController();
  const unwatch = watchParent(stop);
  let timer;
  try {
    await Promise.race([waitReady(settings, controller.signal), failed]);
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ManagedError('Local inference timed out.')), 30 * 60_000);
    });
    return await Promise.race([callback(settings), failed, timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    stop();
    try { await closed; } finally { unwatch(); }
  }
}
