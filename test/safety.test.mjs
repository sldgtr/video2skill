import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { compileTranscript, ingest, buildInfoArgs } from '../src/index.mjs';
import { writeBundle } from '../src/output.mjs';
import { sampleVtt } from './fixtures.mjs';

async function scratch(t) {
  const dir = await mkdtemp(path.resolve('safety-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('never run a command from captions, preserve existing files', async t => {
  const dir = await scratch(t);
  const cmd = 'node -e "require(\'fs\').writeFileSync(\'' + path.basename(dir) + '/marker\', \'ran\')"';
  const recipe = compileTranscript(cmd);
  await writeFile(path.join(dir, 'SKILL.md'), 'original');
  await assert.rejects(writeBundle(recipe, dir, true), { code: 'EEXIST' });
  assert.deepEqual(await readdir(dir), ['SKILL.md']);
  assert.equal(await readFile(path.join(dir, 'SKILL.md'), 'utf8'), 'original');
});

test('reject links and traversal within the workspace', async t => {
  const dir = await scratch(t);
  const link = path.join(dir, 'link');
  const target = path.join(dir, 'target');
  await mkdir(target);
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  const r = compileTranscript('node --test');
  await assert.rejects(writeBundle(r, link, true), /symbolic link/);
  await assert.rejects(writeBundle(r, 'x/../bad', true), /Unsafe/);
  assert.deepEqual(await readdir(target), []);
});

test('yt-dlp arguments terminate options before untrusted input', () => {
  assert.deepEqual(buildInfoArgs('--exec=bad').slice(-2), ['--','--exec=bad']);
});

test('missing captions preserve unknown risk and never invent instructions', async t => {
  const dir = await scratch(t);
  const input = path.join(dir,'video.mp4');
  await writeFile(input, '');
  const r = await ingest(input);
  assert.equal(r.risk, 'unknown');
  assert.deepEqual(r.steps, []);
  assert.ok(r.warnings.length);
  const transcribed = await ingest(input, { transcribeHook: () => sampleVtt });
  assert.ok(transcribed.steps.length);
  const supplied = await ingest(input, { subtitles: sampleVtt, transcribeHook: assert.fail });
  assert.deepEqual(supplied, transcribed);
});

test('metadata errors other than missing binary propagate', async () => {
  await assert.rejects(ingest('https://youtu.be/dQw4w9WgXcQ', {
    runner: { fetchInfo() { throw new Error('blocked'); } }, fetchImpl: assert.fail
  }), /blocked/);
});

for (const mode of ['frames','disabled','failed']) {
  test('Bilibili runner and frame cleanup: ' + mode, async t => {
    const dir = await scratch(t);
    let downloads = 0;
    const runner = {
      fetchInfo: async () => ({ title: '测试', description: 'npm test' }),
      fetchSubtitles: async () => ({ cues: [{ startSec: 1, text: '打开终端' }] }),
      downloadVideo: async (_, { dir }) => { downloads++; return path.join(dir, 'test.mp4'); }
    };
    const result = await ingest('BV1xx411c7mD', {
      runner, tempDir: dir, outDir: dir, frames: mode !== 'disabled',
      ffmpegExecutor: async (_, args) => {
        if (mode === 'failed') throw new Error('codec unavailable');
        await writeFile(args.at(-1), 'image');
      }
    });
    assert.equal(downloads, Number(mode !== 'disabled'));
    assert.equal(result.platform, 'bilibili');
    assert.ok(result.steps.some(s => s.command === 'npm test'));
    assert.equal(result.keyframes.length > 0, mode === 'frames');
    if (mode === 'failed') assert.match(result.warnings.join(' '), /codec unavailable/);
    assert.ok((await readdir(dir)).every(name => name === 'keyframes'));
  });
}
