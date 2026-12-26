import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyReview, compileArticle, prepareBrief, prepareSource, modelInput, reason,
  renderSkill, runSource, verifyRecipe, ingest, verifyBundle } from '../src/index.mjs';
import { compile } from '../src/browser.mjs';

const action = (text, refs) => JSON.stringify({goal:'Test', steps:[{text,refs}]});

test('article selection keeps structured steps and inline controls, with a shared browser result', async () => {
  const text = '<nav>Share</nav><article><h1>Publish</h1><ol><li>Sign in</li><li>Open a document</li>' +
    '<li>Click <button>Save</button> to continue.</li><li>Share</li></ol></article>';
  const result = await runSource(null, {text, article:true,focus:'focused'});
  const expected = ['Publish','Sign in','Open a document','Click Save to continue.','Share'];
  assert.deepEqual(result.brief.evidence.map(b => b.text),expected);
  assert.deepEqual(compile(text,'article').recipe.brief, result.brief);
  assert.ok(verifyRecipe(result).ok);
});

test('mixed narrative is trimmed before the model sees it, including Chinese prose', async () => {
  const text = '# 导出\n这是背景介绍。打开项目。点击导出。选择无损格式。\n如果出现错误，请勿继续。\n~~~sh\nsudo npm install -g demo\n~~~';
  const recipe = await runSource(null,{article:true,text,focus:'focused'});
  const {prompt} = modelInput(recipe);
  assert.doesNotMatch(prompt, /背景介绍/);
  assert.match(prompt, /选择无损格式/);
  assert.match(prompt, /如果出现错误/);
  assert.equal(recipe.brief.evidence.at(-1).line, 5);
  assert.equal(recipe.risk, 'high');
  const step = recipe.brief.evidence.at(-1);
  const result = applyReview(recipe, action('Install the utility.',[step.id]));
  assert.equal(result.workflow.steps[0].requiresConfirmation,true);
  assert.equal(result.risk,'high');
  assert.match(renderSkill(result), /\*\*STOP\*\*/);
  assert.match(renderSkill(result), /背景介绍/);
  assert.equal(verifyRecipe(result).ok,true);
});

test('sensitive blocks are masked before selection, source order and risk markers survive the budget', async () => {
  const text = ['# Setup','-----BEGIN PRIVATE KEY-----','FAKE-SECRET-ONE','FAKE-SECRET-TWO','-----END PRIVATE KEY-----',
    'export OPENAI_API_KEY=synthetic-value','Open preferences.', 'Never delete the active profile.',
    'sudo echo ' + 'A'.repeat(110)].join('\n');
  const recipe = compileArticle(text);
  for (const focus of ['focused','balanced','full']) {
    const brief = prepareBrief(recipe,{focus,budget:100});
    assert.doesNotMatch(JSON.stringify(brief),/FAKE-SECRET|synthetic-value/);
    assert.ok(brief.evidence.some(b=>b.risks.length));
    assert.ok(brief.stats.outputChars>100);
    const {prompt} = modelInput({brief:prepareBrief(recipe,{focus}),visualEvidence:[]},'token=REDACT_ME');
    assert.doesNotMatch(prompt,/FAKE-SECRET|synthetic-value|REDACT_ME/);
    assert.match(prompt,/REDACTED/);
  }
  assert.ok(recipe.steps.some(s=>s.text.includes('synthetic-value')));
});

