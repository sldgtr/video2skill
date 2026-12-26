import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { startStudio } from '../src/studio.mjs';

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
  let payload,auth;
  const service=createServer(async(req,res)=>{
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
  assert.doesNotMatch(JSON.stringify(payload),/Unrelated discussion|example-key/);
  assert.match(result.data.markdown,/Test workflow/);
  assert.doesNotMatch(JSON.stringify(result.data),/example-key/);
  assert.ok(result.data.report.ok);
  assert.notEqual(result.data.id,data.id);
  assert.equal((await post('rehearse',{id:result.data.id})).data.ok,true);
});
