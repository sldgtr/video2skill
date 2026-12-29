import { classifyBlock, distill, extractArticle } from './article.mjs';
import { windows } from './segments.mjs';
import { numbers } from './visual-evidence.mjs';
import { buildRecipe } from './recipe.mjs';
import { extractTutorialElements } from './extractor.mjs';

export function compileArticle(text, options = {}) {
  const { title, blocks, warnings } = extractArticle(text, options);
  if (!blocks.length) throw new Error('No article text found. Paste the article itself or save it as Markdown.');
  if (title.length > 4096 || blocks.length > 20000 || blocks.some(b => b.text.length > 32000))
    throw new Error('Article contains too many blocks or a very long passage. Choose a smaller excerpt.');
  const info = { title };
  const extraction = extractTutorialElements({ title, subtitles: blocks });
  return { ...buildRecipe({ source: { platform: 'article', sourceUrl: options.sourceUrl },
    key: options.key || 'notes', info, extraction, blocks }), warnings };
}

// No API tokens, model URLs or local file paths are taken from the recipe's
// metadata. The selected text can still contain secrets, so preview it first.
export function redact(text) {
  return text.replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/g, '[REDACTED]')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{15,}|github_pat_[\w-]{15,}|AKIA[A-Z0-9]{16}|AIza[\w-]{30,})\b/g, '[REDACTED]')
    // A Cookie header can contain arbitrary names, including quoted values.
    // Mask the pairs before processing individual fields in URLs and JSON.
    .replace(/(\b(?:set-)?cookie[ \t]*[:=][ \t]*)[\w.-]+[ \t]*=[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;'"]*)(?:;[ \t]*[\w.-]+[ \t]*=[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;'"]*))*/gi, '$1[REDACTED]')
    .replace(/(\b(?:set-cookie|cookie|(?:php|j)?sess(?:ion)?[_-]?id|(?:[\w]+[_-])?session|(?:x-)?[cx]srf(?:[_-]?(?:token|id))?)["']?[ \t]*[:=][ \t]*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s&,;"']+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[REDACTED]@')
    .replace(/(\b(?:bearer|basic)\s+)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/((?:\b[\w-]{0,64}(?:api[_-]?key|secret|password|passwd|token|authorization|credential|signature))["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s&,;]+)/gi, '$1[REDACTED]');
}

// Check literal numeric settings only. This is not a semantic fact checker.
// Deliberately do not use source IDs, timecodes or the user's goal as evidence.
function quantities(text) {
  return numbers(text.replace(/^\s*\d+[.)]\s+/, ''));
}

export function unsupportedNumbers(text, cited) {
  const proposed = quantities(text);
  if (!proposed.length) return [];
  const visible = new Set(cited.flatMap(e => quantities(e.text ?? e.observation ?? '')));
  return [...new Set(proposed.filter(n => !visible.has(n)))];
}

export function prepareBrief(recipe, { focus = 'balanced', budget = 6000, segmentSeconds } = {}) {
  if (!['focused', 'balanced', 'full'].includes(focus)) throw new Error('Choose focused, balanced or full.');
  if (!Number.isSafeInteger(budget) || budget < 100 || budget > 100000) throw new Error('Budget must be 100–100000 characters.');
  const blocks = recipe.steps.map(step => ({
    id: 'S' + step.id, text: step.text, risks: step.risks, kind: step.role ||
      (step.command ? 'command' : step.origin === 'chapter' ? 'heading' : classifyBlock(step.text)),
    ...(step.confirmationGate && {requiresConfirmation:true,confirmationGate:step.confirmationGate}),
    ...(step.reviewNote && { reviewNote: step.reviewNote }),
    ...(step.line && { line: step.line }),
    ...(step.timestampSec != null && { time: step.timestampSec })
  }));
  // Mark multi-line keys before selection. A filtered header must never
  // leave the following body exposed. Err on the side of masking whole blocks.
  const hidden = new Set();
  let inside = false, pendingValue = false, cookieList = false;
  for (const block of blocks) {
    // Inspect neighbours before focus, budget and chapter filtering. A header
    // or assignment can end one caption while the value begins the next.
    const continued = cookieList && /^[\w.-]+[ \t]*=/.test(block.text.trimStart());
    if (inside || pendingValue || continued) hidden.add(block);
    pendingValue = /\b(?:set-cookie|cookie|session(?:[_-]?id)?|[cx]srf(?:[_-]?token)?)["']?\s*[:=]\s*["']?\s*$/i.test(block.text);
    cookieList = (continued || /\b(?:set-)?cookie\s*[:=]/i.test(block.text)) && (pendingValue || /;\s*$/.test(block.text));
    for (const match of block.text.matchAll(/-----(BEGIN|END) [A-Z0-9 ]{0,50}PRIVATE KEY-----/gi)) {
      hidden.add(block);
      inside = match[1].toUpperCase() === 'BEGIN';
    }
  }
  const mandatory = new Set(distill(blocks, {budget:0}).blocks);
  // Repeated photo URLs have distinct source positions. Removing a repeated
  // passage would orphan the corresponding visual reference in the brief.
  const attached = new Set((recipe.visualEvidence || []).map(f=>f.sourceRef).filter(Boolean));
  for (const block of blocks) if (attached.has(block.id)) mandatory.add(block);
  const core = b => b && (b.kind !== 'prose' || mandatory.has(b));
  const segmented = segmentSeconds !== undefined;
  const groups = segmented ? windows(recipe, blocks, segmentSeconds) : [blocks];
  const inputChars = blocks.reduce((n, b) => n + b.text.length, 0);
  const warnings = [];
  let skipped = 0;
  const selected = groups.flatMap(group => {
    const relevant = group.filter((b, i) => focus === 'full' || core(b) ||
      (focus === 'balanced' && (core(group[i+1]) || core(group[i-1]))));
    const usable = segmented ? relevant.some(b => b.kind !== 'heading') : relevant.length;
    const pool = usable ? relevant : group;
    skipped += group.length - pool.length;
    // Budget is enforced on complete, masked passages by planSegments.
    // A global top-N would starve late chapters and discard repeated actions.
    if (segmented) {
      const keep = new Set(distill(pool, { budget: Number.MAX_SAFE_INTEGER }).blocks);
      return pool.filter(b => mandatory.has(b) || keep.has(b));
    }
    const choice = distill(pool, { budget });
    warnings.push(...choice.warnings);
    return choice.blocks;
  });
  if (segmented && selected.length + skipped < blocks.length) {
    warnings.push('Omitted ' + (blocks.length - selected.length - skipped) + ' repeated or non-instructional passages. Check the original for missing context.');
  }
  if (skipped) warnings.push('Filtered ' + skipped + ' background passages. Original steps remain available.');
  if (!selected.length && blocks.length) {
    warnings.push('No complete passage fits. Increase the character budget before asking a model.');
  }
  let redacted = 0;
  const evidence = selected.map(b => {
    const text = hidden.has(b) ? '[REDACTED]' : redact(b.text);
    if (text !== b.text) redacted++;
    return { ...b, text };
  });
  if (redacted) warnings.push('Masked possible secrets in ' + redacted + ' passages. Review text and images before sending.');
  return { focus, budget, ...(segmented && { segmentSeconds }), evidence, warnings, stats: {
    inputChars, outputChars: evidence.reduce((n,b) => n + b.text.length, 0),
    omitted: blocks.length - evidence.length, redacted
  } };
}
