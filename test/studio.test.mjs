import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { startStudio, studioOptions } from '../src/studio.mjs';

async function session(t) {
  const {server,url} = await startStudio();
  const {origin,hash} = new URL(url);
  assert.equal(server.address().address, '127.0.0.1');
  t.after(()=>{ server.closeAllConnections(); server.close(); });
  const headers = {origin, 'X-Video2Skill': hash.slice(1), 'Content-Type':'application/json'};
  const post = async (endpoint,data,override) => {
    const r = await fetch(origin+'/api/'+endpoint,{method:'POST',headers:{...headers,...override},
      body:Buffer.isBuffer(data)?data:JSON.stringify(data)});
    return {status:r.status, data:await r.json()};
  };
  return {origin,post};
}

test('Studio protects the session, doesn’t accept raw file paths or auto-send data', async t => {
  const {origin,post}=await session(t);
  const home = await fetch(origin);
  assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  assert.match(await home.text(),/Workflow studio/);
  assert.equal((await fetch(origin+'/src/speech-worker.py')).status,403);
  const body = {kind:'article',text:'# Intro\nClick Save.'};
  for (const headers of [{origin:'https://example.org'},{'X-Video2Skill':'wrong'},{origin:'null'}]) {
    assert.equal((await post('prepare',body,headers)).status,403);
  }
  for (const kind of ['videoUrl','articleUrl']) {
    for (const text of ['C:/test.mp4','http://127.0.0.1/','file:///demo.md','https://youtube.com.attacker.invalid/watch']) {
      assert.equal((await post('prepare',{kind,text})).status,400);
    }
  }
  const {data} = await post('prepare',body);
  assert.equal(data.report.ok,true);
  assert.ok(data.recipe.brief.evidence.length);
  assert.equal((await post('rehearse',{id:data.id})).data.ok,true);
  assert.equal((await post('reason',{id:data.id, provider:'custom'})).status,400);
  await post('prepare',{kind:'article',text:'Next, select Language.'});
  assert.equal((await post('reason',{id:data.id,provider:'managed'})).status,400);
});

test('Studio authorization demo accepts only a private empty request and leaves the preview unchanged', async t=>{
  const {origin,post}=await session(t);
  const endpoint='authorization-demo';
  assert.equal((await fetch(origin+'/api/'+endpoint)).status,403);
  for (const headers of [{origin:'https://example.org'},{'X-Video2Skill':'wrong'}])
    assert.equal((await post(endpoint,{},headers)).status,403);
  for (const payload of [null,[],true,'',Buffer.alloc(0),{confirmed:true},{id:'preview'},{destination:'custom'},{extra:null}])
    assert.equal((await post(endpoint,payload)).status,400);
  assert.equal((await post(endpoint+'?confirmed=true',{})).status,400);
  assert.equal((await post(endpoint,{}, {'Content-Type':'text/plain'})).status,400);

  const baseline=await post(endpoint,{});
  assert.equal(baseline.status,200);
  const {data:preview}=await post('prepare',{kind:'article',text:'# PrivateFixture\nSelect CSV.\nSend the report.'});
  assert.ok(preview.recipe.parameters.some(p=>p.kind==='destination'));
  const {status,data}=await post(endpoint,{});
  assert.equal(status,200);
  assert.equal(data.simulation,true);
  assert.deepEqual(data,baseline.data);
  assert.equal(data.ok,true);
  assert.ok(data.scenarios.every(s=>s.passed && s.expected===s.actual));
  assert.ok(data.scenarios.some(s=>s.actual==='blocked' && s.reason && s.commits===0));
  assert.ok(data.scenarios.some(s=>s.actual==='consumed' && s.commits===1));
  assert.doesNotMatch(JSON.stringify(data),/PrivateFixture/);
  assert.equal((await post('rehearse',{id:preview.id})).status,200);
});

test('Studio serves the shared X parser and requires article consent even on an opted-in host', async t=>{
  const {origin,post}=await session(t);
  const old=process.env.VIDEO2SKILL_X_POSTS;
  t.after(()=>{if(old===undefined) delete process.env.VIDEO2SKILL_X_POSTS; else process.env.VIDEO2SKILL_X_POSTS=old;});
  process.env.VIDEO2SKILL_X_POSTS='1';
  const home=await (await fetch(origin)).text();
  assert.match(home,/id="x-posts" type="checkbox">/);
  const parser=await fetch(origin+'/x-status.mjs');
  assert.match(parser.headers.get('content-type'),/javascript/);
  assert.match(await parser.text(),/export function parseXStatusUrl/);
  const text='https://x.com/example/status/123';
  for (const xPosts of [undefined,false,'true']) {
    const result=await post('prepare',{kind:'articleUrl',text,xPosts});
    assert.equal(result.status,400);
    assert.match(result.data.error,/lookup is disabled/);
  }
  for (const suffix of ['/video/bad','?token=private','/video/1.mp4']) {
    const result=await post('prepare',{kind:'videoUrl',text:text+suffix});
    assert.equal(result.status,400);
    assert.doesNotMatch(result.data.error,/private/);
  }
});

