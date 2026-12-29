import path from 'node:path';
import { fetchXStatus, isDirectMediaUrl } from './article-fetch.mjs';
import { isXHost, parseXStatusUrl } from './x-status.mjs';
import { lstat, mkdir } from 'node:fs/promises';
import { availableSpeechModels } from './speech.mjs';
import { managedStatus } from './managed.mjs';
import { MAX_TEXT_BYTES, prepareSource } from './run.mjs';
import { isTimedTranscript } from './compiler.mjs';
import { requestCount } from './segments.mjs';
import { reason } from './workflow.mjs';
import { practice } from './practice.mjs';
import { verifyRecipe } from './verify.mjs';
import { renderSkill } from './recipe.mjs';
import { writeBundle, safePath } from './output.mjs';

export function sourceKind(source, kind = 'auto') {
  if (!['auto','article','video','captions','text'].includes(kind)) throw new Error('Invalid source type.');
  if (kind !== 'auto') return kind;
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (isXHost(url.hostname)) {
      const post = parseXStatusUrl(source);
      if (!post) throw new Error('Expected a public X status URL without credentials.');
      // A bare status may contain text, an article, images or a video.
      return post.hasVideoPath ? 'video' : 'auto';
    }
    if (isDirectMediaUrl(source)) return 'video';
    return /(^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|bilibili\.com|b23\.tv|bili2233\.cn|vimeo\.com)$/i.test(url.hostname)
      ? 'video' : 'article';
  }
  if (/^BV[\w]{10}$/.test(source) || /\.(?:mov|mkv|mp4|webm)$/i.test(source)) return 'video';
  if (/\.(?:srt|vtt|bcc|json3)$/i.test(source)) return 'captions';
  if (/\.(?:txt|md|markdown|html?)$/i.test(source)) return 'article';
  throw new Error('Supply a public URL or supported file. For pasted material use kind=text.');
}

// The shortcut never consults a paid model, installs weights or accepts
// endpoint overrides. Only an explicit URL causes a source request.
export async function learnTutorial(source, {
  kind = 'auto', goal, outDir, mode = 'auto', workspaceOnly = false,
  transcribe, language, maxFrames, segmentSeconds = 300, focus = 'balanced',
  budget = 4000, check = false, publicDns = false, vision = true,
  xPosts, hostForText = false, runner, gallery = false
} = {}) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Missing source.');
  if (!['auto','host','local','fast'].includes(mode)) throw new Error('Choose auto, host, fast or local.');
  let type = sourceKind(source, kind);
  if (type !== 'text' && (/^file:|^[\\/]{2}|^["']|[\0\r\n]/i.test(source) || source.trim() !== source))
    throw new Error('Use a plain file path or public URL.');
  const post = type !== 'text' && parseXStatusUrl(source);
  if (type !== 'text' && /^https?:/i.test(source)) {
    const url = new URL(source);
    if (url.username || url.password || url.port) throw new Error('Use a public URL without credentials or a custom port.');
    if (type !== sourceKind(source) && type !== 'article' && !(post && type === 'video'))
      throw new Error('Use a supported video URL or import a local file.');
  }
  if (type === 'video' && !post && sourceKind(source) !== 'video') throw new Error('Invalid video source.');
  if (type === 'captions' && sourceKind(source) !== 'captions') throw new Error('Invalid caption source.');
  if (outDir) {
    if (workspaceOnly && (path.isAbsolute(outDir) || /^(?:[\\/]|[a-z]:)/i.test(outDir) || path.resolve(outDir) === process.cwd()))
      throw new Error('Choose a new relative output directory under the workspace.');
    await safePath(outDir, workspaceOnly);
    if (await lstat(outDir).catch(e=>{ if (e.code !== 'ENOENT') throw e; }))
      throw new Error('Choose a new output directory.');
  }
  let resolved;
  if (type === 'auto') {
    resolved = await fetchXStatus(source, { publicDns, xPosts });
    type = resolved.hasVideo ? 'video' : 'article';
  }
  const video = type === 'video';
  const galleryRequested = Boolean(vision && gallery && post && type === 'article' && (mode !== 'host' || hostForText));
  const fast = (video && mode === 'fast' && vision) || (galleryRequested && mode !== 'local');
  const useModel = !fast && (mode === 'local' || (mode === 'auto' && (video || !hostForText)));
  const status = useModel ? await managedStatus() : {};
  const local = Boolean(status.installed && status.runtime);
  if (type === 'video' && source.length > 8192) throw new Error('Use a shorter video address or file path.');
  if (mode === 'local' && !local) throw new Error('Managed model unavailable. Install Qwen3-VL and llama-server or choose host mode.');
  const frames = video && (local || fast) && vision;
  let speech;
  if (video && transcribe !== false) {
    if (transcribe) speech = transcribe;
    else if (mode !== 'host' && !fast) {
      const list = await availableSpeechModels();
      speech = list.reverse().find(m=>m.installed)?.id;
    }
  }
  const pasted = type === 'text';
  if (pasted && Buffer.byteLength(source) > MAX_TEXT_BYTES) throw new Error('Provide non-empty text up to 2 MiB.');
  const article = type === 'article' || (pasted && !isTimedTranscript(source, {preserveCues:true}));
  const prepared = await prepareSource(pasted ? null : source, {
    workspaceOnly, text: pasted ? source : undefined, article, publicDns, xPosts, focus, budget, runner,
    gallery:galleryRequested, maxImages:maxFrames, visualReview:frames || galleryRequested,
    // Retain the canonical URL and warnings. Never refetch an already resolved post.
    fetchArticle: resolved && article ? async () => resolved : undefined,
    transcribe:speech, language, frameCount: frames ? 'auto' : 0,
    maxFrames: frames ? maxFrames : undefined, compactFrames: frames && maxFrames === undefined, segmentSeconds
  });
  const { images } = prepared;
  const input = prepared.recipe;
  if (!input.brief.evidence.length && !images.length)
    throw new Error('No usable source evidence. Provide captions or configure local speech and vision.');
  if (video && !local && mode === 'auto')
    input.warnings.push('The local vision model is unavailable. Only extracted text was passed to the host.');
  const recipe = local ? await reason(input, images, {provider:'managed',goal}) : input;
  const verification = verifyRecipe(recipe);
  if (!verification.ok) throw new Error('Cannot export an inconsistent recipe. ' + verification.errors.join(' '));
  const simulation = check ? await practice(recipe) : undefined;
  if (outDir) {
    const target = await safePath(outDir, workspaceOnly);
    await mkdir(path.dirname(target), {recursive:true});
    await mkdir(target);
  }
  const skill = outDir ? await writeBundle(recipe,outDir,workspaceOnly) : renderSkill(recipe);
  return { recipe, skill, verification, practice:simulation, images, mode:local?'local':fast?'fast':'host',
    modelRequests:local?requestCount(input):0 };
}
