import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import { readGallery } from '../src/gallery.mjs';

const cdn = 'https://pbs.twimg.com/media/';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAOElEQVR4nO3RwQ0AMAjDwFRi/5XTEcyHn2+AIJnXNpfmdD0eWPAHyETIRMhEyETIRMhEyETIRCEfP+8Dewk/pooAAAAASUVORK5CYII=', 'base64');
const jpg = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEsAAQEAAAAAAAAAAAAAAAAAAAAHAQEAAAAAAAAAAAAAAAAAAAAAEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAIAAgAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8Av4AAAAAAAP/Z','base64');
const photo = (name,line=1) => ({ url:cdn + name,line });
const address = {family:4,address:'93.184.216.34'};
function image(body=png, headers={}, statusCode=200) {
  return Object.assign(Readable.from([body]), {statusCode,headers:{'content-type':'image/png',...headers}});
}

function offline(t, responses=[], lookup=async()=>[address]) {
  for (const key of ['VIDEO2SKILL_PUBLIC_DNS_HOSTS','VIDEO2SKILL_FFMPEG_PATH']) {
    const old = process.env[key];
    delete process.env[key];
    t.after(()=>{ if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const resolver = t.mock.method(dns,'lookup',lookup);
  const doh = t.mock.method(globalThis,'fetch',async()=>Response.json({Answer:[{type:1,data:address.address}]}));
  const calls = [];
  t.mock.method(https,'get',(options,receive)=>{
    calls.push(options);
    receive(responses.shift());
    return new EventEmitter();
  });
  return { calls,resolver,doh };
}

test('reject invalid paths, ports, credentials and alternate hosts before DNS', async t=>{
  const {calls,resolver,doh} = offline(t);
  const bad = ['http://pbs.twimg.com/media/A.png','https://@pbs.twimg.com/media/X.png',
    'https://pbs.twimg.com:443/media/X.jpg','https://pbs.twimg.com.example/media/a.png',
    cdn+'a/../x.png',cdn+'%2e/a.png',cdn+'b.png\n',cdn+'x.svg',cdn+'X?format=svg',cdn+'x.gif'];
  const result = await readGallery(bad.map(url=>({url,line:1})));
  assert.equal(result.images.length,0);
  assert.equal(result.warnings.length,bad.length+1);
  assert.equal(calls.length + resolver.mock.callCount() + doh.mock.callCount(),0);
});

test('requests pin addresses, strip tracking, require exact DNS opt-in and never follow redirects', async t=>{
  const {calls,resolver,doh} = offline(t,[image(png,{location:'https://secret'},302), image(png,{},403)]);
  const input = [photo('Ab-C_1.jpg?name=small&token=secret#secret')];
  process.env.VIDEO2SKILL_PUBLIC_DNS_HOSTS = 'twimg.com,api.fxtwitter.com';
  const result = await readGallery(input,{publicDns:'true'});
  assert.match(result.warnings[0],/redirect/);
  process.env.VIDEO2SKILL_PUBLIC_DNS_HOSTS = 'pbs.twimg.com';
  await readGallery(input);
  assert.equal(resolver.mock.callCount(),1);
  assert.equal(doh.mock.callCount(),1);
  assert.equal(doh.mock.calls[0].arguments[0],'https://dns.google/resolve?type=A&name=pbs.twimg.com');
  assert.equal(calls.length,2);
  for (const opts of calls) {
    assert.equal(opts.hostname,address.address);
    assert.equal(opts.servername,'pbs.twimg.com');
    assert.equal(opts.headers.Host,opts.servername);
    assert.equal(opts.path,'/media/Ab-C_1?format=jpg&name=orig');
    assert.equal(opts.agent,false);
    assert.equal(opts.rejectUnauthorized,true);
  }
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});

test('private answers and stalled DNS do not reach HTTPS, including late resolutions', async t=>{
  let release, first=true;
  const {calls} = offline(t,[],async()=>{
    if (first) { first=false; return [address,{address:'127.0.0.1',family:4}]; }
    return new Promise(resolve=>{release=resolve;});
  });
  const result = await readGallery([photo('x.jpg'),photo('y.jpg')],{batchTimeoutMs:20});
  assert.match(result.warnings[1],/timed out/);
  release([address]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,0);
});

test('reject bad MIME, encoded responses, partial bodies, forged headers, pixel and byte bombs',async t=>{
  const bomb = Buffer.from(png);
  bomb.writeUInt32BE(10000,16);
  bomb.writeUInt32BE(10000,20);
  const pages = [image(png,{'content-type':'image/jpeg'}),image(png,{'content-encoding':'gzip'}),
    image(png,{'content-length':'500'}),image(jpg),image(Buffer.from('secret')),image(bomb),
    image(Buffer.alloc(2001)),image(png,{'content-length':'2001'}),image(png,{},206),
    image(Buffer.concat([jpg,jpg]),{'content-type':'image/jpeg'})];
  offline(t,[...pages]);
  const result = await readGallery(pages.map((_,i)=>photo(i+(i===pages.length-1?'.jpg':'.png'))),{maxBytes:2000});
  assert.equal(result.images.length,0);
  assert.equal(result.warnings.length,pages.length+1);
  assert.match(result.warnings[5],/resolution/);
  assert.match(result.warnings[6],/limit/);
  assert.doesNotMatch(JSON.stringify(result),/secret|FFmpeg/);
  assert.ok(pages.every(page=>page.destroyed));
});

test('batch budget and position limit give explicit warnings',async t=>{
  const { calls } = offline(t,[image(Buffer.alloc(100)),image(Buffer.alloc(100))]);
  const input = [photo('1.png'),photo('2.png'),photo('3.png'),photo('4.png')];
  const result = await readGallery(input,{maxImages:3,maxTotalBytes:150});
  assert.equal(calls.length,2);
  assert.equal(result.total,4);
  assert.match(result.warnings.join(' '),/batch byte limit.*image limit 3.*0 of 4/);
  await assert.rejects(readGallery(input,{maxImages:37}),RangeError);
  await assert.rejects(readGallery(input,{maxBytes:Infinity}),RangeError);
});

test('real FFmpeg normalizes both still formats, reuses duplicates and preserves partial success',async t=>{
  const { calls } = offline(t,[image(),image(jpg,{'content-type':'image/jpeg'}),image(png,{},404)]);
  const input = [photo('a.png',3),photo('b.jpg',5),photo('a?format=png',7),photo('c.png',9)];
  const result = await readGallery(input);
  if (result.warnings.some(s=>s.includes('FFmpeg is unavailable'))) return t.skip('No local FFmpeg');
  assert.deepEqual(result.images.map(i=>i.line),[3,5,7],result.warnings.join(' '));
  assert.equal(calls.length,3);
  assert.equal(result.images[0].data,result.images[2].data);
  for (const { mime,data } of result.images) {
    assert.equal(mime,'image/jpeg');
    const bytes = Buffer.from(data,'base64');
    assert.equal(bytes.readUInt16BE(),0xffd8);
    assert.equal(bytes.includes('Lavc'),false);
    assert.ok(bytes.length <= 600*1024);
  }
  assert.match(result.warnings.join(' '),/image 4 skipped.*3 of 4/);
});

test('per-image deadline cuts off a stalled stream and errors stay inside the job',async t=>{
  const stalled = Object.assign(new Readable({read(){}}),{
    statusCode:200,headers:{'content-type':'image/png'}
  });
  const { calls } = offline(t,[stalled,image(png,{},404)]);
  const input = [photo('x.png'),photo('x.png',2)];
  const first = await readGallery(input,{timeoutMs:30});
  assert.ok(stalled.destroyed);
  assert.equal(first.warnings.filter(w=>w.includes('timed out')).length,2);
  const second = await readGallery(input);
  assert.match(second.warnings[0],/HTTP/);
  assert.equal(calls.length,2);
});

test('failed decoder is a sanitized warning, with no launch for forged input',async t=>{
  offline(t,[image(),image(Buffer.from('garbage'))]);
  process.env.VIDEO2SKILL_FFMPEG_PATH = 'missing-secret-executable/video2skill-no-such-decoder';
  const result = await readGallery([photo('a.png'),photo('b.png')]);
  assert.match(result.warnings[0],/FFmpeg/);
  assert.match(result.warnings[1],/invalid image/);
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});