test('Studio permits gallery downloads only for a public X article with both permissions', async t => {
  const {origin,post} = await session(t);
  const home = await (await fetch(origin)).text();
  assert.match(home, /id="gallery" type="checkbox" autocomplete="off" disabled>/);
  assert.match(home, /pbs\.twimg\.com/);
  const helpers = await fetch(origin + '/visual-evidence.mjs');
  assert.match(helpers.headers.get('content-type'), /javascript/);
  assert.match(await helpers.text(), /export function validMetrics/);
  const article = {kind:'articleUrl',text:'https://x.com/example/status/123',xPosts:true,gallery:true};
  for (const update of [{xPosts:false},{xPosts:'true'},{xPosts:undefined},{gallery:'true'},{gallery:1},
    {kind:'article'},{kind:'videoUrl'},{text:'https://example.invalid/status/123'},
    {text:article.text+'?token=secret'},{text:'https://x.com/example'}]) {
    const result = await post('prepare',{...article,...update});
    assert.equal(result.status,400);
    assert.match(result.data.error,/Gallery requires/);
    assert.doesNotMatch(result.data.error,/secret/);
  }
  for (const gallery of [undefined,false]) {
    const opts = studioOptions({...article,gallery,visualReview:true},false);
    assert.equal(opts.gallery,undefined);
    assert.equal(opts.visualReview,undefined);
    assert.equal(opts.segmentSeconds,undefined);
  }
  const opts = studioOptions(article,false);
  assert.equal(opts.gallery,true);
  assert.equal(opts.visualReview,true);
  assert.equal(opts.segmentSeconds,300);
  assert.equal(studioOptions({...article,segmentSeconds:90},false).segmentSeconds,90);
});

test('Studio measures frames from both JSON video links and local upload parameters', () => {
  for (const frameCount of [1,'1',6,'auto']) {
    const opts = studioOptions({frameCount},true);
    assert.equal(opts.visualReview,true);
    assert.equal(opts.gallery,undefined);
  }
  for (const frameCount of [0,'0',undefined]) {
    assert.equal(studioOptions({frameCount,visualReview:true},true).visualReview,undefined);
  }
});

test('Studio requires independent audio approval and consumes upload tickets at most once',async t=>{
  const {post}=await session(t);
  const config={provider:'custom',apiKey:'test-secret',model:'test',baseUrl:'http://127.0.0.1:9876/v1'};
  assert.equal((await post('speech-session',config)).status,400);
  const {data} = await post('speech-session',{...config,approved:true});
  assert.doesNotMatch(JSON.stringify(data),/test-secret/);
  assert.ok(data.ticket);
  const fail = ()=>post('video?ext=txt',Buffer.from('empty'),{'X-Speech-Ticket':data.ticket});
  assert.match((await fail()).data.error,/video file/i);
  assert.match((await fail()).data.error,/session expired/);
});

test('Studio sends just the brief to a loopback fixture, then rehearses the exact reviewed output',async t=>{
  const {post}=await session(t);
  let payload,auth,demoStatus;
  const service=createServer(async(req,res)=>{
    demoStatus=(await post('authorization-demo',{})).status;
    let raw='';
    for await (const part of req) raw+=part;
    payload=JSON.parse(raw);
    auth=req.headers.authorization;
    const content=JSON.stringify({goal:'Test workflow',steps:[{text:'Click Save',refs:['S1']}]});
    res.end(JSON.stringify({choices:[{message:{content}}]}));
  });
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  t.after(()=>{service.closeAllConnections(); service.close();});
  const {data} = await post('prepare',{kind:'article',text:'Click Save.\nUnrelated discussion.',focus:'focused'});
  const result=await post('reason',{id:data.id,provider:'custom',model:'fixture',
    baseUrl:'http://127.0.0.1:'+service.address().port+'/v1',apiKey:'example-key',approved:true});
  assert.equal(result.status,200);
  assert.equal(auth,'Bearer example-key');
  assert.equal(demoStatus,409);
  assert.doesNotMatch(JSON.stringify(payload),/Unrelated discussion|example-key/);
  assert.match(result.data.markdown,/Test workflow/);
  assert.doesNotMatch(JSON.stringify(result.data),/example-key/);
  assert.ok(result.data.report.ok);
  assert.notEqual(result.data.id,data.id);
  assert.equal((await post('rehearse',{id:result.data.id})).data.ok,true);
});

test('practice revision uses only the current preview, leaves the original intact, and checks consent',async t=>{
  const {post}=await session(t);
  const {readFile}=await import('node:fs/promises');
  const text=await readFile('examples/practice/repair.md','utf8');
  const {data:{id}}=await post('prepare',{kind:'article',text});
  assert.equal((await post('practice-repair',{id},{'X-Video2Skill':'wrong'})).status,403);
  assert.equal((await post('practice',{id})).data.status,'failed');
  const {data:copy}=await post('practice-repair',{id,action:'mkdir untrusted'});
  assert.equal(copy.practice.status,'passed');
  assert.equal(copy.action,'mkdir demo');
  assert.doesNotMatch(copy.text,/untrusted/);
  assert.equal((await post('practice',{id})).data.status,'failed');
  const other=await post('prepare',{kind:'article',text:'# A different source\nSelect a language.'});
  assert.equal((await post('practice-repair',{id})).status,400);
  assert.equal((await post('practice-repair',{id:other.data.id})).status,400);
});
