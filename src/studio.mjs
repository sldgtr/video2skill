import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { isDirectMediaUrl } from './article-fetch.mjs';
import { isXHost, parseXStatusUrl } from './x-status.mjs';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { LOCAL_VIDEO_EXTENSIONS } from './url-parser.mjs';
import { MAX_TEXT_BYTES, prepareSource } from './run.mjs';
import { renderSkill } from './recipe.mjs';
import { catalog, install } from './model-catalog.mjs';
import { speechModels } from './speech.mjs';
import { requestCount, screenChanges } from './segments.mjs';
import { practice } from './practice.mjs';
import { reason } from './workflow.mjs';
import { rehearse, verifyRecipe } from './verify.mjs';

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/studio.css', ['studio.css', 'text/css']],
  ['/studio.js', ['studio.js', 'text/javascript']],
  ['/visual-evidence.mjs', ['../visual-evidence.mjs', 'text/javascript']],
  ['/x-status.mjs', ['../x-status.mjs', 'text/javascript']]
]);
const videoLimit = 512 * 1024 * 1024;
const nonce = () => randomBytes(32).toString('hex');

function send(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function json(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected JSON.');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_TEXT_BYTES * 2 + 4096) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid JSON.'); }
  if (!body || Object.getPrototypeOf(body) !== Object.prototype) throw new Error('Expected a JSON object.');
  return body;
}

function speechSettings(value) {
  if (!value || value.approved !== true) throw new Error('Review the audio destination before sending.');
  const {provider,model,baseUrl,apiKey} = value;
  if (![provider,model,baseUrl,apiKey].every(v => typeof v === 'string') || apiKey.length > 4096)
    throw new Error('Invalid speech settings.');
  return {provider, model, baseUrl, apiKey};
}

export function studioOptions(input, video) {
  const { transcribe, language, focus, budget, frameCount } = input;
  if (transcribe && !speechModels.some(m => m.id === transcribe)) throw new Error('Choose an installed speech model.');
  const result = { focus, budget: Number(budget ?? 6000) };
  if (input.segmentSeconds != null && input.segmentSeconds !== '')
    result.segmentSeconds = Number(input.segmentSeconds);
  if (input.gallery != null && input.gallery !== false) {
    if (video || input.kind !== 'articleUrl' || input.gallery !== true ||
        input.xPosts !== true || !parseXStatusUrl(input.text))
      throw new Error('Gallery requires a public X status URL and separate text and image permissions.');
    result.gallery = true;
    result.visualReview = true;
    result.segmentSeconds ??= 300;
  }
  if (!video) return result;
  if (frameCount === 'auto' || Number(frameCount) > 0) result.visualReview = true;
  return { ...result, transcribe: transcribe || undefined, language: language || 'auto', frameCount: frameCount === 'auto' ? 'auto' : Number(frameCount || 0),
    maxFrames: frameCount === 'auto' ? Number(input.maxFrames || 18) : undefined };
}

async function prepare(input) {
  const { kind, text } = input;
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_TEXT_BYTES)
    throw new Error('Enter a source up to 2 MiB.');
  const opts = studioOptions(input, kind === 'videoUrl');
  if (kind === 'article' || kind === 'captions')
    return prepareSource(null, { ...opts, article: kind === 'article', text });
  if (!/^https?:\/\//i.test(text) || text.length > 8192) throw new Error('Enter a public web address.');
  if (kind === 'articleUrl') return prepareSource(text, {
    ...opts, article: true, publicDns: input.publicDns === true, xPosts: input.xPosts === true
  });
  if (kind === 'videoUrl') {
    const url = new URL(text);
    const post = parseXStatusUrl(text);
    const direct = isDirectMediaUrl(url.href);
    if (url.username || url.password || url.port || (isXHost(url.hostname) && !post) ||
        !direct && !post && !/(^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|bilibili\.com|b23\.tv|bili2233\.cn|vimeo\.com)$/i.test(url.hostname))
      throw new Error('Use a public YouTube, Bilibili, Vimeo, X video post or direct video link, or open a local video.');
    if (direct) opts.publicDns = input.publicDns === true;
    if (input.speechApi) opts.speechApi = speechSettings(input.speechApi);
    return prepareSource(post?.canonicalUrl || url.href, opts);
  }
  throw new Error('Choose a source type.');
}

async function upload(req, searchParams, speechApi) {
  const ext = '.' + searchParams.get('ext');
  if (!LOCAL_VIDEO_EXTENSIONS.includes(ext)) throw new Error('Unsupported video file.');
  if (Number(req.headers['content-length']) > videoLimit) throw new Error('Video exceeds 512 MiB.');
  const opts = studioOptions(Object.fromEntries(searchParams), true);
  if (speechApi) opts.speechApi = speechApi;
  if (!speechApi && !opts.transcribe && !opts.frameCount) throw new Error('Choose transcription or frame analysis, or open the subtitles instead.');
  const dir = await mkdtemp(path.join(tmpdir(), 'video2skill-studio-'));
  try {
    const file = path.join(dir, 'lesson' + ext);
    let received = 0;
    const limit = new Transform({ transform(chunk, encoding, done) {
      received += chunk.length;
      done(received > videoLimit ? new Error('Video exceeds 512 MiB.') : null, chunk);
    }});
    await pipeline(req, limit, createWriteStream(file, {flags:'wx', mode:0o600}));
    if (!received) throw new Error('Empty video file.');
    const prepared = await prepareSource(file, opts);
    delete prepared.recipe.sourceUrl;
    return prepared;
  } finally {
    await rm(dir, {recursive:true,force:true,maxRetries:3});
  }
}

