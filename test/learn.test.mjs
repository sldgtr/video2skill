import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { learnTutorial, sourceKind } from '../src/learn.mjs';
import { createLearningTools } from '../src/learn-tools.mjs';
import { verifyBundle } from '../src/verify.mjs';
import { runSource } from '../src/run.mjs';
import { prepareReview, reason } from '../src/workflow.mjs';
import { compileTranscript } from '../src/compiler.mjs';

async function scratch(t) {
  const dir = await mkdtemp(path.resolve('learn-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const text = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n打开导出设置。\n\n00:05:02.000 --> 00:05:06.000\n选择 PNG，宽度设为 1366。\n\n00:11:00.000 --> 00:11:04.000\n另存副本，不要覆盖原文件。';

test('learning a pasted tutorial keeps its content ID, action sequence and labels', async () => {
  const result = await learnTutorial(text,{kind:'text',mode:'host'});
  assert.equal(result.modelRequests,0);
  assert.equal(result.recipe.segments.length,3);
  assert.deepEqual(result.recipe.segments.map(c=>c.refs),[['S1'],['S2'],['S3']]);
  assert.ok(result.skill.includes('1366'));
  assert.match(result.skill,/C3.*11:00/);
  assert.match(result.skill,/不要覆盖原文件/);
  const tools=createLearningTools();
  const reply=await tools.start({source:text,kind:'text',mode:'host'});
  assert.equal(reply.sourceId,result.recipe.id);
  assert.equal(reply.totalSegments,3);
  assert.equal(reply.status,'ready');
  assert.equal(reply.saved,false);
  assert.deepEqual(reply.segments.map(s=>s.evidence[0].time),[1,302,660]);
});

test('auto identifies public links and supported files without sending a request',()=>{
  for (const [value,kind] of [
    ['https://youtu.be/abcdefghijk','video'],['https://www.bilibili.com/video/BV1xx411c7mD','video'],
    ['https://example.org/demo.Mp4?download=1','video'],['https://example.org/guide?src=.mov','article'],
    ['https://example.org/guide','article'],['my file.MOV','video'],['C:/temp/a.srt','captions'],
    ['guide.html','article'],['BV1xx411c7mD','video']
  ]) assert.equal(sourceKind(value),kind);
  assert.throws(()=>sourceKind('unknown.pdf'));
});

test('MCP outputs require a new workspace subfolder, system errors withhold private path names', async t=>{
  const dir=await scratch(t);
  const tools=createLearningTools();
  const options={source:'Open Settings',kind:'text',mode:'host'};
  for (const outDir of ['.',dir,'../out',path.relative(process.cwd(),dir)]) {
    await assert.rejects(tools.start({...options,outDir}));
  }
  assert.deepEqual(await readdir(dir),[]);
  const outDir=path.relative(process.cwd(),path.join(dir,'new-skill'));
  const result=await tools.start({...options,outDir});
  assert.ok(result.saved);
  assert.ok((await verifyBundle(outDir)).ok);
  await assert.rejects(tools.start({...options,outDir}));
  const sample=path.join(dir,'bad.bcc');
  await writeFile(sample,'sessionid=SYNTHETIC_IDENTIFIER');
  for (const source of [sample,path.join(dir,'missing-private-file.mp4')]) {
    await assert.rejects(tools.start({source,mode:'host'}),e=>{
      assert.doesNotMatch(e.message,/SYNTHETIC|missing-private-file|learn-|Users|home\//);
      return true;
    });
  }
});

test('slow MCP learning is resumable, paged, private to a process, and never resubmitted',async()=>{
  let unblock, executions=0;
  const release=new Promise(r=>{unblock=r;});
  const tools=createLearningTools(async (src,opts)=>{
    executions++;
    await release;
    return learnTutorial(src,opts);
  });
  const input={kind:'text',mode:'host',waitSeconds:0,focus:'full',budget:1000,
    source:Array.from({length:100},(_,i)=>'Click '+i+' '+'x'.repeat(220)).join('\n')};
  const job=await tools.start(input);
  assert.equal(job.status,'working');
  await assert.rejects(tools.start(input),/already/);
  await assert.rejects(createLearningTools().get(job),/expired/);
  unblock();
  const first=await tools.get(job);
  assert.equal(first.status,'ready');
  assert.equal(first.nextPage,2);
  const last=await tools.get({ticket:job.ticket,page:first.totalSegments});
  assert.equal(last.nextPage,null);
  assert.match(last.segments.at(-1).evidence.at(-1).text,/Click 99/);
  assert.equal(executions,1);
});

test('MCP only uses model configuration from the server, returns safe diagnostics',async()=>{
  const calls=[
    {source:text,kind:'text',apiKey:'dummy-KEY'},{source:text,kind:'text',mode:'local'},
    {source:text,kind:'text',maxFrames:37},{source:text,kind:'text',outDir:'.'},
    {source:'Cookie: id=HIDDEN_DEMO; p=HIDDEN_DEMO\nOpen a file.',kind:'text',focus:'full'},
    {source:'examples/practice/pass.md',practice:true}
  ].map((args,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'learn_tutorial',arguments:args}}));
  const res=spawnSync(process.execPath,['bin/video2skill-mcp.mjs'],{encoding:'utf8',input:calls.join('\n')+'\n',
    env:{...process.env,VIDEO2SKILL_LEARN_LOCAL:'',VIDEO2SKILL_PROVIDER:'openai'}});
  assert.equal(res.status,0);
  assert.doesNotMatch(res.stdout,/dummy-KEY|HIDDEN_DEMO/);
  const results=res.stdout.trim().split('\n').map(x=>JSON.parse(x).result);
  assert.equal(results.length,6);
  results.slice(0,4).forEach(x=>assert.ok(x.isError));
  assert.match(results[4].content[0].text,/REDACTED/);
  assert.equal(JSON.parse(results[5].content[0].text).practice.status,'passed');
});

test('even fixed frame processing cannot exceed an explicit one-request limit',async t=>{
  const dir=await scratch(t),file=path.join(dir,'movie.mp4');
  await writeFile(file,'test');
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw new Error('no network')});
  await assert.rejects(runSource(file,{frameCount:1,maxRequests:1,provider:'lmstudio',
    ffmpegExecutor: async (cmd,args)=>args.includes('-show_entries') ? {stdout:'3'} : writeFile(args.at(-1),'test')
  }),/needs 2 requests/);
  assert.equal(calls,0);
  await assert.rejects(runSource(null,{text,segmentSeconds:300,provider:'openai'}),/needs 3 requests/);
  assert.equal(calls,0);
});

