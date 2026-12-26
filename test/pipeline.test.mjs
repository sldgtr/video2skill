import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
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
