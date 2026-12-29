import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLearningTools } from '../src/learn-tools.mjs';

function configure(t,...enabled) {
  for (const flag of ['ALLOW_VISION','SHARE_IMAGES','LEARN_FAST','LEARN_LOCAL','GALLERY','X_POSTS']) {
    const key = 'VIDEO2SKILL_'+flag;
    const old = process.env[key];
    t.after(()=>{ if (old === undefined) delete process.env[key]; else process.env[key]=old; });
    process.env[key] = enabled.includes(flag) ? '1' : '0';
  }
}

// Synthetic opaque bytes only. No codec, network, model or persistent media.
function sample(count=4, size=32) {
  const images = Array.from({length:count},(_,i)=>({
    mime:'image/jpeg',data:Buffer.alloc(size,i+1).toString('base64'),path:'PRIVATE_FILE'
  }));
  const visualEvidence = images.map(({data,path},i)=>({
    id:'F'+(i+1),...(i ? {timestampSec:i} : {line:7,sourceRef:'S1'}),
    observation:'Open settings',ocr:{engine:'mock',text:'Save'},metrics:{lightness:44},
    ...(i && {sameAs:'F1'}),data,path
  }));
  const recipe = {
    brief:{evidence:[{id:'S1',text:'Settings'}]},visualEvidence,visualSummary:{total:count},
    segments:[{id:'C1',refs:['S1',...visualEvidence.map(f=>f.id)]}]
  };
  return {mode:'fast',modelRequests:0,images,recipe};
}

const request = {source:'demo.mp4',shareImages:true};

test('fast and gallery defaults respect operator switches, host mode and explicit opt-outs', async t=>{
  configure(t,'ALLOW_VISION','LEARN_FAST','LEARN_LOCAL','GALLERY','X_POSTS');
  const calls=[];
  const tools = createLearningTools(async (_,options)=>{calls.push(options);return sample();});
  const first=await tools.start({source:'demo.mp4'});
  assert.equal(first.ticket,undefined);
  assert.equal(first.imageAccess,undefined);
  await tools.start({source:'demo.mp4',mode:'host'});
  await tools.start({source:'demo.mp4',mode:'local',gallery:false});
  process.env.VIDEO2SKILL_ALLOW_VISION='0';
  await tools.start({source:'demo.mp4'});
  await assert.rejects(tools.start({...request,mode:'host'}),/text only/);
  await assert.rejects(tools.start(request),/SHARE_IMAGES/);
  await assert.rejects(tools.start({source:'demo.mp4',mode:'fast'}),/ALLOW_VISION/);
  assert.deepEqual(calls.map(o=>[o.mode,o.gallery,o.hostForText]),[
    ['fast',true,true],['host',false,true],['local',false,true],['auto',false,true]
  ]);
});

test('shared images are scoped to an approved job, never included in chapter text or resubmitted',async t=>{
  configure(t,'ALLOW_VISION','SHARE_IMAGES');
  const data=sample();
  let count=0;
  const tools=createLearningTools(async (_,options)=>{
    count++;
    assert.equal(options.mode,'fast');
    return data;
  });
  const pending=await tools.start({...request,waitSeconds:0});
  await assert.rejects(tools.images(pending),/learn_result/);
  const ready=await tools.get(pending);
  assert.equal(ready.ticket,pending.ticket);
  assert.equal(ready.imageAccess.totalPages,2);
  assert.equal(ready.visualSummary.total,4);
  assert.equal(ready.segments[0].evidence[1].ocr.text,'Save');
  assert.equal(ready.segments[0].evidence[1].metrics.lightness,44);
  assert.equal(ready.segments[0].evidence[2].sameAs,'F1');
  assert.equal(ready.segments[0].evidence[1].observation,'Open settings');
  assert.doesNotMatch(JSON.stringify(ready),/PRIVATE_FILE|AQEBAQEB/);
  const {content}=await tools.images(ready);
  const meta=JSON.parse(content[0].text);
  assert.deepEqual(meta.frames,[{id:'F1',line:7,sourceRef:'S1'},{id:'F2',timestampSec:1},{id:'F3',timestampSec:2}]);
  assert.equal(meta.nextPage,2);
  assert.deepEqual(content.slice(1),data.images.slice(0,3).map(({data})=>({type:'image',mimeType:'image/jpeg',data})));
  const last=await tools.images({ticket:ready.ticket,page:2});
  assert.equal(last.content.length,2);
  assert.equal(JSON.parse(last.content[0].text).nextPage,null);
  await assert.rejects(tools.images({ticket:ready.ticket,page:3}),/range/);
  await assert.rejects(tools.get({ticket:ready.ticket,page:2}),/segment/);
  await assert.rejects(createLearningTools().images(ready),/expired/);
  assert.equal(count,1);
  const unshared=await tools.start({source:'demo.mp4',mode:'fast',waitSeconds:0});
  await tools.get(unshared);
  await assert.rejects(tools.images(unshared),/No shared/);
  process.env.VIDEO2SKILL_SHARE_IMAGES='0';
  await assert.rejects(tools.images(ready),/SHARE_IMAGES/);
});

test('every chapter retains visual summaries while the byte limit evicts only images',async t=>{
  configure(t,'ALLOW_VISION','SHARE_IMAGES');
  const sampleSet=sample(1,2*1024*1024);
  const {recipe,images}=sampleSet;
  for (let i=2;i<=7;i++) {
    images.push(images[0]);
    recipe.visualEvidence.push({...recipe.visualEvidence[0],id:'F'+i});
  }
  recipe.visualSummary.total=7;
  recipe.brief.evidence[0].text='a'.repeat(20001);
  recipe.segments.push({id:'C2',refs:['F2']});
  const tools=createLearningTools(async()=>sampleSet);
  const first=await tools.start(request);
  assert.equal(first.nextPage,2);
  const second=await tools.get({ticket:first.ticket,page:2});
  assert.equal(second.nextPage,null);
  assert.deepEqual(second.visualSummary,recipe.visualSummary);
  assert.equal(second.imageAccess.totalPages,7);
  await tools.start(request);
  await assert.rejects(tools.images(first),/expired/);
  assert.equal((await tools.get(first)).status,'ready');
});

test('image access expires independently from chapters and has bounded page size and job count',async t=>{
  configure(t,'ALLOW_VISION','SHARE_IMAGES');
  const tools=createLearningTools(async()=>sample(2,1024*1024+1));
  const first=await tools.start(request);
  assert.equal(first.imageAccess.totalPages,2);
  assert.equal((await tools.images(first)).content.length,2);
  await tools.start(request);
  await tools.start(request);
  const fourth=await tools.start(request);
  await assert.rejects(tools.images(first),/expired/);
  t.mock.method(Date,'now',()=>Date.parse(fourth.imageAccess.expiresAt));
  await assert.rejects(tools.images(fourth),/expired/);
  assert.equal((await tools.get(fourth)).imageAccess.expired,true);
});

test('unavailable and malformed image sets cannot be fetched',async t=>{
  configure(t,'ALLOW_VISION','SHARE_IMAGES');
  const data=sample();
  data.mode='host';
  const tools=createLearningTools(async()=>data);
  const text=await tools.start(request);
  assert.equal(text.imageAccess.count,0);
  assert.equal(text.ticket,undefined);
  data.mode='fast';
  data.images[0].mime='image/png';
  const pending=await tools.start({...request,waitSeconds:0});
  await assert.rejects(tools.get(pending),/verified image set/);
  await assert.rejects(tools.images(pending),/verified image set/);
});
