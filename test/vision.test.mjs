import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { readFrames } from '../src/vision.mjs';
import { BYTES, FPS, scanPlan, selectScenes } from '../src/scenes.mjs';

function samples(colors) {
  return colors.map((v,i) => ({ timestampSec: i / FPS, pixels: Buffer.alloc(BYTES, v) }));
}

test('selection follows a moved cut, ignores flashes and collapses repeats', () => {
  for (const cut of [6, 16]) {
    const frames = samples([...Array(cut).fill(40), 240, 40, ...Array(9).fill(180), 41, 41]);
    const points = selectScenes(frames, [], 10, 18);
    assert.equal(points.length, 2);
    assert.ok(points[1].timestampSec >= (cut + 2) / FPS);
    assert.equal(points[1].reason, 'scene change');
  }
});

test('a small persistent dialog beats a repeated blank background', () => {
  const frames = samples(Array(24).fill(60));
  for (const f of frames.slice(10,15)) f.pixels.fill(210, 500, 800);
  const points = selectScenes(frames, [], 8, 18);
  assert.equal(points.length, 1);
  assert.ok(points[0].timestampSec >= 10 / FPS && points[0].timestampSec < 15 / FPS);
});

test('command, chapter and speech hints select settled screens, respecting the cap', () => {
  const frames = samples(Array.from({length:36}, (_,i) => 30 + 65 * Math.floor(i / 12)));
  const { hints } = scanPlan(12, { chapters:[{startSec:0}], commands:[{timestampSec:8}] },
    [{startSec:4,text:'Click Save'}]);
  const points = selectScenes(frames, hints, 12, 3);
  assert.deepEqual(points.map(p=>p.reason), ['chapter','speech cue','command']);
  assert.equal(selectScenes(frames,hints,12,1)[0].reason, 'command');
});

test('long videos have bounded scan windows and leave room for late evidence', () => {
  const commands = Array.from({length:150}, (_,i) => ({ timestampSec: i * 2 }));
  commands.push({timestampSec:3412});
  const {windows,hints} = scanPlan(3600, { commands }, []);
  assert.equal(windows.length,18);
  assert.equal(windows.reduce((n,w)=>n+w.length,0),180);
  assert.ok(windows.some(w=>w.start <= 3412 && w.start + w.length > 3412));
  const frames = windows.map(({start},i)=>({timestampSec:start,pixels:Buffer.alloc(BYTES,30+i*30%185)}));
  const points = selectScenes(frames,hints,3600,3);
  assert.deepEqual(points.map(p=>Math.floor(p.timestampSec/1200)),[0,1,2]);
});

async function fixture(t, preview) {
  const dir = await mkdtemp(path.join(tmpdir(), 'vision-'));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const calls = [], warnings = [];
  const executor = async (cmd,args,options) => {
    calls.push({args,options});
    if (args.includes('-show_entries')) return {stdout:'6'};
    if (args.includes('rawvideo')) {
      if (!preview) throw new Error('scan unsupported');
      return writeFile(args.at(-1),preview);
    }
    await writeFile(args.at(-1),'jpeg');
  };
  const input = {dir,videoPath:path.join(dir,'video.mp4'),executor,count:'auto',warn:m=>warnings.push(m)};
  return { input, calls, warnings };
}

test('auto reads actual RGB bytes, cleans previews, uses local silent bounded calls', async t => {
  const {input,calls,warnings} = await fixture(t, Buffer.concat([Buffer.alloc(9*BYTES,55),Buffer.alloc(9*BYTES,150)]));
  const frames = await readFrames(input);
  assert.equal(frames.length,2);
  assert.equal(frames[1].reason,'scene change');
  assert.equal(frames[1].data, Buffer.from('jpeg').toString('base64'));
  assert.deepEqual(warnings,[]);
  assert.deepEqual((await readdir(input.dir)).sort(),['capture-0.jpg','capture-1.jpg']);
  for (const {args,options} of calls) {
    assert.equal(args[args.indexOf('-protocol_whitelist')+1],'file');
    assert.ok(options.windowsHide && options.timeoutMs > 0 && options.maxBuffer <= 8192);
    if (!args.includes('-show_entries')) assert.ok(args.includes('-an') && args.includes('-nostdin'));
  }
});

test('fixed counts bypass scans, scan failure warns and falls back within budget', async t => {
  const fixed = await fixture(t);
  assert.equal((await readFrames({...fixed.input,count:3})).length,3);
  assert.equal(fixed.calls.length,4);
  for (const data of [null, Buffer.alloc(9), Buffer.alloc(2*BYTES)]) {
    const {input,warnings} = await fixture(t,data);
    assert.equal((await readFrames({...input,maxFrames:2})).length,2);
    assert.match(warnings[0],/Scene scan failed/);
    assert.ok(!(await readdir(input.dir)).some(f=>f.startsWith('scan-')));
  }
});

test('invalid paths and budgets are rejected before starting a process', async t => {
  const {input,calls} = await fixture(t);
  for (const count of [0,7,'2']) await assert.rejects(readFrames({...input,count}),/1–6/);
  for (const maxFrames of [0,37,1.5]) await assert.rejects(readFrames({...input,maxFrames}),/1–36/);
  for (const videoPath of ['https://invalid/example','//network/file','pipe:1'])
    await assert.rejects(readFrames({...input,videoPath}),/Local file/);
  assert.equal(calls.length,0);
});

test('missing duration warns and samples the first frame without pretending to scan', async t => {
  const {input,calls,warnings} = await fixture(t);
  const executor = async (cmd,args,opts) => {
    if (args.includes('-show_entries')) throw new Error('ffprobe unavailable');
    return input.executor(cmd,args,opts);
  };
  const frames = await readFrames({...input,executor});
  assert.match(warnings[0],/duration unavailable/);
  assert.equal(calls.length,1);
  assert.equal(frames[0].timestampSec,0);
  assert.equal(frames[0].reason,'first frame');
});

