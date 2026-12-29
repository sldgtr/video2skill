import { checkInterval, requestCount } from './segments.mjs';
import { createHash } from 'node:crypto';
import { compileArticle } from './brief.mjs';
import { compileTranscript } from './compiler.mjs';
import { ingest } from './pipeline.mjs';
import { prepareReview, reason } from './workflow.mjs';
import { parseXStatusUrl } from './x-status.mjs';

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export function fromText(text, { article = false, title } = {}) {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_TEXT_BYTES)
    throw new Error('Provide non-empty text up to 2 MiB.');
  return article ? compileArticle(text, {
    title, key: createHash('sha256').update(text).digest('hex').slice(0, 8)
  }) : compileTranscript(text, title, {preserveCues:true});
}

export async function prepareSource(input, options = {}) {
  const { text, article, title, focus, budget, frameCount = 0 } = options;
  let images = [];
  const adaptive = frameCount === 'auto';
  const segmentSeconds = options.segmentSeconds ?? (adaptive ? 300 : undefined);
  if (segmentSeconds !== undefined) checkInterval(segmentSeconds);
  if (!adaptive && (!Number.isInteger(frameCount) || frameCount < 0 || frameCount > 6))
    throw new Error('Choose up to six frames or auto.');
  if (options.maxFrames !== undefined && (!adaptive || !Number.isInteger(options.maxFrames) ||
      options.maxFrames < 1 || options.maxFrames > 36)) throw new Error('Choose an automatic frame limit from 1 to 36.');
  if ((text != null || options.demo) && (frameCount || options.transcribe || options.speechApi)) throw new Error('Media options require a video.');
  const raw = text != null ? fromText(text, { article, title }) :
    await ingest(input, { ...options, preserveCues:true, capture: frameCount ? frames => { images = frames; } : undefined });
  // The same selected source has the same ID, independent of the local path.
  const hash = createHash('sha256').update(JSON.stringify(raw.steps));
  for (const image of images) hash.update(image.data);
  raw.id = 'video-' + raw.platform + '-' + hash.digest('hex').slice(0,16);
  // A gallery's prose and image references often contain no action verbs.
  // Keep them together in the default review, still respecting the budget.
  const post = raw.platform === 'article' && parseXStatusUrl(raw.sourceUrl);
  const selection = post && (focus === undefined || focus === 'balanced') ? 'full' : focus;
  const recipe = prepareReview(raw, {focus:selection, budget, segmentSeconds}, images);
  return { recipe, images };
}

export async function runSource(input, options = {}) {
  const { recipe, images } = await prepareSource(input, options);
  if (options.provider) {
    const count = requestCount(recipe);
    const limit = options.maxRequests ?? (recipe.segments && options.provider !== 'managed' ? 1 : undefined);
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || count > limit))
      throw new Error('This source needs ' + count + ' requests. Review the preview and set an explicit request limit before inference.');
    return reason(recipe, images, options);
  }
  if (images.length) throw new Error('Select a vision provider before analyzing frames.');
  return recipe;
}
