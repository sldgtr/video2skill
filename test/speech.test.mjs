import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { installSpeechModel, speechModels, transcribeLocal } from '../src/speech.mjs';

const sample = [{ text: 'Open settings.', startSec: 0.1, endSec: 1.2 }];

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'video2skill-speech-'));
  const videoPath = path.join(home, '--教程 & sample.mp4');
  await writeFile(videoPath, '');
  const previous = process.env.VIDEO2SKILL_PYTHON;
  delete process.env.VIDEO2SKILL_PYTHON;
  t.after(async () => {
    if (previous === undefined) delete process.env.VIDEO2SKILL_PYTHON;
    else process.env.VIDEO2SKILL_PYTHON = previous;
    await rm(home, { recursive: true, force: true });
  });
  return { home, videoPath };
}

test('inference uses one hidden offline worker, keeps filenames literal and leaves no sidecars', async t => {
  const opts = await fixture(t);
  const calls = [];
  const executor = async (command, args, options) => {
    calls.push({ command, args, options });
    return { stdout: JSON.stringify(sample), stderr: 'diagnostics' };
  };
  assert.deepEqual(await transcribeLocal({ ...opts, executor, timeoutMs: 567 }), sample);
  assert.equal(calls.length, 1);
  const { command, args, options } = calls[0];
  assert.ok(command.startsWith(path.join(opts.home, 'venv') + path.sep));
  assert.deepEqual(args.slice(-4), ['transcribe', 'small', opts.videoPath, '']);
  assert.equal(options.windowsHide, true);
  assert.equal(options.timeoutMs, 567);
  assert.equal(options.env.HF_HUB_OFFLINE, '1');
  assert.equal(options.env.TRANSFORMERS_OFFLINE, '1');
  assert.deepEqual(await readdir(opts.home), [path.basename(opts.videoPath)]);
});

test('custom Python and local model directories work without any implicit setup', async t => {
  const opts = await fixture(t);
  process.env.VIDEO2SKILL_PYTHON = path.join(opts.home, 'my python');
  const calls = [];
  const executor = async (command, args) => {
    assert.equal(command, process.env.VIDEO2SKILL_PYTHON);
    calls.push(args);
    return { stdout: JSON.stringify(args.includes('install') ? { cached: true } : sample) };
  };
  assert.equal((await installSpeechModel('small', { ...opts, executor })).cached, true);
  await transcribeLocal({ ...opts, model: opts.home, language: 'ZH', executor });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].slice(-2), ['install', 'small']);
  assert.deepEqual(calls[1].slice(-4), ['transcribe', opts.home, opts.videoPath, 'zh']);
});

test('only explicit install prepares a dedicated environment, once for concurrent models', async t => {
  const opts = await fixture(t);
  assert.ok(['tiny', 'base', 'small'].every(id => speechModels.some(m => m.id === id && m.size && m.label)));
  const calls = [];
  const executor = async (command, args, options) => {
    calls.push({ command, args });
    assert.equal(options.windowsHide, true);
    return { stdout: '{"cached":false}' };
  };
  const results = await Promise.all(['tiny', 'base'].map(id => installSpeechModel(id, { ...opts, executor })));
  assert.deepEqual(results.map(r => [r.id, r.installed, r.cached]), [['tiny', true, false], ['base', true, false]]);
  const setup = calls.filter(call => call.command === 'uv');
  assert.equal(setup.filter(call => call.args.includes('venv')).length, 1);
  const pip = setup.find(call => call.args.includes('pip'));
  assert.ok(pip.args.includes('--offline'));
  const python = pip.args[pip.args.indexOf('--python') + 1];
  assert.ok(python.startsWith(path.join(opts.home, 'venv') + path.sep));
  assert.equal(calls.filter(call => call.command === python).length, 2);
});

test('without uv, pip only targets a dedicated virtual environment', async t => {
  const opts = await fixture(t);
  const calls = [];
  const executor = async (command, args) => {
    if (command === 'uv') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    if (args.includes('-c')) return { stdout: 'system-python\n' };
    calls.push({ command, args });
    return { stdout: '{"cached":true}' };
  };
  await installSpeechModel('tiny', { ...opts, executor });
  assert.equal(calls[0].command, 'system-python');
  assert.deepEqual(calls[0].args.slice(-2), ['venv', path.join(opts.home, 'venv')]);
  assert.ok(calls[1].command.startsWith(path.join(opts.home, 'venv') + path.sep));
  assert.ok(calls[1].args.includes('--require-virtualenv'));
  assert.equal(calls[2].command, calls[1].command);
});

test('setup refuses an unrelated interpreter and hides private package-index errors', async t => {
  const opts = await fixture(t);
  const executor = async (command, args) => {
    if (args.includes('pip')) throw Object.assign(new Error('private-index-credential'), { code: 'EPROCESS' });
    return { stdout: '' };
  };
  await assert.rejects(installSpeechModel('small', { ...opts, executor }), error =>
    /Could not prepare/.test(error.message) && !error.message.includes('credential'));
  const python = path.join(opts.home, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  await mkdir(path.dirname(python), { recursive: true });
  await writeFile(python, '');
  await assert.rejects(installSpeechModel('small', { ...opts, executor: assert.fail }), /virtual environment/);
});

test('malformed inputs cannot select a repository or add worker options', async t => {
  const opts = { ...await fixture(t), executor: assert.fail };
  await assert.rejects(installSpeechModel('../bad', opts), /Choose/);
  await assert.rejects(transcribeLocal({ ...opts, videoPath: 'https://example.test/a.mp4' }), /local media/);
  await assert.rejects(transcribeLocal({ ...opts, model: 'user/repo' }), /Choose/);
  await assert.rejects(transcribeLocal({ ...opts, language: '--exec=bad' }), /language code/);
});

test('missing runtime, silent media, invalid output and timeouts surface without retrying online', async t => {
  const opts = await fixture(t);
  const output = stdout => transcribeLocal({ ...opts, executor: async () => ({ stdout }) });
  const fail = err => transcribeLocal({ ...opts, executor: async () => { throw err; } });
  await assert.rejects(fail({ code: 'ENOENT' }), /Install a speech model/);
  await assert.rejects(fail({ code: 'ETIMEDOUT' }), { code: 'ETIMEDOUT' });
  await assert.rejects(fail({ code: 'EPROCESS', stderr: 'No audio track found.' }), /No audio track/);
  await assert.rejects(output('[]'), /No speech detected/);
  await assert.rejects(output('unexpected'), /Invalid response/);
  await assert.rejects(output('[{"text":"test","startSec":2,"endSec":1}]'), /Invalid timestamps/);
});
