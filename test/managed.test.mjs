import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { installManaged, managedModel, managedStatus, withManagedServer } from '../src/managed.mjs';

const weights = 'Qwen3VL-2B-Instruct-Q4_K_M.gguf';
const projector = 'mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf';
const server = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

async function sandbox(t, download = assert.fail) {
  const home = await mkdtemp(path.join(await realpath(tmpdir()), 'video2skill-managed-'));
  const env = process.env;
  process.env = { VIDEO2SKILL_MODEL_HOME: home, PATH: '' };
  t.after(async () => {
    process.env = env;
    await rm(home, { recursive: true, force: true });
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', (...args) => {
    calls.push(args);
    return download(...args);
  });
  return { home, calls };
}

test('status and inference do not install missing files or contact remote services', async t => {
  const { calls } = await sandbox(t);
  assert.deepEqual(managedModel, { id: 'qwen3-vl-2b', label: 'Qwen3-VL 2B', size: '1.55 GB', vision: true });
  assert.deepEqual(await managedStatus(), { installed: false, runtime: false });
  await assert.rejects(withManagedServer(assert.fail), /models pull managed:qwen3-vl-2b/);
  assert.equal(calls.length, 0);
});

test('only discovers executables outside the workspace in absolute locations', async t => {
  const { home, calls } = await sandbox(t);
  const file = path.join(home, server);
  await writeFile(file, 'fixture only', { mode: 0o700 });
  process.env.VIDEO2SKILL_LLAMA_SERVER = './' + server;
  assert.equal((await managedStatus()).runtime, false);
  process.env.VIDEO2SKILL_LLAMA_SERVER = file;
  assert.equal((await managedStatus()).runtime, true);
  delete process.env.VIDEO2SKILL_LLAMA_SERVER;
  process.env.PATH = ['.', 'relative', home].join(path.delimiter);
  assert.equal((await managedStatus()).runtime, true);
  t.mock.method(process, 'cwd', () => home);
  assert.equal((await managedStatus()).runtime, false);
  assert.equal(calls.length, 0);
});

test('preflight both slots and refuse to overwrite corrupt files even when the first is missing', async t => {
  const { home, calls } = await sandbox(t);
  const file = path.join(home, projector);
  await writeFile(file, 'do not replace');
  await assert.rejects(installManaged(), /Refusing to replace/);
  assert.equal(await readFile(file, 'utf8'), 'do not replace');
  assert.equal((await managedStatus()).installed, false);
  assert.equal(calls.length, 0);
});

test('block traversal and directory symlinks before creating a download', async t => {
  const { home, calls } = await sandbox(t);
  process.env.VIDEO2SKILL_MODEL_HOME = home + path.sep + '../untrusted';
  await assert.rejects(installManaged(), /traversal/);
  const link = path.join(home, 'redirect');
  await symlink(home, link, process.platform === 'win32' ? 'junction' : 'dir');
  process.env.VIDEO2SKILL_MODEL_HOME = path.join(link, 'escaped');
  await assert.rejects(installManaged(), /symbolic links/);
  assert.deepEqual(await readdir(home), ['redirect']);
  assert.equal(calls.length, 0);
});

test('download is pinned, credential-free, bounded and shared between concurrent pulls', async t => {
  const { home, calls } = await sandbox(t, async () => new Response('incomplete'));
  const results = await Promise.allSettled([installManaged(), installManaged()]);
  assert.ok(results.every(r => r.status === 'rejected' && /SHA-256 mismatch/.test(r.reason.message)));
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, 'https://modelscope.cn/models/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/master/' + weights);
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'manual');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity' });
  assert.deepEqual(await readdir(home), []);
});

test('refuse untrusted download redirects and discard oversized, partial and interrupted transfers', async t => {
  const responses = [
    [() => Response.redirect('http://cdn.modelscope.cn/file'), /untrusted/],
    [() => Response.redirect('https://modelscope.cn.example/file'), /untrusted/],
    [() => Response.redirect('https://user:secret@modelscope.cn/file'), /untrusted/],
    [() => new Response('secret', { status: 206 }), /HTTP 206/],
    [() => new Response('secret', { headers: { 'Content-Length': '1107409953' } }), /download size/],
    [() => { throw new Error('secret'); }, /download failed/],
  ];
  let index = 0;
  const { home, calls } = await sandbox(t, () => responses[index++][0]());
  for (const [, pattern] of responses) {
    await assert.rejects(installManaged(), error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.stack, /secret/);
      return true;
    });
    assert.deepEqual(await readdir(home), []);
  }
  assert.equal(calls.length, responses.length);
});

test('allow HTTPS ModelScope CDN redirects with a finite hop count', async t => {
  const { home, calls } = await sandbox(t, () => Response.redirect('https://cdn.modelscope.cn/model'));
  await assert.rejects(installManaged(), /Too many/);
  assert.equal(calls.length, 5);
  assert.deepEqual(await readdir(home), []);
});

