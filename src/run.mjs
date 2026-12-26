import { createHash } from 'node:crypto';
import { compileArticle } from './brief.mjs';
import { compileTranscript } from './compiler.mjs';
import { ingest } from './pipeline.mjs';
import { prepareReview, reason } from './workflow.mjs';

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
  if (!Number.isInteger(frameCount) || frameCount < 0 || frameCount > 6) throw new Error('Choose up to six frames.');
  if ((text != null || options.demo) && (frameCount || options.transcribe || options.speechApi)) throw new Error('Media options require a video.');
  const raw = text != null ? fromText(text, { article, title }) :
    await ingest(input, { ...options, preserveCues:true, capture: frameCount ? frames => { images = frames; } : undefined });
  // The same selected source has the same ID, independent of the local path.
  const hash = createHash('sha256').update(JSON.stringify(raw.steps));
  for (const image of images) hash.update(image.data);
  raw.id = 'video-' + raw.platform + '-' + hash.digest('hex').slice(0,16);
  const recipe = prepareReview(raw, {focus, budget}, images);
  return { recipe, images };
}

export async function runSource(input, options = {}) {
  const { recipe, images } = await prepareSource(input, options);
  if (options.provider) return reason(recipe, images, options);
  if (images.length) throw new Error('Select a vision provider before analyzing frames.');
  return recipe;
}
