import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { parseSubtitle } from '../src/subtitle-parser.mjs';
import { prepareSource } from '../src/run.mjs';
import { compileTranscript } from '../src/compiler.mjs';
import { createYtDlpRunner } from '../src/ytdlp-runner.mjs';

const lines = ['Set gain to 1','Set gain to 10','Click Add','Click Add','Set mode A','Set mode a',"echo 'a  b'"];
const expected = lines.map((text,i)=>[14+i,text]);
const vtt = 'WEBVTT\n\n' + expected.map(([t,text])=>'00:'+t+'.000 --> 00:'+(t+1)+'.000\n'+text).join('\n\n');
const srt = expected.map(([t,text],i)=>(i+1)+'\n00:00:'+t+',000 --> 00:00:'+(t+1)+',000\n'+text).join('\n\n');
const json3 = JSON.stringify({events:expected.map(([t,utf8])=>({tStartMs:t*1000,dDurationMs:1000,segs:[{utf8}]}))});
const body = expected.map(([from,content])=>({from,to:from+1,content}));
const bcc = JSON.stringify({body});
const url = 'https://youtu.be/dQw4w9WgXcQ';

async function verify(input, options = {}) {
  const {recipe} = await prepareSource(input,{...options,focus:'full',segmentSeconds:15});
  assert.deepEqual(recipe.steps.map(s=>[s.timestampSec,s.text]),expected);
  assert.deepEqual(recipe.brief.evidence.map(s=>[s.time,s.text]),expected);
}

test('legacy parsers and compiler still collapse rolling captions by default', () => {
  for (const text of [vtt,srt,json3,bcc]) {
    assert.deepEqual(parseSubtitle(text).map(c=>[c.startSec,c.text]),[
      [14,'Set gain to 10'],[16,'Click Add'],[18,'Set mode A'],[20,"echo 'a b'"]
    ]);
  }
  assert.equal(compileTranscript(vtt).steps.length,4);
});

test('pasted timed captions preserve every action and quoted whitespace', async () => {
  for (const text of [vtt,srt,json3,bcc,JSON.stringify(body)]) await verify(null,{text});
});

test('overlaps and equal starts keep independent cues in source order', () => {
  const text = 'WEBVTT\n\n00:01.000 --> 00:04.000\nOne\n\n00:01.000 --> 00:02.000\nTwo';
  assert.deepEqual(parseSubtitle(text,{preserveCues:true}),[
    {startSec:1,endSec:4,text:'One'},{startSec:1,endSec:2,text:'Two'}
  ]);
});

test('local files, sidecars and string overrides preserve cues', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'preserved-cues-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  for (const [ext,text] of Object.entries({vtt,srt,json3,bcc})) {
    const video = path.join(dir,ext+'.mp4');
    const file = path.join(dir,ext+'.en.'+ext);
    await writeFile(file,text);
    await writeFile(video,'');
    await verify(file);
    await verify(video);
  }
  await verify(path.join(dir,'vtt.mp4'),{subtitles:srt});
});

test('download and public caption fallback both preserve cues offline', async () => {
  const runner = createYtDlpRunner({executor:async (_,args)=>{
    if (args.includes('--write-subs')) {
      const dir = path.dirname(args[args.indexOf('-o')+1]);
      await writeFile(path.join(dir,'subtitle.en.vtt'),vtt);
      return {};
    }
    return {stdout:JSON.stringify({title:'Test',id:'dQw4w9WgXcQ'})};
  }});
  await verify(url,{runner});
  const data = {videoDetails:{title:'Test'},captions:{playerCaptionsTracklistRenderer:{
    captionTracks:[{languageCode:'en',baseUrl:'https://www.youtube.com/api/timedtext'}]
  }}};
  await verify(url,{
    runner:{fetchInfo:async()=>{throw Object.assign(new Error(),{code:'ENOENT'});}},
    fetchImpl:async address=>new Response(address.includes('/watch?') ? 'var ytInitialPlayerResponse = '+JSON.stringify(data) : json3)
  });
});

test('malformed caption JSON never echoes source material', () => {
  for (const format of ['json3','bcc']) {
    assert.throws(()=>parseSubtitle('PRIVATE_SAMPLE_123',{format}),{
      name:'SyntaxError',message:'Invalid caption JSON.'
    });
  }
});
