import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fetchArticle, fetchDirectMedia, isDirectMediaUrl } from '../src/article-fetch.mjs';
import { ingest } from '../src/pipeline.mjs';

const url = 'https://videos.example.org/lesson.mp4';
const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d61766331','hex');
const address = '93.184.216.34';
const dnsAnswer = [{address,family:4}];
const signed = 'https://cdn.example.org/opaque?X-Amz-Signature=SECRET&sig=SECRET&jwt=SECRET';

function response(body, headers = {}, statusCode = 200) {
  return Object.assign(Readable.from(Array.isArray(body) ? body : [body]), {
    statusCode, headers: {'content-type':'video/mp4',...headers}
  });
}
const redirect = location => response(Buffer.alloc(0),{location},302);

function network(t, queue, lookup = async () => dnsAnswer) {
  const calls = [];
  t.mock.method(dns,'lookup',lookup);
  t.mock.method(globalThis,'fetch',async()=>{ throw new Error('Unexpected fetch'); });
  for (const transport of [http,https]) {
    t.mock.method(transport,'get',(options,receive)=>{
      calls.push(options);
      const item = queue.shift();
      if (item instanceof Error) throw item;
      if (!item) throw new Error('Unexpected network');
      receive(item);
      return new EventEmitter();
    });
  }
  return calls;
}

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(),'media-url-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('direct media uses the pathname and explicit articles still take priority', async t => {
  for (const ext of ['mp4','MKV','mov','webm']) assert.ok(isDirectMediaUrl(url+'.'+ext+'?x=1#demo'));
  for (const value of [null,'file:///x.mp4','path.mp4','https://example.org/?q=lesson.mp4',url+'/page'])
    assert.equal(isDirectMediaUrl(value),false);
  const calls = network(t,[response(Buffer.from('Open Settings.'),{'content-type':'text/plain'})]);
  assert.equal((await ingest(url,{article:true})).platform,'article');
  assert.equal(calls.length,1);
});

test('signed redirects are private, pinned per hop, and one file feeds speech and vision', async t => {
  const tempDir = await scratch(t);
  const calls = network(t,[redirect(signed),response([mp4.subarray(0,5),mp4.subarray(5)],{
    'content-type':'application/octet-stream','content-disposition':'attachment; filename="../evil.mp4"'
  })]);
  const hosts = [];
  t.mock.method(globalThis,'fetch',async endpoint=>{
    hosts.push(new URL(endpoint).searchParams.get('name'));
    return Response.json({Answer:[{type:1,data:address}]});
  });
  let local, frames;
  const recipe = await ingest(url+'?v=SECRET#SECRET',{
    tempDir, publicDns:true, runner:{}, subtitles:'Ignored sidecar',
    transcribe:'tiny',transcribeLocal:async ({videoPath})=>{
      local = videoPath;
      assert.equal(path.basename(local),'media.mp4');
      assert.equal(path.dirname(path.dirname(local)),tempDir);
      assert.deepEqual(await readFile(local),mp4);
      return [{startSec:0,endSec:1,text:'Open settings'}];
    },
    capture:images=>{frames=images;},frameCount:1,
    ffmpegExecutor:async (_,args)=>{
      if (args.includes('-show_entries')) return {stdout:'2'};
      assert.equal(args[args.indexOf('-i')+1],local);
      await writeFile(args.at(-1),'jpeg');
    }
  });
  assert.equal(frames.length,1);
  assert.equal(recipe.transcription.cues,1);
  assert.equal(recipe.sourceUrl,url);
  assert.doesNotMatch(JSON.stringify(recipe),/SECRET|cdn\.example|media-url-/);
  assert.deepEqual(hosts,['videos.example.org','cdn.example.org']);
  assert.equal(calls.length,2);
  for (const call of calls) {
    assert.equal(call.hostname,address);
    assert.equal(call.servername,call.headers.Host);
    assert.equal(call.rejectUnauthorized,true);
    assert.equal(call.agent,false);
    assert.equal(call.headers['Accept-Encoding'],'identity');
    assert.ok(!Object.keys(call.headers).some(k=>/cookie|authorization|referer/i.test(k)));
  }
  assert.match(calls[1].path,/X-Amz-Signature=SECRET/);
  assert.deepEqual(await readdir(tempDir),[]);
});

test('inspect requests only a prefix and closes servers that ignore Range', async t => {
  const prefix = Buffer.concat([mp4,Buffer.alloc(4096-mp4.length)]);
  const full = Object.assign(new Readable({read(){}}),{headers:{'content-type':'video/mp4'},statusCode:200});
  full.push(prefix);
  const calls = network(t,[response(prefix,{'content-range':'bytes 0-4095/800000'},206),full]);
  for (let i=0;i<2;i++) {
    const recipe = await ingest(url,{inspect:true,runner:{},capture:()=>assert.fail('unexpected capture')});
    assert.equal(recipe.platform,'web');
    assert.equal(calls[i].headers.Range,'bytes=0-4095');
  }
  assert.ok(full.destroyed);
});

