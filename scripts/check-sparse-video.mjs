// Optional integration check. Uses real FFmpeg, no client or model.
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileCapture } from '../src/silent-exec.mjs';
import { prepareSource } from '../src/run.mjs';
import { safePath } from '../src/output.mjs';

const target = process.argv[2];
if (!target || process.argv.length !== 3) throw new Error('Pass a new local output directory.');
const dir = await safePath(target);
await mkdir(dir,{mode:0o700});
const file = path.join(dir,'tutorial.mp4');
const scenes = [
  [120,'PROJECT','ORBIT 42','CREATE','Click Create and enter the project name shown.'],
  [540,'SETTINGS','PORT 8042','SELECT','Open settings and select the port shown.'],
  [960,'EXPORT','REPORT CSV','SAVE','Click Save to export the report in the shown format.']
];
const filters = ['color=c=0x132041:s=960x540:r=2:d=1080'];
const vtt = ['WEBVTT',''];
const font = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/arialbd.ttf'" : "font='Sans'";
for (const [start,heading,value,action,text] of scenes) {
  const enable = "enable='gte(t," + start + ')*lt(t,' + (start+7) + ")'";
  const draw = (label,y,size,color='white') => filters.push(
    'drawtext=' + font + ":text='" + label + "':fontcolor=" + color +
    ':fontsize=' + size + ':x=(w-tw)/2:y=' + y + ':' + enable);
  draw(heading,80,64);
  filters.push('drawbox=x=100:y=200:w=760:h=140:color=0x178571:t=fill:' + enable);
  draw(value,235,86);
  draw(action,400,60,'0xF2CB70');
  const minute = String(start/60).padStart(2,'0');
  vtt.push('00:' + minute + ':00.000 --> 00:' + minute + ':07.000',text,'');
}
await execFileCapture(process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg',[
  '-v','error','-nostdin','-f','lavfi','-i',filters.join(','),
  '-c:v','libx264','-preset','ultrafast','-g','10','-an','-n',file
],{timeoutMs:120000,windowsHide:true});
for (const captions of [false,true]) {
  if (captions) await writeFile(path.join(dir,'tutorial.vtt'),vtt.join('\n')+'\n',{flag:'wx'});
  const {images,recipe} = await prepareSource(file,{frameCount:'auto',maxFrames:9});
  const times = images.map(frame=>frame.timestampSec);
  for (const [start] of scenes) assert.ok(times.some(t=>t>=start && t<start+7),'Missed the event at '+start+'s');
  assert.equal(recipe.segments.length,3);
  assert.equal(recipe.steps.length,captions ? 3 : 0);
  console.log(JSON.stringify({captions,times,segments:recipe.segments.length}));
}
console.log('Check the fields in the original recording before relying on model output.');
