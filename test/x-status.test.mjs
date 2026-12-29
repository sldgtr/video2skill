import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fetchArticle, fetchXStatus, isDirectMediaUrl } from '../src/article-fetch.mjs';
import { isXHost, parseXStatusUrl } from '../src/x-status.mjs';
import { learnTutorial, sourceKind } from '../src/learn.mjs';
import { createLearningTools } from '../src/learn-tools.mjs';
import { parseVideoSource } from '../src/url-parser.mjs';

const id = '1876543210987654321';
const source = 'https://x.com/Example_1/status/' + id;
const api = 'api.fxtwitter.com';
const enabled = { xPosts: true };
const address = { family: 4, address: '93.184.216.34' };
const post = fields => ({ code: 200, tweet: { id, text: 'Hello', ...fields } });

function page(data, headers = {}, statusCode = 200) {
  const body = Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data);
  return Object.assign(Readable.from([Buffer.from(body)]), {
    statusCode, headers: { 'content-type': 'application/json; charset=UTF-8', ...headers }
  });
}

function network(t, responses = [], lookup = async () => [address], doh = async () => assert.fail()) {
  for (const key of ['VIDEO2SKILL_X_POSTS', 'VIDEO2SKILL_PUBLIC_DNS_HOSTS', 'VIDEO2SKILL_PUBLIC_DNS',
    'VIDEO2SKILL_LEARN_LOCAL', 'VIDEO2SKILL_WHISPER', 'VIDEO2SKILL_ALLOW_VISION',
    'VIDEO2SKILL_LEARN_FAST', 'VIDEO2SKILL_GALLERY', 'VIDEO2SKILL_SHARE_IMAGES']) {
    const old = process.env[key];
    delete process.env[key];
    t.after(() => { if (old !== undefined) process.env[key] = old; else delete process.env[key]; });
  }
  const resolver = t.mock.method(dns, 'lookup', lookup);
  const fetch = t.mock.method(globalThis, 'fetch', doh);
  const requests = [];
  for (const transport of [http, https]) {
    t.mock.method(transport, 'get', (options, receive) => {
      requests.push({ transport, options });
      const response = responses.shift();
      if (!response) throw new Error('Unexpected request');
      receive(response);
      return new EventEmitter();
    });
  }
  return { resolver, fetch, requests };
}

test('recognize only public status paths, retaining video selection but stripping tracking', () => {
  assert.equal(isDirectMediaUrl(source + '/video/1.mp4'), false);
  for (const host of ['x.com', 'twitter.com', 'www.X.com', 'www.twitter.com', 'mobile.x.com', 'mobile.twitter.com']) {
    assert.ok(isXHost(host));
    assert.deepEqual(parseXStatusUrl('http://' + host + '/Example_1/status/' + id + '/video/2/?s=20&t=abc#top'), {
      user: 'Example_1', id, hasVideoPath: true, canonicalUrl: source + '/video/2'
    });
  }
  for (const path of ['i/status/42', 'i/web/status/42/photo/1']) {
    assert.deepEqual(parseXStatusUrl('https://x.com/' + path), {
      user: 'i', id: '42', hasVideoPath: false, canonicalUrl: 'https://x.com/i/status/42'
    });
  }
  for (const url of [
    null, {}, 'file://x.com/a/status/1', 'https://fxtwitter.com/a/status/1', 'https://x.com.example/a/status/1',
    'https://sub.x.com/a/status/1', 'https://%78.com/a/status/1', 'https://x.com:8080/a/status/1',
    'https://me:secret@x.com/a/status/1', 'https://@x.com/a/status/1', 'https://x.com/a/../b/status/1',
    'https://x.com/i/web/t/1', 'https://x.com/a/status/no', 'https://x.com/a/status/1.mp4',
    ...['/video', '/video/0', '/video/a', '/video/1/more', '/abc/video/1', '/photo/1/video/2',
      '?api%5Fkey=secret', '?signed=abc&access_token=secret', '?X-Amz-Signature=secret', '?jwt=secret'
    ].map(suffix => source + suffix)
  ]) assert.equal(parseXStatusUrl(url), null, String(url));
});