test('model skipping an explicit action triggers a chapter-specific gap warning',async()=>{
  const recipe=prepareReview(compileTranscript('WEBVTT\n\n00:00.000 --> 00:02.000\nClick Open\n\n00:16.000 --> 00:17.000\nClick Save'),{segmentSeconds:15});
  let part=0;
  const result=await reason(recipe,[],{},async()=>JSON.stringify({goal:'Edit',steps:part++?[]:[{text:'Click Open',refs:['S1']}]}));
  assert.match(result.warnings.join('\n'),/C2.*S2/);
});

test('learning and practice CLI retain repeat operations and distinguish a proposed repair',async t=>{
  const dir=await scratch(t);
  const f=path.join(dir,'repeat.vtt');
  await writeFile(f,'WEBVTT\n\n00:00.000 --> 00:01.000\nmkdir out\n\n00:01.000 --> 00:02.000\nmkdir out\n');
  const cli = (...args)=>spawnSync(process.execPath,['bin/video2skill.mjs',...args],{encoding:'utf8'});
  const repeat=cli(f,'--format','json','--practice');
  assert.equal(repeat.status,2);
  assert.equal(JSON.parse(repeat.stdout).steps.length,2);
  assert.match(repeat.stderr,/"status":"failed"/);
  const pass=cli('learn','examples/practice/pass.md','--mode','host','--practice','--out',path.join(dir,'copy'));
  assert.equal(pass.status,0,pass.stderr);
  assert.match(pass.stderr,/"status":"passed"/);
  const original=await readFile('examples/practice/repair.md','utf8');
  const fix=cli('learn','examples/practice/repair.md','--mode','host','--practice','--format','json');
  assert.equal(fix.status,2,fix.stderr);
  assert.match(fix.stderr,/"recheck":"passed"/);
  assert.equal(await readFile('examples/practice/repair.md','utf8'),original);
});

test('learning can save a separately verified revision only on an explicit practice request',async t=>{
  const dir=await scratch(t);
  const source=await readFile('examples/practice/repair.md','utf8');
  const opts={source,kind:'text',mode:'host',practice:true};
  const tools=createLearningTools();
  const repairDir=path.relative(process.cwd(),path.join(dir,'repair'));
  for (const args of [{practice:false},{outDir:repairDir}])
    await assert.rejects(tools.start({...opts,repairDir,...args}));
  assert.deepEqual(await readdir(dir),[]);
  const preview=await tools.start(opts);
  assert.equal(preview.practice.status,'failed');
  assert.equal(preview.practice.proposedFix.recheck,'passed');
  assert.equal(preview.revision,undefined);
  assert.deepEqual(await readdir(dir),[]);
  const result=await tools.start({...opts,repairDir});
  assert.equal(result.practice.status,'failed');
  assert.equal(result.saved,false);
  assert.equal(result.revision.saved,true);
  assert.equal(result.revision.practice,'passed');
  assert.equal(result.revision.originalId,result.sourceId);
  assert.notEqual(result.revision.sourceId,result.sourceId);
  assert.deepEqual((await readdir(repairDir)).sort(),['SKILL.md','recipe.json','revised-source.md']);
  assert.ok((await verifyBundle(repairDir)).ok);
  for(const invalid of [dir,'../escape',repairDir]){
    const rejected=await tools.start({...opts,repairDir:invalid});
    assert.equal(rejected.practice.status,'failed');
    assert.equal(rejected.revision.saved,false);
    assert.equal(rejected.sourceId,preview.sourceId);
    assert.ok(!JSON.stringify(rejected).includes(dir));
  }
});

test('learning errors distinguish model caches, video processing and runtime failures without leaking input',async()=>{
  for (const [prefix,hint] of [
    ['Local speech recognition failed: Whisper small is not cached.',/cache/],
    ['Local speech recognition failed.',/Whisper/],
    ['Bundled Vulkan requires a trusted installation.',/vision runtime/],
    ['No usable frames found.',/FFmpeg/],
    ['Invalid screen reading.',/screen reading/],
    ['Invalid workflow JSON.',/workflow validation/]
  ]) {
    const jobs=createLearningTools(async()=>{throw new Error(prefix+' PRIVATE_VALUE');});
    await assert.rejects(jobs.start({source:'draft.mp4'}),e=>hint.test(e.message)&&!e.message.includes('PRIVATE_VALUE'));
  }
});
