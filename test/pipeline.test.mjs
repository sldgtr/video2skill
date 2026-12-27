import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { ingest, renderSkill } from '../src/index.mjs';
import { sampleVtt } from './fixtures.mjs';

test('local sidecar and portable frame paths', async t => {
  const dir = await mkdtemp(path.resolve('media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'clip.mp4');
  await writeFile(input, '');
  await writeFile(path.join(dir,'clip.en.vtt'), sampleVtt);
  const recipe = await ingest(input, { frames: true, outDir: dir, ffmpegExecutor: async (_, args) => writeFile(args.at(-1),'frame') });
  assert.ok(recipe.steps.length && recipe.keyframes.length);
  assert.match(renderSkill(recipe), /\(\.\/keyframes\/frame-/);
});

test('local sidecars prefer exact names and accept language tags and caption flags', async t => {
  const dir = await mkdtemp(path.resolve('media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'lesson.mp4');
  await writeFile(input, '');
  await mkdir(path.join(dir, 'lesson.en.mkv'));
  for (const suffix of ['en', 'zh-Hans-CN', 'pt_BR', 'es-419', 'eng.forced', 'sdh', 'en-US.cc', 'default.fr.SDH']) {
    const file = path.join(dir, 'lesson.' + suffix + '.vtt');
    await writeFile(file, sampleVtt);
    assert.ok((await ingest(input, { transcribeHook: assert.fail })).steps.length, suffix);
    await rm(file);
  }
  await writeFile(path.join(dir, 'lesson.en.vtt'), sampleVtt);
  await writeFile(path.join(dir, 'lesson.srt'), '1\n00:00:01,000 --> 00:00:02,000\nClick Exact\n');
  assert.equal((await ingest(input)).steps[0].text, 'Click Exact');
});

test('a sibling episode cannot suppress transcription, even with language-like video names', async t => {
  const dir = await mkdtemp(path.resolve('media-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'lesson.mp4');
  await writeFile(input, '');
  const similar = path.join(dir, 'lesson.part2.mp4');
  await writeFile(similar, '');
  const speech = {
    transcribe: 'small',
    transcribeLocal: async ({ videoPath }) => {
      assert.equal(videoPath, input);
      return [{ startSec: 0, endSec: 1, text: 'Click First' }];
    }
  };
  for (const [video, caption] of [
    ['lesson.part2.mp4', 'lesson.part2.srt'],
    ['lesson.part20.mov', 'lesson.part20.en.forced.srt'],
    ['lesson.en.MKV', 'lesson.en.srt'],
    ['lesson.en.webm', 'lesson.en.default.sdh.srt'],
    ['lesson.fr.forced.mp4', 'lesson.fr.forced.cc.srt'],
    [null, 'lesson.part3.fr.srt'],
    [null, 'lesson.en.part4.srt']
  ]) {
    const file = path.join(dir, caption);
    if (video) await writeFile(path.join(dir, video), '');
    await writeFile(file, '1\n00:00:01,000 --> 00:00:02,000\nClick Other\n');
    const recipe = await ingest(input, speech);
    assert.equal(recipe.steps[0].text, 'Click First', caption);
    assert.equal(recipe.transcription.cues, 1);
    if (video) {
      assert.equal((await ingest(path.join(dir, video))).steps[0].text, 'Click Other');
      if (video.startsWith('lesson.part20.')) assert.deepEqual((await ingest(similar)).steps, []);
      if (path.join(dir, video) !== similar) await rm(path.join(dir, video));
    }
    await rm(file);
  }
});

test('inspect reads only metadata and caption failures clean up scratch space', async t => {
  const tempDir = await mkdtemp(path.resolve('scratch-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  let count = 0;
  const runner = {
    fetchInfo: async () => ({ title: 'Installation', description: 'sudo apt install git' }),
    fetchSubtitles: async () => { count++; throw new Error('offline'); }
  };
  const url = 'https://vimeo.com/123';
  const preview = await ingest(url, { tempDir, runner, inspect: true });
  assert.equal(count, 0);
  assert.equal(preview.risk, 'high');
  const output = await ingest(url, { tempDir, runner });
  assert.equal(count, 1);
  assert.match(output.warnings.join(' '), /offline/);
  assert.deepEqual(await readdir(tempDir), []);
});

test('keep signed retrieval URLs out of exported video source metadata', async () => {
  const source = 'https://vimeo.com/123?token=PRIVATE_EXAMPLE&dl=1#private';
  const recipe = await ingest(source, { inspect: true, runner: { fetchInfo: async url => {
    assert.equal(url, source);
    return {title:'Private lesson'};
  }}});
  assert.equal(recipe.sourceUrl,'https://vimeo.com/123');
});

test('frame export creates its parent but will not reuse the frame folder', async t=>{
  const dir=await mkdtemp(path.resolve('media-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const input=path.join(dir,'clip.mp4');
  await writeFile(input,'');
  const options={frames:true,outDir:path.join(dir,'new','target'),subtitles:sampleVtt,
    ffmpegExecutor:async(_,args)=>writeFile(args.at(-1),'frame')};
  assert.ok((await ingest(input,options)).keyframes.length);
  await assert.rejects(ingest(input,options),{code:'EEXIST'});
});