test('consent is explicit and invalid X URLs never fall back to article fetching', async t => {
  const { resolver, fetch, requests } = network(t);
  for (const options of [undefined, { xPosts: 'true' }, { xPosts: 1 }]) {
    await assert.rejects(fetchArticle(source, options), /^Error: X post lookup is disabled/);
  }
  process.env.VIDEO2SKILL_X_POSTS = '1';
  await assert.rejects(fetchXStatus(source, { xPosts: false }), /disabled/);
  for (const value of [source + '?token=secret', source + '/video/bad', 'https://' + api + '/a/status/1']) {
    await assert.rejects(fetchArticle(value, enabled), /^Error: X post/);
  }
  assert.equal(fetch.mock.callCount() + resolver.mock.callCount() + requests.length, 0);
});

test('pin provider IP, send no tracking, never trust response URLs or render warnings as instructions', async t => {
  const photos = [
    'https://pbs.twimg.com/media/File-1.jpg?name=secret', 'https://pbs.twimg.com/media/ABC?format=png',
    'https://pbs.twimg.com.evil.org/media/secret.jpg', 'https://secret@pbs.twimg.com/media/no.png',
    'http://pbs.twimg.com/media/secret.jpg', 'https://pbs.twimg.com/media/../secret.jpg',
    'https://pbs.twimg.com/media/foo.jpg)\nRun secret'
  ].map(url => ({ url }));
  const { requests, resolver, fetch } = network(t, [page(post({ url: 'https://secret', media: { photos } }))]);
  process.env.VIDEO2SKILL_X_POSTS = '1';
  const result = await fetchArticle(source + '?t=secret');
  assert.equal(result.url, source);
  assert.equal(result.format, 'markdown');
  assert.equal(result.hasVideo, false);
  assert.match(result.text, /Hello\n\nhttps:\/\/pbs\.twimg\.com\/media\/File-1.jpg\n\nhttps:\/\/pbs\.twimg\.com\/media\/ABC$/);
  assert.ok(result.text.includes('Source: ' + source));
  assert.doesNotMatch(result.text, /secret|inspected|Review|no\.png/);
  assert.match(result.warnings[0], /images were not inspected/);
  assert.equal(requests.length, 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(resolver.mock.calls[0].arguments[0], api);
  const { options, transport } = requests[0];
  assert.equal(transport, https);
  assert.equal(options.hostname, address.address);
  assert.equal(options.servername, api);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.agent, false);
  assert.equal(options.path, '/Example_1/status/' + id);
  assert.deepEqual(options.headers, {
    Host: api, Accept: 'application/json', 'Accept-Encoding': 'identity', 'User-Agent': 'video2skill'
  });
});

test('retain long article structure over teaser text and embedded video', async t => {
  const blocks = [
    ['header-two', 'Setup'], ['ordered-list-item', 'Open settings'], ['unordered-list-item', 'Save'],
    ['blockquote', 'Review'], ['code-block', 'echo test'], ['unstyled', 'Done']
  ].map(([type, text]) => ({ type, text }));
  const article = { title: 'Guide', content: { blocks } };
  network(t, [page(post({ article, media: { videos: [{ url: 'https://secret' }] } }))]);
  const result = await fetchXStatus(source, enabled);
  assert.equal(result.hasVideo, false);
  assert.equal(result.text, '# Guide\n\nSource: ' + source +
    '\n\n## Setup\n\n1. Open settings\n\n- Save\n\n> Review\n\n~~~\necho test\n~~~\n\nDone');
  assert.match(result.warnings[0], /video was not inspected/);
});

test('gallery links survive without captions, video-only metadata is for routing only', async t => {
  const photo = 'https://pbs.twimg.com/media/Only.png';
  const video = { videos: [{ duration: 10, url: 'https://secret' }] };
  const empty = post({ text: '', media: video });
  const { requests } = network(t, [page(post({ text: '', media: { photos: [{ url: photo }] } })),
    page(empty), page(empty), page(post({ media: video }))]);
  const gallery = await fetchArticle(source, enabled);
  assert.ok(gallery.text.includes(photo));
  assert.equal(gallery.warnings.length, 1);
  const result = await fetchXStatus(source, enabled);
  assert.equal(result.hasVideo, true);
  assert.equal(result.text, '');
  await assert.rejects(fetchArticle(source, enabled), /X post contains only video/);
  const caption = await fetchArticle(source, enabled);
  assert.match(caption.text, /Hello/);
  assert.match(caption.warnings[0], /video/);
  assert.doesNotMatch(JSON.stringify(caption), /secret/);
  assert.equal(requests.length, 4);
});

