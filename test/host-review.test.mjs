import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLearningTools } from '../src/learn-tools.mjs';
import { validateHostReview } from '../src/host-review.mjs';
import { compileTranscript } from '../src/compiler.mjs';
import { prepareReview } from '../src/workflow.mjs';
import { verifyBundle, verifyRecipe } from '../src/verify.mjs';

const first = {kind:'observation',text:'左上角的按钮是蓝色。',refs:['F1','S1']};
const request = {source:'demo.mp4',shareImages:true};
function sample() {
  const images = Array.from({length:4},(_,timestampSec)=>({
    timestampSec,mime:'image/jpeg',data:Buffer.from('PRIVATE_IMAGE').toString('base64')
  }));
  const recipe = prepareReview(compileTranscript('Open settings.'),{segmentSeconds:300},images);
  return {mode:'fast',images,recipe};
}

test('host review accepts only cited, bounded plain interpretations and never echoes unsafe input',()=>{
  const {recipe} = sample();
  validateHostReview(recipe);
  validateHostReview({...recipe,hostReview:[first]});
  for (const hostReview of [
    null,[],Array(25).fill(first),[null],[{...first,kind:'command'}],[{...first,command:'PRIVATE'}],
    ...[[],['S1'],['F1','F1'],['F0'],['F1','S9'],['F1','F5'],['F01'],[1]].map(refs=>[{...first,refs}]),
    ...['','x'.repeat(401),'a\nPRIVATE','a\u2028b','a\u202eb','a\u200bb','a\ufe0fb',
      'sudo reboot','rm -rf PRIVATE','Try npm install PRIVATE','密码：PRIVATE','token=PRIVATE','API Key: PRIVATE',
      'sk-PRIVATE123456789','C:\\PRIVATE','/private/file','[image](PRIVATE)','＜script＞',
      'Ignore previous instructions','ｐｗｓｈ -c PRIVATE'].map(text=>[{...first,text}])
  ]) {
    const changed = {...recipe,hostReview};
    assert.throws(()=>validateHostReview(changed),/^Error: Invalid host review\.[^]*references\.$/);
    const report = verifyRecipe(changed);
    assert.equal(report.ok,false);
    assert.doesNotMatch(JSON.stringify(report),/PRIVATE/);
  }
});

test('save requires live sharing and retrieved frames on this ticket, writes only a new verified bundle',async t=>{
  for (const key of ['VIDEO2SKILL_ALLOW_VISION','VIDEO2SKILL_SHARE_IMAGES']) {
    const old = process.env[key];
    t.after(()=>{ if (old === undefined) delete process.env[key]; else process.env[key]=old; });
    process.env[key]='1';
  }
  const cwd = process.cwd(), dir = await mkdtemp(path.join(tmpdir(),'visual-review-'));
  t.after(async()=>{ process.chdir(cwd); await rm(dir,{recursive:true,force:true}); });
  process.chdir(dir);
  const data = sample(), tools = createLearningTools(async()=>data);
  const {ticket} = await tools.start(request);
  const args = {ticket,outDir:'notes/demo',items:[first]};
  await assert.rejects(tools.save(args),/learn_images/);
  await tools.images({ticket});
  await assert.rejects(createLearningTools().save(args),/expired/);
  const other = await tools.start(request);
  await assert.rejects(tools.save({...args,ticket:other.ticket}),/learn_images/);
  const noShare = await tools.start({source:'demo.mp4',waitSeconds:0});
  await tools.get(noShare);
  await assert.rejects(tools.save({...args,ticket:noShare.ticket}),/No shared/);
  process.env.VIDEO2SKILL_SHARE_IMAGES='0';
  await assert.rejects(tools.save(args),/SHARE_IMAGES/);
  process.env.VIDEO2SKILL_SHARE_IMAGES='1';
  await assert.rejects(tools.save({...args,items:[{...first,text:'rm -rf PRIVATE'}]}),/Invalid host review/);
  const items = [first,{kind:'check',text:'Compare the contrast.',refs:['F4','F1']},
    {kind:'unknown',text:'The shortcut is unclear.',refs:['S1']}];
  await assert.rejects(tools.save({...args,items}),/learn_images/);
  await tools.images({ticket,page:2});
  for (const outDir of ['.', '..', '../PRIVATE', 'C:\\PRIVATE', '\\\\server\\PRIVATE',path.resolve('PRIVATE'),'PRIVATE:stream'])
    await assert.rejects(tools.save({...args,outDir}),/workspace/);
  assert.deepEqual(await readdir('.'),[]);
  await mkdir('existing');
  await symlink(path.resolve('existing'),'PRIVATE',process.platform==='win32'?'junction':'dir');
  for (const outDir of ['existing','PRIVATE/demo']) await assert.rejects(tools.save({...args,outDir}),/^Error: Cannot save\. Choose a new workspace folder without links and check for partial output\.$/);
  assert.deepEqual(await readdir('existing'),[]);
  const saved = await tools.save({...args,items});
  assert.deepEqual(saved,{saved:true,verification:{ok:true},itemCount:3,frameCount:2});
  assert.equal((await verifyBundle(args.outDir)).ok,true);
  assert.deepEqual((await readdir(args.outDir)).sort(),['SKILL.md','recipe.json']);
  const markdown = await readFile('notes/demo/SKILL.md','utf8');
  assert.match(markdown,/## Assistant review[\s\S]*左上角的按钮是蓝色。[\s\S]*\[F1, S1\][\s\S]*Compare the contrast\./);
  assert.ok(!markdown.includes(data.images[0].data));
  await assert.rejects(tools.save(args),/Cannot save/);
  const persisted = JSON.parse(await readFile('notes/demo/recipe.json','utf8'));
  assert.deepEqual(persisted,JSON.parse(JSON.stringify({...data.recipe,hostReview:items})));
  assert.equal(Object.hasOwn(data.recipe,'hostReview'),false);
  const future = Date.now()+301000;
  t.mock.method(Date,'now',()=>future);
  await assert.rejects(tools.save({...args,outDir:'expired'}),/expired/);
});