test('literal hosts, WebM, Matroska and QuickTime container headers', async t => {
  const ebml = kind=>Buffer.concat([Buffer.from('1a45dfa39f4282','hex'),Buffer.from([128+kind.length]),Buffer.from(kind)]);
  const mov = Buffer.from(mp4);
  mov.write('qt  ',8);
  const calls = network(t,[response(ebml('webm'),{'content-type':'video/webm'}),
    response(ebml('matroska'),{'content-type':'video/x-matroska'}),response(mov,{'content-type':'video/quicktime'})],async()=>[]);
  for (const ext of ['webm','mkv','mov']) await ingest('http://'+address+'/a.'+ext,{inspect:true});
  assert.equal(calls.length,3);
});

test('media and article credential, downgrade, private address and DNS checks are mandatory', async t => {
  const bad = ['http://cdn.example.org/a','https://127.1/a','https://alice:SECRET@cdn.example.org/a',
    'https://cdn.example.org/a?token=SECRET','file:///a','https://cdn.example.org:8443/a'];
  const calls = network(t,[...bad.map(redirect),redirect(signed),redirect('/new')]);
  for (const value of ['https://127.0.0.1/a.mp4','https://[::1]/a.mp4','https://alice:SECRET@videos.example.org/a.mp4',
    url+'?api_key=SECRET',url+'?X-Amz-Signature=SECRET',url+'?sig=SECRET']) {
    await assert.rejects(ingest(value,{inspect:true}), e=>!e.message.includes('SECRET'));
  }
  assert.equal(calls.length,0);
  for (const target of bad) await assert.rejects(ingest(url,{inspect:true}),/public video/,target);
  await assert.rejects(fetchArticle(url),/credentials/);
  const answers = [dnsAnswer,[...dnsAnswer,{family:4,address:'10.0.0.1'}]];
  t.mock.method(dns,'lookup',async()=>answers.shift());
  await assert.rejects(ingest(url,{inspect:true}),/public video/);
  assert.equal(calls.length,bad.length+2);
});

test('oversize, mismatched, partial and encoded responses fail before processing, leaving no files', async t => {
  const tempDir = await scratch(t);
  const cases = [
    [response(mp4,{'content-length':String(512*1024*1024+1)}),/512 MiB/],
    [response(mp4,{'content-encoding':'gzip'}),/Compressed/],
    [response(mp4,{'content-type':'text/html'}),/MIME/],
    [response(Buffer.from('<html>not video</html>')),/container/],
    [response(mp4,{},206),/206/],
    [response(mp4,{'content-length':'3000'}),/Incomplete/],
    [new Error('private/file?sig=SECRET'),/public video/]
  ];
  network(t,[...cases.map(c=>c[0]),response([mp4,mp4])]);
  for (const [item,pattern] of cases) {
    await assert.rejects(ingest(url,{tempDir,capture:()=>assert.fail('unexpected capture')}),e=>{
      assert.doesNotMatch(e.message,/private\/file|SECRET/);
      return pattern.test(e.message);
    });
    assert.deepEqual(await readdir(tempDir),[]);
    if (item instanceof Readable) assert.ok(item.destroyed);
  }
  await assert.rejects(fetchDirectMedia(url,{dir:tempDir,maxBytes:mp4.length}),/512 MiB/);
});

test('deadline covers stalled DNS and body without leaking a partial response', async t => {
  const stalled = Object.assign(new Readable({read(){}}),{headers:{'content-type':'video/mp4'},statusCode:200});
  const calls = network(t,[stalled],()=>new Promise(()=>{}));
  await assert.rejects(fetchDirectMedia(url,{inspect:true,timeoutMs:25}),/timed out/);
  assert.equal(calls.length,0);
  await assert.rejects(fetchDirectMedia('https://'+address+'/a.mp4',{inspect:true,timeoutMs:25}),/timed out/);
  assert.ok(stalled.destroyed);
});

test('decoder errors cannot export scratch paths and leave no media behind', async t => {
  const tempDir = await scratch(t);
  network(t,[response(mp4)]);
  await assert.rejects(ingest(url,{tempDir,transcribe:'tiny',transcribeLocal:async ({videoPath})=>{
    throw new Error('Decoder failed: '+videoPath+'?sig=SECRET');
  }}), error => {
    assert.doesNotMatch(error.message,/SECRET|media-url-|media\.mp4/);
    return /processing failed/.test(error.message);
  });
  assert.deepEqual(await readdir(tempDir),[]);
});

test('operator DNS opt-in matches only the exact host and is rechecked on redirects',async t=>{
  const key = 'VIDEO2SKILL_PUBLIC_DNS_HOSTS';
  const prior = process.env[key];
  t.after(()=>{ if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  process.env[key] = 'mirror.example.org, VIDEOS.example.org ';
  const local=[],remote=[];
  const calls = network(t,[redirect('https://cdn.videos.example.org/a.mp4')],async host=>{
    local.push(host);
    return [{address:'127.0.0.1',family:4}];
  });
  t.mock.method(globalThis,'fetch',async endpoint=>{
    remote.push(new URL(endpoint).searchParams.get('name'));
    return Response.json({Answer:[{type:1,data:address}]});
  });
  await assert.rejects(fetchDirectMedia(url,{inspect:true}),/Unable to read public video/);
  assert.deepEqual(local,['cdn.videos.example.org']);
  assert.deepEqual(remote,['videos.example.org']);
  assert.equal(calls.length,1);
});
