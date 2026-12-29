import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { redact } from './brief.mjs';
import { riskLabels } from './recipe.mjs';
import { metricsText, visualSummary, wholeLines } from './visual-evidence.mjs';
import { bindDestinations } from './destination.mjs';

const side = 96;
const pixels = side * side;
const round = value => Math.round(value * 10) / 10;

// Images are already normalized JPEGs. Use a fixed-size, in-memory pipe
// so no media path, filter or protocol comes from the document.
export function thumbnail(image) {
  return new Promise((resolve, reject)=>{
    const child = spawn(process.env.VIDEO2SKILL_FFMPEG_PATH || 'ffmpeg', [
      '-hide_banner','-loglevel','error','-nostdin','-filter_threads','1','-threads','1',
      '-protocol_whitelist','pipe','-f','image2pipe','-c:v','mjpeg','-i','pipe:0',
      '-frames:v','1','-vf','scale=96:96:flags=area','-threads','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'
    ], {stdio:['pipe','pipe','ignore'], windowsHide:true, shell:false, timeout:8000});
    const raw = Buffer.alloc(pixels * 3);
    let offset = 0;
    child.once('error',reject);
    child.stdin.on('error',()=>child.kill());
    child.stdout.on('error',()=>child.kill());
    child.stdout.on('data', chunk=>{
      if (offset + chunk.length > raw.length) { offset = -1; child.kill(); return; }
      if (offset >= 0) { chunk.copy(raw, offset); offset += chunk.length; }
    });
    child.on('close',code=>{
      if (code === 0 && offset === raw.length) resolve(raw);
      else reject(new Error('Image preview unavailable.'));
    });
    child.stdin.end(Buffer.from(image.data,'base64'));
  });
}

function region(values, gap) {
  const max = Math.max(...values);
  if (max - Math.min(...values) < gap) return 'even';
  const index = values.indexOf(max);
  return ['top','middle','bottom'][Math.floor(index / 3)] + ' ' + ['left','center','right'][index % 3];
}

export function measurePixels(rgb) {
  if (rgb.length !== pixels * 3) throw new Error('Invalid RGB preview.');
  const bins = new Map(), y = new Uint8Array(pixels);
  const brightness = Array(9).fill(0), detail = Array(9).fill(0);
  let sum = 0, edges = 0, texture = 0;
  for (let i=0; i<pixels; i++) {
    const r = rgb[3*i], g = rgb[3*i+1], b = rgb[3*i+2];
    const key = ((r>>5)<<6) | ((g>>5)<<3) | (b>>5);
    const bin = bins.get(key) || [0,0,0,0];
    bin[0] += r; bin[1] += g; bin[2] += b; bin[3]++;
    bins.set(key,bin);
    y[i] = Math.round(0.213*r + 0.715*g + 0.072*b);
    sum += y[i];
    brightness[Math.floor(i/(side*32))*3 + Math.floor((i%side)/32)] += y[i]/1024;
  }
  // Second differences separate smooth ramps from fine variation. Exclude
  // high-contrast boundaries, reported independently as edge coverage.
  for (let row=1;row<side-1;row++) for (let col=1;col<side-1;col++) {
    const i = row*side + col;
    const edge = Math.max(Math.abs(y[i]-y[i-1]),Math.abs(y[i]-y[i-side]));
    detail[Math.floor(row/32)*3+Math.floor(col/32)] += edge/1024;
    if (edge > 22) edges++;
    else texture += Math.min(20,Math.abs(4*y[i]-y[i-1]-y[i+1]-y[i-side]-y[i+side])/4);
  }
  const interior = (side-2)**2;
  y.sort();
  const palette = [...bins.values()].sort((a,b)=>b[3]-a[3]).slice(0,4).map(bin=>({
    hex:'#' + bin.slice(0,3).map(c=>Math.round(c/bin[3]).toString(16).padStart(2,'0')).join('').toUpperCase(),
    percent:round(bin[3]*100/pixels)
  }));
  return {palette,lightness:round(sum/pixels/2.55),span:round((y[Math.floor(pixels*.95)]-y[Math.floor(pixels*.05)])/2.55),
    edges:round(edges*100/interior),texture:round(texture*5/interior),detailAt:region(detail,1.5),lightAt:region(brightness,10)};
}

async function previews(images, decode) {
  const results = [];
  let cursor = 0;
  const worker = async ()=>{
    while (cursor < images.length) {
      const i = cursor++;
      try {
        const raw = await decode(images[i]);
        results[i] = {metrics:measurePixels(raw)};
      } catch { results[i] = {}; }
    }
  };
  await Promise.all([worker(),worker()]);
  return results;
}

// Only reuse a model reading across *identical* image bytes. Low-resolution
// similarity alone can erase a one-digit change or a brief cursor action.
export async function analyzeVisuals(recipe, images, {
  total = images.length, language, decode = thumbnail, ocr
} = {}) {
  if (!images.length || images.length !== recipe.visualEvidence.length || images.length > 36)
    throw new Error('Invalid visual evidence count.');
  let bytes = 0;
  const byHash = new Map(), unique = [], first = [];
  const indices = images.map((image,i)=>{
    const size = Buffer.byteLength(image.data,'base64');
    bytes += size;
    if (size > 2*1024**2 || bytes > 24*1024**2) throw new Error('Select fewer images. Visual input exceeds the limit.');
    const hash = createHash('sha256').update(image.data).digest('hex');
    if (!byHash.has(hash)) {
      byHash.set(hash,unique.length);
      unique.push(image);
      first.push(i);
    }
    return byHash.get(hash);
  });
  const read = ocr || (await import('./ocr.mjs')).readOcr;
  const [samples, result] = await Promise.all([previews(unique,decode),read(unique,{language})]);
  const warnings = [...recipe.warnings,...result.warnings];
  const visualEvidence = recipe.visualEvidence.map((frame,i)=>{
    const index = indices[i], {metrics} = samples[index];
    const reading = result.readings[index];
    const original = redact(reading?.text || '').trim();
    const text = wholeLines(original,700);
    const preview = [metrics && metricsText(metrics),text && 'OCR · ' + text].filter(Boolean).join('\n');
    if (!metrics) warnings.push('Visual measurements unavailable for ' + frame.id + '. Check FFmpeg and the source.');
    if (text.length < original.length) warnings.push('OCR preview shortened for ' + frame.id + '. Check the original for the rest.');
    return {...frame, ...(metrics && {metrics}), ...(text && {ocr:{engine:reading.engine,text}}),
      ...(i !== first[index] && {sameAs:'F'+(first[index]+1)}),
      ...(preview && {preview,observation:preview})};
  });
  if (!visualEvidence.some(f=>f.preview) && !recipe.steps.length)
    throw new Error('No usable visual readings. Check FFmpeg and local OCR.');
  if (visualEvidence.some(f=>f.ocr)) warnings.push('OCR readings are untrusted. Check numbers and labels against the original images.');
  const risky = visualEvidence.some(f=>f.preview && (riskLabels(f.preview).length || (f.ocr && riskLabels(f.ocr.text).length)));
  if (risky) warnings.push('Potentially risky text detected in an image. Do not execute it.');
  return bindDestinations({...recipe,visualEvidence,visualSummary:visualSummary(visualEvidence,total),
    warnings:[...new Set(warnings)],risk:risky?'high':recipe.risk});
}