function preview({id,recipe,images}) {
  return {id, recipe, images, possibleChanges:screenChanges(recipe.visualEvidence), requestCount:requestCount(recipe), markdown: renderSkill(recipe), report: verifyRecipe(recipe)};
}

// One source in memory per local session. Each replacement invalidates its
// predecessor so a stale tab cannot accidentally send someone else's media.
export async function startStudio({idleMs = 0} = {}) {
  let lastUse = Date.now();
  let current, busy = false, origin, pending, expiry;
  function forget() {
    pending = undefined;
    clearTimeout(expiry);
  }
  const token = nonce();
  const server = createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    if ('http://' + req.headers.host !== origin) return send(res,403,{error:'Invalid local host.'});
    let acquired = false;
    try {
      const url = new URL(req.url, origin);
      if (req.method === 'GET' && assets.has(url.pathname)) {
        const [file, type] = assets.get(url.pathname);
        const content = await readFile(new URL('./studio/' + file, import.meta.url));
        res.writeHead(200,{'Content-Type':type + '; charset=utf-8'});
        return res.end(content);
      }
      if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-video2skill'] !== token)
        return send(res,403,{error:'Use the private link printed by video2skill studio.'});
      lastUse = Date.now();
      if (url.pathname === '/api/catalog') {
        const sample = await readFile(new URL('../examples/workflow-article.md', import.meta.url),'utf8');
        const practiceSample = await readFile(new URL('../examples/practice/pass.md', import.meta.url),'utf8');
        return send(res,200,{ ...await catalog(), sample, practiceSample });
      }
      if (busy) return send(res,409,{error:'An operation is still running. Wait for it to finish.'});
      busy = acquired = true;
      if (url.pathname === '/api/speech-session') {
        const config = speechSettings(await json(req));
        forget();
        pending = { ticket: nonce(), config };
        expiry = setTimeout(forget, 60000);
        expiry.unref();
        return send(res,200,{ticket:pending.ticket});
      }
      if (url.pathname === '/api/prepare' || url.pathname === '/api/video') {
        const ticket = req.headers['x-speech-ticket'];
        let speech;
        if (ticket) {
          if (pending?.ticket !== ticket || url.pathname !== '/api/video') throw new Error('Speech session expired. Review the destination again.');
          speech = pending.config;
          forget();
        }
        const result = url.pathname === '/api/video' ? await upload(req,url.searchParams,speech) : await prepare(await json(req));
        current = {id: nonce(), ...result};
        return send(res,200,preview(current));
      }
      const input = await json(req);
      if (url.pathname === '/api/authorization-demo') {
        if (url.search || Object.keys(input).length) throw new Error('The authorization demo accepts only an empty JSON object.');
        const {runAuthorizationDemo} = await import('./action-simulator.mjs');
        return send(res,200,await runAuthorizationDemo());
      }
      if (url.pathname === '/api/install') return send(res,200,await install(input.id));
      if (url.pathname === '/api/practice') {
        if (!current || current.id !== input.id) throw new Error('Preview the current source again.');
        return send(res,200,await practice(current.reviewed || current.recipe));
      }
      if (url.pathname === '/api/practice-repair') {
        if (!current || current.id !== input.id) throw new Error('Preview the current source again.');
        // Accept no suggested command, folder, Markdown or report from the browser.
        // Rebuild the copy from the retained source and validate it in isolation.
        const {prepareRepair} = await import('./practice-export.mjs');
        return send(res,200,await prepareRepair(current.reviewed || current.recipe));
      }
      if (url.pathname === '/api/rehearse') {
        if (!current || current.id !== input.id) throw new Error('Preview the current source again.');
        return send(res,200,await rehearse(current.reviewed || current.recipe));
      }
      if (url.pathname === '/api/reason') {
        if (!current || current.id !== input.id) throw new Error('Source changed. Preview again before sending.');
        const {provider,model,baseUrl,apiKey,goal} = input;
        if (![provider,model,baseUrl,apiKey,goal].every(x => x == null || typeof x === 'string'))
          throw new Error('Invalid settings.');
        // Passing an explicit empty key disables ambient CLI credentials.
        if (provider !== 'managed' && input.approved !== true)
          throw new Error('Approve the model destination before sending.');
        if (current.recipe.segments && input.maxRequests !== requestCount(current.recipe))
          throw new Error('Review the number of model requests before starting this segmented workflow.');
        const recipe = await reason(current.recipe,current.images,{ provider,model,baseUrl,apiKey:apiKey || '',goal });
        current.reviewed = recipe;
        current.id = nonce();
        return send(res,200,preview({...current,recipe}));
      }
      return send(res,404,{error:'Unknown operation.'});
    } catch (error) {
      if (!res.headersSent) send(res,400,{error: error.message.slice(0,480)});
    } finally {
      if (acquired) { busy = false; lastUse = Date.now(); }
    }
  });
  server.once('close', forget);
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  if (idleMs > 0) {
    const timer = setInterval(() => {
      if (!busy && Date.now() - lastUse >= idleMs) server.close();
    }, Math.min(idleMs, 60000));
    timer.unref();
    server.once('close', () => clearInterval(timer));
  }
  return { server, url: origin + '/#' + token };
}