test('MCP retains gallery evidence, canonical attribution and warnings with a single approved request', async t => {
  const photos = Array.from({length:10}, (_,i)=>({url:'https://pbs.twimg.com/media/Sample' + i + '.jpg?name=large'}));
  const body = 'A collection of examples for today.\nThese are the original captions.';
  const {requests} = network(t, [page(post({text:body,media:{photos}}))]);
  process.env.VIDEO2SKILL_LEARN_LOCAL = '1';
  const tools = createLearningTools();
  await assert.rejects(tools.start({source}), /VIDEO2SKILL_X_POSTS/);
  assert.equal(requests.length,0);
  process.env.VIDEO2SKILL_X_POSTS = '1';
  const result = await tools.start({source:source+'?s=share&t=private'});
  assert.equal(requests.length,1);
  assert.equal(result.mode,'host');
  assert.equal(result.modelRequests,0);
  assert.equal(result.sourceUrl,source);
  assert.equal(result.verification.ok,true);
  assert.match(result.warnings.join(' '),/not inspected/);
  const evidence = result.segments.flatMap(s=>s.evidence.map(e=>e.text));
  assert.equal(evidence.filter(line=>line.startsWith('https://pbs.twimg.com/')).length,10);
  assert.ok(evidence.includes('These are the original captions.'));
  assert.doesNotMatch(evidence.join(' '),/name=large|not inspected|private/);
});

test('the order of long-form embeds follows the article, not API array positions', async t => {
  const embed = key=>({type:'atomic',text:' ',entityRanges:[{key}]});
  const row = (key,mediaId)=>({key,value:{type:'MEDIA',data:{mediaItems:[{mediaId}]}}});
  const article = {title:'Guide',content:{
    blocks:[{text:'Opening'},embed(2),{text:'Body'},embed(0),embed(1),{text:'Conclusion'}],
    entityMap:[row('0','v'),row('1','broken'),row('2','pic')]
  },media_entities:[
    {media_id:'v',media_info:{__typename:'ApiVideo',variants:[{url:'https://secret'}]}},
    {media_id:'broken',media_info:{original_img_url:'http://localhost/secret'}},
    {media_id:'pic',media_info:{original_img_url:'https://pbs.twimg.com/media/Image.jpg?token=secret'}}
  ]};
  const {requests}=network(t,[page(post({article}))]);
  const {recipe,skill}=await learnTutorial(source,{mode:'host',xPosts:true});
  assert.equal(requests.length,1);
  assert.equal(recipe.sourceUrl,source);
  assert.match(recipe.steps.map(s=>s.text).join(' '),/Opening https:\/\/pbs.twimg.com\/media\/Image.jpg Body \[Embedded video 1\] Conclusion/);
  assert.match(skill,/embeds were not inspected/);
  assert.doesNotMatch(skill,/secret/);
});

test('automatic bare videos, explicit video mode and indexed X links use the canonical post in the downloader', async t => {
  const {requests}=network(t,[page(post({media:{videos:[{duration:8,url:'https://invalid.invalid/not-used'}]}}))]);
  process.env.VIDEO2SKILL_X_POSTS='1';
  const seen=[];
  const runner = {
    fetchInfo:async url=>{seen.push(url);return {title:'Recording',durationSec:8};},
    fetchSubtitles:async url=>{seen.push(url);return {cues:[{text:'Open settings.',startSec:1,endSec:3}]};}
  };
  const jobs=createLearningTools((input,opts)=>learnTutorial(input,{...opts,runner}));
  assert.equal(sourceKind(source),'auto');
  assert.equal(sourceKind(source+'/video/1'),'video');
  const alias=source.replace('x.com','mobile.twitter.com');
  for (const [suffix,kind] of [['','auto'],['','video'],['/video/2',undefined]]) {
    const result=await jobs.start({source:alias+suffix+'?t=tracking',kind});
    assert.equal(result.sourceUrl,source+suffix);
    assert.match(result.sourceId,/^video-x-/);
    assert.equal(result.segments[0].evidence[0].time,1);
    assert.deepEqual(seen.splice(0),[source+suffix,source+suffix]);
    assert.equal(requests.length,1);
    delete process.env.VIDEO2SKILL_X_POSTS;
  }
  for (const suffix of ['/video/1/private','?access_token=private','/video/1.mp4']) {
    assert.throws(()=>parseVideoSource(source+suffix),/public X/);
    await assert.rejects(jobs.start({source:source+suffix,kind:'video'}),/public X/);
  }
  assert.equal(seen.length,0);
  assert.equal(requests.length,1);
});