test('the model receives only selected evidence and cannot write its own references or erase warnings', async () => {
  const recipe = await runSource(null,{article:true,text:'# Setup\nAn old anecdote.\nOpen the project.',focus:'focused'});
  assert.throws(()=>applyReview(recipe,action('Do it',['S2'])), /reference/);
  assert.throws(()=>applyReview(recipe,action('Do it',[])), /reference/);
  assert.throws(()=>applyReview(recipe,'plain text'), /JSON/);
  assert.throws(()=>applyReview(recipe,JSON.stringify({goal:'Test',steps:[]})), /actions/);
  const result = await reason(recipe,[],{provider:'custom',apiKey:'private-value'},async req=>{
    assert.equal(req.images.length,0);
    assert.doesNotMatch(req.prompt,/anecdote|private-value/);
    return action('sudo install this',['S3']);
  });
  assert.equal(result.risk,'high');
  assert.equal(result.workflow.hazards.length,1);
  assert.equal(result.workflow.steps[0].requiresConfirmation,true);
  assert.doesNotMatch(JSON.stringify(result),/private-value/);
  assert.equal(recipe.workflow,undefined);
});

test('visual observations are aligned with their frame and never replace the transcript', async () => {
  const recipe = await runSource(null,{text:'Open settings.'});
  recipe.visualEvidence = [{id:'F1',timestampSec:2}];
  const images = [{mime:'image/jpeg',data:'ZmFrZQ==',timestampSec:2}];
  let count = 0;
  const result = await reason(recipe,images,{provider:'custom'},async ({prompt,images})=>{
    if (++count === 1) {
      assert.equal(images.length,1);
      assert.doesNotMatch(prompt,/Open settings/);
      return JSON.stringify({F1:'Language: Italian'});
    }
    assert.match(prompt,/Italian/);
    assert.equal(images.length,0);
    return action('Select Italian',['S1','F1']);
  });
  assert.equal(count,2);
  assert.match(renderSkill(result),/Screen F1 at 2s/);
  assert.equal(verifyRecipe(result).ok,true);
  assert.equal(result.steps[0].text,'Open settings.');
  assert.doesNotMatch(JSON.stringify(result),/ZmFrZQ/);
  await assert.rejects(reason(recipe,images,{},async()=> '{}'),/missing/);
  assert.throws(()=>applyReview(recipe,action('Proceed',['F1'])),/reference/);
});

test('the enhanced path preserves non-adjacent repeated cues and source IDs are stable', async () => {
  const text = 'WEBVTT\n\n00:01.000 --> 00:02.000\nClick OK\n\n00:05.000 --> 00:06.000\nClick Cancel\n\n00:09.000 --> 00:10.000\nClick OK';
  const a = await runSource(null,{text});
  assert.deepEqual(a.steps.map(s=>s.timestampSec),[1,5,9]);
  assert.deepEqual(a.brief.evidence.map(b=>b.time),[1,5,9]);
  assert.equal(a.id,(await runSource(null,{text})).id);
  assert.notEqual(a.id,(await runSource(null,{text:text.replace('Cancel','Retry')})).id);
});