test('survey finds silent actions between windows and skips unneeded detail passes', async t => {
  const preview = Buffer.alloc(540 * BYTES, 60);
  for (const [i, start] of [120,540,960].entries()) {
    for (let j = start / 2; j < start / 2 + 4; j++)
      preview.fill(125 + i * 50, j * BYTES, j * BYTES + 600);
  }
  const {input, calls, warnings} = await fixture(t, preview);
  const images = await readFrames({...input,info:{durationSec:1080}});
  assert.deepEqual(images.map(f => f.timestampSec), [120,540,960]);
  assert.ok(images.every(f => f.reason === 'scene change'));
  const scans = calls.filter(c => c.args.includes('rawvideo'));
  assert.equal(scans.length,1);
  const {args,options} = scans[0];
  assert.match(args[args.indexOf('-vf')+1], /^fps=1\/2:/);
  assert.equal(args[args.indexOf('-frames:v')+1], '540');
  assert.equal(Number(args[args.indexOf('-fs')+1]), 540 * BYTES);
  assert.ok(options.timeoutMs <= 25000);
  assert.deepEqual(warnings,[]);
});

test('survey merges uncovered cue windows without duplicating screens', async t => {
  const preview = Buffer.alloc(540 * BYTES, 60);
  for (const j of [60,61,62]) preview.fill(140, j * BYTES, j * BYTES + 600);
  const {input, calls, warnings} = await fixture(t,preview);
  let windows = 0;
  const executor = async (cmd,args,opts) => {
    if (args.includes('rawvideo') && !args.at(-1).endsWith('survey.rgb')) {
      windows++;
      const dense = Buffer.alloc(BYTES * 30,60);
      const offset = (540 - Number(args[args.indexOf('-ss')+1])) * FPS;
      for (let j = offset; j < offset + 4; j++) dense.fill(225,j * BYTES,j * BYTES + 600);
      return writeFile(args.at(-1),dense);
    }
    return input.executor(cmd,args,opts);
  };
  const subtitles = [119,540].map(startSec=>({startSec,text:'Click Save'}));
  const images = await readFrames({...input,executor,info:{durationSec:1080},subtitles});
  assert.equal(windows,1);
  assert.equal(calls.filter(c=>c.args.includes('rawvideo')).length,1);
  assert.deepEqual(images.map(f=>f.reason),['speech cue','speech cue']);
  assert.equal(images[0].timestampSec,120);
  assert.ok(images[1].timestampSec >= 540 && images[1].timestampSec < 542);
  assert.deepEqual(warnings,[]);
});

test('timed out or truncated survey falls back to bounded windows and warns about gaps', async t => {
  for (const timeout of [true,false]) {
    const {input,calls,warnings} = await fixture(t,Buffer.alloc(BYTES * 30,55));
    const executor = async (cmd,args,opts) => {
      if (args.at(-1).endsWith('survey.rgb')) {
        assert.ok(Number(args[args.indexOf('-frames:v')+1]) <= 720);
        if (timeout) throw Object.assign(new Error('Timeout'),{code:'ETIMEDOUT'});
        return writeFile(args.at(-1),Buffer.alloc(BYTES));
      }
      return input.executor(cmd,args,opts);
    };
    const frames = await readFrames({...input,executor,info:{durationSec:86400}});
    assert.equal(frames.length,1);
    assert.equal(calls.filter(c=>c.args.includes('rawvideo')).length,18);
    assert.match(warnings[0],/Actions outside them can be missed/);
    assert.deepEqual(await readdir(input.dir),['capture-0.jpg']);
  }
});

test('stable UI states beat fades and returning with a subtle highlight is a duplicate', () => {
  const frames = samples([35,35,35,100,160,160,160,160,35,35,35]);
  for (const f of frames.slice(8)) f.pixels.fill(65,0,30*3);
  const points = selectScenes(frames,[],4,18,true);
  assert.deepEqual(points.map(p=>p.timestampSec),[0,5/FPS]);
  frames[3].pixels.fill(235);
  const independent = selectScenes(frames,[],4,18,true);
  assert.equal(independent.length,3);
  assert.equal(independent[1].timestampSec,1);
});

test('compact automatic sampling reserves coverage and respects explicit limits and cues', async t => {
  const preview = Buffer.concat(Array.from({length:9}, (_,i)=>Buffer.alloc(4*BYTES,30+i*25)));
  async function run(options) {
    const {input} = await fixture(t,preview);
    return readFrames({...input,info:{durationSec:12},...options});
  }
  const compact = await run({compactFrames:true});
  assert.equal(compact.length,5);
  assert.equal(compact[0].timestampSec,0);
  assert.ok(compact.some(f=>f.timestampSec>=8));
  assert.equal((await run({compactFrames:true,maxFrames:8})).length,8);
  assert.equal((await run({})).length,9);
  assert.equal((await run({count:6,compactFrames:true})).length,6);
  const subtitles = Array.from({length:9}, (_,i)=>({startSec:i*4/FPS,text:'Click Save'}));
  assert.equal((await run({compactFrames:true,subtitles})).length,9);
});

test('one lost full preview interval is reported without treating fractional duration as truncation',async t=>{
  for(const durationSec of [1,0.8]){
    const {input,warnings}=await fixture(t,Buffer.alloc(2*BYTES,65));
    const result=await readFrames({...input,info:{durationSec}});
    assert.equal(result.length,1);
    if(durationSec===1) assert.match(warnings[0],/complete preview interval/);
    else assert.deepEqual(warnings,[]);
  }
});