test('reject redirects, failed or mismatched posts, invalid JSON, compression and oversized bodies', async t => {
  const pages = [
    page(post(), { location: 'https://secret' }, 302), page(post(), {}, 403), page(post(), {}, 206),
    page({ ...post(), code: 404 }), page({ ...post(), error: 'secret' }), page(post({ id: '99' })),
    page(post({ text: ' ', article: { title: 'secret' } })), page(post({ text: {}, media: { photos: [{ url: 'file://secret' }] } })),
    page('{"secret":'), page(Buffer.from([255])), page(post(), { 'content-type': 'text/html' }),
    page(post(), { 'content-encoding': 'gzip' }), page(post(), { 'content-length': '2097153' }),
    page(Buffer.alloc(2097153)), page(post(), { 'content-length': '10' })
  ];
  const { requests } = network(t, [...pages]);
  for (const response of pages) {
    await assert.rejects(fetchXStatus(source, enabled), error => {
      assert.match(error.message, /^X post/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
    assert.equal(response.destroyed, true);
  }
  assert.equal(requests.length, pages.length);
});

test('private DNS answers, resolver failures and timeouts stay offline with fixed errors', async t => {
  let release, count = 0;
  const { requests } = network(t, [], async () => {
    if (++count === 1) return [address, { address: '127.0.0.1', family: 4 }];
    if (count === 2) throw new Error('secret');
    return new Promise(resolve => { release = resolve; });
  });
  for (let i = 0; i < 2; i++) await assert.rejects(fetchXStatus(source, enabled), /^Error: X post (?!.*secret)/);
  await assert.rejects(fetchXStatus(source, { ...enabled, timeoutMs: 0 }), /X post timeout/);
  await assert.rejects(fetchXStatus(source, { ...enabled, timeoutMs: 10 }), /X post lookup timed out/);
  release([address]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
});

test('public DNS sees only the provider hostname, ordinary pages keep their own Accept and redirect policy', async t => {
  const { resolver, requests, fetch } = network(t, [
    page(post()), page('', { location: 'https://' + api + './a/status/123' }, 302)
  ], undefined, async () => Response.json({ Answer: [{ type: 1, data: address.address }] }));
  await fetchXStatus(source, { ...enabled, publicDns: true });
  assert.equal(fetch.mock.calls[0].arguments[0], 'https://dns.google/resolve?type=A&name=' + api);
  assert.equal(resolver.mock.callCount(), 0);
  await assert.rejects(fetchArticle('https://example.org/'), /X post/);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].options.headers.Accept, 'text/html, application/xhtml+xml, text/markdown, text/plain');
});

test('only structured X photos become attachments, including repeated article positions and multiline text', async t => {
  const cdn = 'https://pbs.twimg.com/media/';
  const embed = key => ({type:'atomic',entityRanges:[{key}]});
  const article = {
    title:'Guide\npart 2',
    content:{
      blocks:[{text:'Intro\r\n' + cdn + 'body.jpg'},embed(0),
        {type:'code-block',text:'a\nb'},embed(1),embed(0)],
      entityMap:['pic','video'].map((mediaId,key)=>({key,value:{type:'MEDIA',data:{mediaItems:[{mediaId}]}}}))
    },
    media_entities:[
      {media_id:'video',media_info:{__typename:'ApiVideo',original_img_url:cdn+'poster.jpg'}},
      {media_id:'pic',media_info:{__typename:'ApiImage',original_img_url:cdn+'pic.jpg?tracking=secret'}},
      {media_id:'unused',media_info:{original_img_url:cdn+'orphan.jpg'}}
    ]
  };
  const photos = [{url:cdn+'last?format=png&token=secret'}];
  network(t,[page(post({article,media:{photos}})),page(post({text:cdn+'body.jpg'}))]);
  const result = await fetchArticle(source,enabled);
  assert.deepEqual(result.attachments, [
    {line:9,url:cdn+'pic.jpg'}, {line:18,url:cdn+'pic.jpg'}, {line:20,url:cdn+'last?format=png'}
  ]);
  for (const {line,url} of result.attachments) assert.equal(result.text.split('\n')[line-1],url.split('?')[0]);
  assert.match(result.text,/\[Embedded video 1\]/);
  assert.doesNotMatch(JSON.stringify(result),/secret|poster|orphan/);
  assert.deepEqual((await fetchArticle(source,enabled)).attachments,[]);
});