test('missing captions download media only once for speech and visual samples, then remove temporary files', async t => {
  const tempDir = await mkdtemp(path.join(await realpath(tmpdir()),'v2s-workflow-'));
  t.after(()=>rm(tempDir,{recursive:true,force:true}));
  let downloads=0;
  const runner = {
    fetchInfo:async()=>({title:'How to',durationSec:5}),
    fetchSubtitles:async()=>({cues:[]}),
    downloadVideo:async (_, {dir})=>{ downloads++;return path.join(dir,'movie.mp4'); }
  };
  const transcribeLocal = async()=>[{text:'Open settings',startSec:1,endSec:2}];
  const ffmpegExecutor = async (cmd,args)=>writeFile(args.at(-1),'test');
  const url='https://vimeo.com/123456';
  const {recipe,images}=await prepareSource(url,{runner,transcribe:'tiny',transcribeLocal,ffmpegExecutor,tempDir,frameCount:1});
  assert.equal(downloads,1);
  assert.equal(images.length,1);
  const noSpeech = async()=>{throw new Error('No audio track found in the video.');};
  const silent = await prepareSource(url,{runner,transcribe:'tiny',transcribeLocal:noSpeech,ffmpegExecutor,tempDir,frameCount:1});
  assert.equal(silent.images.length,1);
  assert.equal(silent.recipe.transcription,undefined);
  assert.match(silent.recipe.warnings.join(' '),/No speech found/);
  await assert.rejects(prepareSource(url,{runner,transcribe:'tiny',transcribeLocal:async()=>{throw new Error('No model installed');},ffmpegExecutor,tempDir,frameCount:1}),/No model/);
  const priorDownloads = downloads;
  assert.equal(recipe.transcription.engine,'faster-whisper');
  assert.equal(recipe.steps[0].timestampSec,1);
  assert.deepEqual(await readdir(tempDir),[]);
  runner.fetchSubtitles=async()=>({cues:await transcribeLocal()});
  await ingest(url,{runner,tempDir,speechApi:{provider:'custom'},transcribeApi:assert.fail});
  assert.equal(downloads,priorDownloads);
  runner.fetchSubtitles=async()=>null;
  const untimed=await ingest(url,{runner,tempDir,speechApi:{provider:'custom'},transcribeApi:async()=>[{text:'node --test',startSec:null,endSec:null}]});
  assert.equal(untimed.steps[0].timestampSec,null);
  assert.match(untimed.warnings.join(' '),/untimed/);
  const mixed = await ingest(url,{runner,tempDir,speechApi:{provider:'custom'},transcribeApi:async()=>[
    {text:'Open file',startSec:1,endSec:2},{text:'Select export',startSec:null,endSec:null},
    {text:'Click Save',startSec:7,endSec:8}]});
  assert.deepEqual(mixed.steps.map(s=>s.text),['Open file','Select export','Click Save']);
  assert.ok(mixed.steps.every(s=>s.timestampSec === null));
});

test('CLI imports Markdown, emits a brief, rehearses and verifies a fresh bundle', async t => {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()),'v2s-article-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli = (...args)=>execFileSync(process.execPath,['bin/video2skill.mjs',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  const example='examples/workflow-article.md';
  const brief=JSON.parse(cli(example,'--format','brief','--focus','focused'));
  assert.ok(brief.stats.omitted>0);
  cli(example,'--out',dir,'--rehearse');
  assert.ok(JSON.parse(cli('verify',dir)).ok);
  const recipe=JSON.parse(await readFile(path.join(dir,'recipe.json'),'utf8'));
  await writeFile(path.join(dir,'SKILL.md'),renderSkill(recipe));
  assert.ok((await verifyBundle(dir)).ok);
  assert.throws(()=>cli(example,'--format','brief','--provider','openai'));
});

test('workflow notes may contain plain arrows and are not treated as caption timestamps', async () => {
  const recipe = await runSource(null, {text:'Open menu\nSelect File --> Export\nClick Save'});
  assert.equal(recipe.steps.length,3);
  assert.equal(recipe.steps[1].text,'Select File --> Export');
});

test('a frame citation alone cannot justify a number invented during synthesis', async () => {
  const {recipe} = await prepareSource(null,{text:'Select a mode.'});
  recipe.visualEvidence = [{id:'F1',timestampSec:6.18,observation:'Selection: Focused, Character limit: 450'}];
  for (const text of ['Set Selection to 100%', 'Set the limit to 45', 'Set it to 6.18']) {
    const result = applyReview(recipe, action(text,['F1']));
    assert.equal(result.workflow.steps[0].requiresConfirmation,true);
    assert.match(result.warnings.join('\n'),/uncited numeric/);
    assert.match(renderSkill(result),/\*\*STOP\*\*/);
    assert.ok(verifyRecipe(result).ok);
    result.workflow.steps[0].requiresConfirmation=false;
    assert.equal(verifyRecipe(result).ok,false);
  }
  assert.equal(applyReview(recipe,action('Set the limit to 450',['F1'])).workflow.steps[0].requiresConfirmation,false);
  assert.equal(applyReview(recipe,action('Set the limit to 450',['S1'])).workflow.steps[0].requiresConfirmation,true);
});