// Stand in for the two verified local files. No weights or native binaries are
// needed to exercise startup, authentication and cleanup in the offline suite.
async function mockRuntime(t, home) {
  const records = new Map([
    [path.join(home, weights), { byteLength: 1107409952, digest: '089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae' }],
    [path.join(home, projector), { byteLength: 445053216, digest: 'f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82' }],
  ]);
  const exe = path.join(home, server);
  await writeFile(exe, 'fixture only', { mode: 0o700 });
  process.env.VIDEO2SKILL_LLAMA_SERVER = exe;
  process.env.OPENAI_API_KEY = 'never-inherit';
  const stat = fsp.lstat;
  t.mock.method(fsp, 'lstat', async file => records.has(file)
    ? { isFile: () => true, size: records.get(file).byteLength } : stat(file));
  t.mock.method(fs, 'createReadStream', file => [records.get(file)]);
  t.mock.method(crypto, 'createHash', () => {
    let digest;
    return { update(chunk) { digest = chunk.digest; }, digest: () => digest };
  });
  const children = [];
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const child = Object.assign(new EventEmitter(), {
      command, args, options, pid: 1, signalCode: null, exitCode: null,
      kill(signal) {
        this.signalCode = signal;
        queueMicrotask(() => this.emit('close'));
      },
    });
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return children;
}

test('launch a private CPU server per callback and reap it on success, failure and wrong service', async t => {
  let acceptAnyKey = false;
  const { home, calls } = await sandbox(t, (_, opts) => ({
    status: acceptAnyKey || opts.headers.Authorization === 'Bearer ' + children.at(-1).options.env.LLAMA_API_KEY ? 200 : 401,
  }));
  const children = await mockRuntime(t, home);
  const listeners = () => ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map(name => process.listenerCount(name));
  const before = listeners();
  process.env.GGML_BACKEND_PATH = 'untrusted';
  const settings = await withManagedServer(async options => options);
  assert.equal(settings.provider, 'llama');
  assert.equal(settings.model, managedModel.id);
  assert.match(settings.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  assert.ok(calls.every(([url, opts]) => url === settings.baseUrl + '/models' && opts.redirect === 'error'));
  const { command, args, options } = children[0];
  assert.equal(command, path.join(home, server));
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(args[args.indexOf('--port') + 1], new URL(settings.baseUrl).port);
  assert.ok(args.includes('--offline') && args.includes('--no-webui'));
  assert.equal(options.env.LLAMA_API_KEY, settings.apiKey);
  assert.equal(options.env.OPENAI_API_KEY, undefined);
  assert.equal(options.env.GGML_BACKEND_PATH, undefined);
  assert.equal(args[args.indexOf('-ngl') + 1], '0');
  assert.ok(!args.includes(settings.apiKey));
  assert.ok(!options.shell && !options.detached && options.windowsHide);
  await assert.rejects(withManagedServer(async () => { throw new Error('test callback failed'); }), /test callback failed/);
  acceptAnyKey = true;
  await assert.rejects(withManagedServer(assert.fail), /authentication check failed/);
  assert.equal(children.length, 3);
  assert.equal(new Set(children.map(c => c.options.env.LLAMA_API_KEY)).size, 3);
  assert.ok(children.every(c => c.signalCode === 'SIGKILL'));
  assert.deepEqual(listeners(), before);
});

test('managed Vulkan is opt-in and accepts only the library bundled with the trusted Ollama executable',async t=>{
  const { home } = await sandbox(t, (_, opts) => ({
    status: opts.headers.Authorization === 'Bearer ' + children.at(-1).options.env.LLAMA_API_KEY ? 200 : 401,
  }));
  const children=await mockRuntime(t,home);
  process.env.VIDEO2SKILL_OLLAMA_VULKAN='1';
  process.env.GGML_BACKEND_PATH='untrusted';
  process.env.LOCALAPPDATA=home;
  await assert.rejects(withManagedServer(assert.fail),/Bundled Vulkan/);
  assert.equal(children.length,0);
  if (process.platform !== 'win32') return;
  const lib=path.join(home,'Programs','Ollama','lib','ollama');
  const dir=path.join(lib,'vulkan');
  await fsp.mkdir(lib,{recursive:true});
  const exe=path.join(lib,server);
  await writeFile(exe,'test');
  process.env.VIDEO2SKILL_LLAMA_SERVER=exe;
  await assert.rejects(withManagedServer(assert.fail),/Bundled Vulkan/);
  const file=path.join(dir,'ggml-vulkan.dll');
  const other=path.join(home,'other');
  await fsp.mkdir(other);
  await writeFile(path.join(other,'ggml-vulkan.dll'),'test');
  await symlink(other,dir,'junction');
  await assert.rejects(withManagedServer(assert.fail),/Bundled Vulkan/);
  await fsp.unlink(dir);
  await fsp.mkdir(dir);
  await writeFile(file,'test');
  await withManagedServer(async()=>true);
  assert.equal(children.length,1);
  const {options,args}=children[0];
  assert.equal(options.env.GGML_BACKEND_PATH,file);
  assert.equal(args[args.indexOf('--device')+1],'Vulkan0');
  assert.equal(args[args.indexOf('-ngl')+1],'99');
});
