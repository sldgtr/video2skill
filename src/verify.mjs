import { planSegments, coverageWarnings } from './segments.mjs';
import { unconfirmedButton, unconfirmedInput, singleFieldReading } from './screen.mjs';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, types } from 'node:util';
import { prepareBrief, unsupportedNumbers } from './brief.mjs';
import { ocrDisagrees, metricsText, validMetrics, visualSummary } from './visual-evidence.mjs';
import { parseXStatusUrl, photoLink } from './x-status.mjs';
import { validateHostReview } from './host-review.mjs';
import { bindDestinations, destinationSlot } from './destination.mjs';
import { detectElevation } from './extractor.mjs';
import { writeBundle } from './output.mjs';
import { classifyCommandKind, formatTime, renderSkill, riskLabels, withinScanLimit } from './recipe.mjs';

const MAX_DOCUMENT = 32 * 1024 * 1024;
const text = value => typeof value === 'string' && value.trim().length > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = value => Array.isArray(value) && value.every(text);
const seconds = value => Number.isFinite(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const result = (errors, warnings = []) => ({ ok: !errors.length, errors, warnings });
class Invalid extends Error {}
function check(condition, message) {
  if (!condition) throw new Invalid(message);
}
function failure(error, fallback, warnings) {
  // Avoid reflecting paths, article contents, secrets or parser excerpts.
  return result([error instanceof Invalid ? error.message : fallback], warnings);
}

// The JS API accepts the compiler's data objects in addition to parsed JSON.
// Reject accessors, custom serializers, cycles and sparse arrays before reading
// properties or invoking the normal writer. Shared risk arrays are legitimate.
function checkData(root) {
  const active = new Set();
  let nodes = 0, size = 0;
  function visit(value) {
    check(++nodes <= 2_000_000 && active.size < 64, 'Recipe is too large or deeply nested.');
    if (typeof value === 'string') size += value.length;
    check(size <= MAX_DOCUMENT, 'Recipe text exceeds the verification limit.');
    if (value == null || ['string', 'boolean', 'undefined'].includes(typeof value) || Number.isFinite(value)) return;
    check(typeof value === 'object' && !types.isProxy(value) && !active.has(value), 'Expected plain recipe data.');
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    check(array ? proto === Array.prototype : proto === Object.prototype || proto === null, 'Expected plain recipe data.');
    const keys = Object.keys(value);
    check(!array || (keys.length === value.length && keys.every((k, i) => k === String(i))), 'Malformed recipe array.');
    check(!Object.getOwnPropertySymbols(value).length && Object.getOwnPropertyNames(value).length === keys.length + Number(array),
      'Unexpected hidden recipe property.');
    active.add(value);
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      check('value' in property, 'Recipe accessors are unsupported.');
      visit(property.value);
    }
    active.delete(value);
  }
  visit(root);
}

function labels(value) {
  // Bound the heuristics on untrusted giant lines and repeated shell tokens.
  check(withinScanLimit(value), 'Risk scan limit exceeded. Split long passages and review them manually.');
  return riskLabels(value);
}

function checkMetadata(recipe, warnings) {
  check(record(recipe) && recipe.schema === 'VideoSkillRecipe' && recipe.version === 1, 'Expected VideoSkillRecipe version 1.');
  check(text(recipe.id) && text(recipe.name) && text(recipe.platform), 'Missing recipe ID, name or platform.');
  if (recipe.repair !== undefined) {
    const r = recipe.repair;
    check(record(r) && recipe.platform === 'article' && !recipe.workflow && !recipe.sourceUrl &&
      text(r.originalId) && /^video-article-(?:notes|[a-f0-9]{8}|[a-f0-9]{16})$/.test(r.originalId) && recipe.id !== r.originalId &&
      text(r.before) && /^S[1-9]\d{0,2}$/.test(r.before) && text(r.action) && /^mkdir [a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}$/.test(r.action) &&
      text(r.sourceSha256) && /^[a-f0-9]{64}$/.test(r.sourceSha256),
      'Invalid source revision record.');
  }
  check(recipe.sourceUrl == null || text(recipe.sourceUrl), 'Invalid source URL or path.');
  check(Array.isArray(recipe.chapters) && recipe.chapters.every(c => record(c) && text(c.title) && seconds(c.startSec)),
    'Invalid chapter title or timestamp.');
  check(strings(recipe.prerequisites), 'Invalid prerequisites.');
  check(Array.isArray(recipe.parameters) && recipe.parameters.every(p => record(p) && text(p.name) && text(p.kind)
    && typeof p.sensitive === 'boolean' && typeof p.required === 'boolean'), 'Invalid parameter metadata.');
  check(record(recipe.assets) && ['githubRepos', 'modelDownloads', 'comfyWorkflowUrls'].every(k =>
    Array.isArray(recipe.assets[k]) && recipe.assets[k].every(asset => record(asset) && text(asset.url))), 'Invalid recipe assets.');
  check(recipe.warnings === undefined || strings(recipe.warnings), 'Invalid source warnings.');
  if (recipe.warnings?.length) warnings.push('Review the source warnings recorded in the recipe.');
  if (recipe.transcription !== undefined) {
    const a = recipe.transcription;
    check(record(a) && text(a.engine) && text(a.language) && positive(a.cues), 'Invalid transcription metadata.');
    warnings.push('Check machine-transcribed commands, names and values against the audio.');
  }
  check(['review', 'high', 'unknown'].includes(recipe.risk), 'Invalid overall risk classification.');
  check(Array.isArray(recipe.keyframes) && recipe.keyframes.length <= 50, 'Invalid keyframe list.');
  const names = new Set();
  for (const frame of recipe.keyframes) {
    check(record(frame) && seconds(frame.timestampSec) && text(frame.path), 'Invalid keyframe record.');
    const name = /^(?:\.\/)?keyframes\/([a-z0-9][a-z0-9_-]{0,127}\.(?:png|jpe?g|webp))$/i.exec(frame.path)?.[1];
    check(name && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name), 'Unsafe keyframe path.');
    check(!names.has(name.toLowerCase()), 'Duplicate keyframe path.');
    names.add(name.toLowerCase());
  }
}

function checkSteps(recipe, warnings) {
  check(Array.isArray(recipe.steps) && recipe.steps.length <= 100_000, 'Expected an ordered list of source steps.');
  let weight = 0, previous = -1, risky = false, review = false;
  for (const [i, step] of recipe.steps.entries()) {
    const label = 'Source step ' + (i + 1);
    check(record(step) && step.id === i + 1 && text(step.text) && text(step.origin), label + ' has an invalid ID, text or origin.');
    check(step.command === null || step.command === step.text, label + ' command differs from its source text.');
    check(step.timestampSec == null || seconds(step.timestampSec), label + ' has an invalid timestamp.');
    const time = step.timestampSec == null ? null : formatTime(step.timestampSec);
    check(step.time === time && (step.timestampSec ?? -1) >= previous, label + ' time or order is inconsistent.');
    previous = step.timestampSec ?? -1;
    check(step.line === undefined || positive(step.line), label + ' has an invalid source line.');
    if (step.origin === 'article') {
      check(positive(step.line) && ['heading', 'step', 'check', 'command', 'note', 'requirement', 'prose'].includes(step.role)
        && (step.role !== 'command' || step.command), label + ' lacks its article line, role or code.');
    }
    if (step.role === 'command') check(!/[\r\0]/.test(step.text), label + ' contains invalid code line breaks or NULs.');
    check(step.reviewNote === undefined || text(step.reviewNote), label + ' has an invalid review note.');
    if (step.reviewNote) review = true;
    check(Number.isFinite(step.weight) && step.weight > 0 && step.weight <= 100, label + ' has an invalid weight.');
    weight += step.weight;
    const expected = labels(step.text);
    check(strings(step.risks) && step.risks.every(r => /^[a-z][a-z -]{0,63}$/.test(r))
      && expected.every(r => step.risks.includes(r)), label + ' has missing or invalid risk labels.');
    check(!expected.length || step.command, label + ' lost the original risky command.');
    const elevated = step.risks.includes('administrator privileges') || detectElevation(step.text).requiresElevation;
    check(typeof step.requiresElevation === 'boolean' && (!elevated || step.requiresElevation), label + ' lost an elevation warning.');
    check(typeof step.requiresConfirmation === 'boolean' && (!(step.risks.length || step.requiresElevation) || step.requiresConfirmation),
      label + ' lost its confirmation requirement.');
    check(!step.requiresConfirmation || step.risks.length, label + ' needs a reason for confirmation.');
    if (step.command?.length > 4096) {
      check(['run', 'install', 'configure', 'verify', 'comfyui'].includes(step.kind), label + ' has an invalid command kind.');
      warnings.push('Review the command category of long code samples manually.');
    } else {
      const kind = step.command ? classifyCommandKind(step.command.replace(/^sudo\s+/, '')) : 'instruction';
      check(step.kind === kind, label + ' command kind is inconsistent.');
    }
    risky ||= step.requiresConfirmation;
  }
  if (recipe.steps.length) check(Math.abs(weight - 100) < 1e-6, 'Step weights must total 100.');
  if (review) warnings.push('Review flagged source passages and possible split commands.');
  if (labels(recipe.name).length) {
    const title = recipe.name.trim().replace(/^(?:\$ |PS> |>\s)/, '');
    check(recipe.steps.some(s => s.text === title && s.requiresConfirmation), 'A title risk is missing from the source steps.');
  }
  return risky;
}

function checkWorkflow(recipe, warnings) {
  const evidence = new Map(), frameRisks = new Set();
  if (recipe.brief !== undefined) {
    check(record(recipe.brief) && Array.isArray(recipe.brief.evidence), 'Invalid evidence brief.');
    const expected = prepareBrief(recipe, recipe.brief);
    check(isDeepStrictEqual(expected, recipe.brief), 'Evidence brief differs from the source steps, risk labels or selection settings.');
    for (const entry of expected.evidence) evidence.set(entry.id, entry);
    check(recipe.steps.every(s => !s.risks.length || evidence.has('S' + s.id)), 'A risky source step is missing from the brief.');
  }
  const frames = recipe.visualEvidence === undefined ? [] : recipe.visualEvidence;
  check(Array.isArray(frames), 'Invalid visual evidence list.');
  let previousLine = 0, ocrRisk = false;
  for (const [i, frame] of frames.entries()) {
    check(record(frame) && frame.id === 'F' + (i + 1) &&
      (frame.sourceRef ? frame.timestampSec === undefined : seconds(frame.timestampSec))
      && (frame.observation === undefined || text(frame.observation)), 'Invalid frame reference or timestamp.');
    if (frame.sourceRef || recipe.visualSummary?.kind === 'gallery') {
      const source = evidence.get(frame.sourceRef);
      check(recipe.platform === 'article' && parseXStatusUrl(recipe.sourceUrl) &&
        positive(frame.line) && frame.line > previousLine && source?.line === frame.line &&
        photoLink(source.text)?.text === source.text, 'Image reference differs from its source line.');
      previousLine = frame.line;
    }
    if (frame.sameAs) {
      const original = evidence.get(frame.sameAs);
      check(/^F[1-9]\d*$/.test(frame.sameAs) && original && !original.sameAs &&
        original.preview === frame.preview && original.observation === frame.observation, 'Invalid duplicate reference.');
    }
    if (frame.metrics || frame.ocr || frame.preview || frame.sourceRef || frame.sameAs) {
      check(recipe.visualSummary && (!frame.metrics || validMetrics(frame.metrics)), 'Invalid image measurements.');
      if (frame.ocr) {
        check(text(frame.ocr.engine) && text(frame.ocr.text) && frame.ocr.text.length <= 700, 'Invalid OCR evidence.');
        if (labels(frame.ocr.text).length) ocrRisk = true;
      }
      const preview = [frame.metrics && metricsText(frame.metrics),frame.ocr && 'OCR · ' + frame.ocr.text].filter(Boolean).join('\n');
      check((frame.preview || '') === preview, 'Visual preview differs from its measurements.');
      if (!recipe.workflow) check(frame.observation === frame.preview, 'Unreviewed image interpretation.');
      if (ocrDisagrees(frame)) check(recipe.warnings?.some(w=>w.startsWith('OCR and model numbers differ in ' + frame.id + '.')),
        'Missing OCR disagreement warning.');
    }
    evidence.set(frame.id, frame);
    if (frame.observation && labels(frame.observation).length) frameRisks.add(frame.observation);
  }
  if (recipe.visualSummary) {
    const total = recipe.visualSummary.total;
    check(frames.length > 0 && frames.length <= 36 && positive(total) && total >= frames.length &&
      isDeepStrictEqual(recipe.visualSummary,visualSummary(frames,total)), 'Visual summary differs from the cited images.');
  }
  if (frames.length) warnings.push(recipe.platform === 'article' ?
    'Compare image observations with the original article.' : 'Compare sampled frames and their descriptions with the original video.');
  const plan = planSegments(recipe);
  check(isDeepStrictEqual(plan, recipe.segments), 'Segment boundaries or references differ from the evidence.');
  const bySegment = new Map((plan || []).map(segment => [segment.id, new Set(segment.refs)]));
  const workflow = recipe.workflow;
  if (workflow === undefined) {
    check(recipe.steps.length || (recipe.visualSummary?.analyzed && frames.some(f=>f.preview)),
      'No source steps or grounded visual workflow to verify.');
    if (!recipe.steps.length) warnings.push('Visual evidence only. No transcript steps were available.');
    return ocrRisk || frameRisks.size > 0;
  }
  check(record(workflow) && text(workflow.goal) && strings(workflow.hazards), 'Invalid workflow goal or hazard list.');
  check(Array.isArray(workflow.steps) && workflow.steps.length, 'No grounded workflow actions.');
  const hazards = new Set(workflow.hazards);
  if (plan) {
    check(Array.isArray(workflow.segmentGoals) && workflow.segmentGoals.length === plan.length &&
      workflow.segmentGoals.every((entry,i) => record(entry) && entry.id === plan[i].id && text(entry.goal)),
      'Invalid segment goals.');
    for (const item of workflow.segmentGoals)
      if (labels(item.goal).length) check(hazards.has(item.goal), 'Missing segment goal risk.');
  } else check(workflow.segmentGoals === undefined, 'Unexpected segment goals.');
  if (labels(workflow.goal).length) check(hazards.has(workflow.goal), 'Missing model goal risk.');
  for (const observation of frameRisks) check(hazards.has(observation), 'Missing frame observation risk.');
  let citedFrame = false;
  for (const section of ['requirements', 'steps', 'checks', 'gaps']) {
    const rows = workflow[section];
    check(Array.isArray(rows) && rows.length <= 100 * (plan?.length || 1), 'Invalid workflow ' + section + '.');
    for (const row of rows) {
      check(record(row) && text(row.text) && typeof row.requiresConfirmation === 'boolean', 'Invalid workflow item.');
      check(strings(row.refs) && row.refs.length && row.refs.length <= 50 && new Set(row.refs).size === row.refs.length
        && row.refs.every(ref => evidence.has(ref)),
        'Missing or unknown workflow evidence reference.');
      if (plan) {
        const scope = bySegment.get(row.segmentId);
        check(scope && row.refs.every(ref => scope.has(ref)), 'Workflow cites evidence outside its segment.');
      } else check(row.segmentId === undefined, 'Unexpected segment reference.');
      const cited = row.refs.map(ref => evidence.get(ref));
      for (const ref of row.refs) {
        if (!ref.startsWith('F')) continue;
        check(text(evidence.get(ref).observation), 'Frame reference is missing its observation.');
        citedFrame = true;
      }
      if (row.confirmationGate && (row.linkedReading !== undefined || row.modelRefs !== undefined)) {
        check(strings(row.modelRefs) && row.modelRefs.length && row.modelRefs.length <= 50 &&
          new Set(row.modelRefs).size === row.modelRefs.length && row.modelRefs.every(ref=>row.refs.includes(ref)),
          'Invalid delivery evidence references.');
      } else if (row.linkedReading !== undefined || row.modelRefs !== undefined) {
        const originals = row.modelRefs;
        const label = row.text.split(/ · (?:请核对画面读数|Check the frame reading) /)[0];
        const group = bySegment.get(row.segmentId);
        const options = frames.filter(frame=>group?.has(frame.id));
        const rebuilt = singleFieldReading(label,options);
        check(section === 'steps' && strings(originals) && originals.some(id=>id.startsWith('S')) &&
          isDeepStrictEqual(row.refs,[...new Set([...originals,row.linkedReading])]) &&
          rebuilt?.id === row.linkedReading && rebuilt?.text === row.text, 'Invalid supplemental screen reading.');
      }
      const unsupported = unconfirmedButton(row.text,cited) || unconfirmedInput(row.text,cited);
      if (section === 'steps') check(!unsupported,'Unconfirmed control or input belongs in open questions.');
      const danger = (section === 'gaps' && unsupported) || labels(row.text).length || unsupportedNumbers(row.text, cited).length || cited.some(e => e.risks?.length || frameRisks.has(e.observation) || (ocrDisagrees(e) && /\d/.test(row.text.normalize('NFKC'))));
      check(!danger || row.requiresConfirmation, 'A model action lost its risk confirmation.');
      check(!row.requiresConfirmation || hazards.has(row.text), 'A model action is missing from the hazard list.');
    }
  }
  warnings.push(...coverageWarnings(recipe, workflow));
  if (!recipe.steps.length) {
    check(citedFrame, 'A silent workflow needs visual evidence.');
    warnings.push('Visual evidence only. No transcript steps were available.');
  } else if (frames.length && !citedFrame) warnings.push('No sampled frame was cited.');
  if (!workflow.checks.length || workflow.gaps.length) warnings.push('Review unresolved gaps and define an expected result before use.');
  warnings.push('References establish provenance only. Check the interpretation against the source.');
  return ocrRisk || hazards.size > 0;
}

export function verifyRecipe(recipe) {
  const warnings = [];
  try {
    checkData(recipe);
    checkMetadata(recipe, warnings);
    const sourceRisk = checkSteps(recipe, warnings);
    const modelRisk = checkWorkflow(recipe, warnings);
    if (Object.hasOwn(recipe,'hostReview')) {
      try { validateHostReview(recipe,{stored:true}); }
      catch { throw new Invalid('Invalid host review or evidence references.'); }
      warnings.push('Assistant review is unverified. Check each interpretation against its cited evidence.');
    }
    // Rebuild from the text and frame readings, never from the supplied gate
    // or its status. Removing a gate, unblocking it or adding a default fails.
    // v1.5 destination bundles remain readable. The runtime applies the
    // same live checks to them and never accepts policy from the document.
    check(isDeepStrictEqual(bindDestinations(recipe,{legacy:!Object.hasOwn(recipe,'runtimePolicy')}),recipe),
      'Missing or altered destination gate, required local slot or evidence.');
    if (recipe.parameters.some(destinationSlot)) warnings.push(
      'Stop before delivery. Require operator confirmation of the current destination. Historical selections do not grant permission.');
    check(!(sourceRisk || modelRisk) || recipe.risk === 'high', 'Overall risk was downgraded.');
    if (recipe.risk === 'high') warnings.push('Explicit confirmation is required for risky operations.');
    if (recipe.risk === 'unknown') warnings.push('Risk is unknown. Review the original source manually.');
    warnings.push('Static checks do not establish safety or verify that the tutorial works.');
    return result([], [...new Set(warnings)]);
  } catch (error) {
    return failure(error, 'Malformed recipe or evidence settings.', warnings);
  }
}

function localPath(value) {
  check(text(value) && !value.includes('\0') && !/^[\\/]{2}/.test(value)
    && !value.split(/[\\/]/).includes('..') && !value.replace(/^[a-z]:[\\/]/i, '').includes(':'),
    'Expected a local bundle directory without traversal.');
  return path.resolve(value);
}

// Walk down from the root before opening a child. A symlink in an ancestor
// must be refused before any file beyond it is inspected.
async function directory(value) {
  const target = localPath(value);
  let current = path.parse(target).root;
  for (const segment of target.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await lstat(current);
    check(!info.isSymbolicLink() && info.isDirectory(), 'Expected a directory without symbolic links.');
  }
  return target;
}

async function readChecked(dir, name, image = false) {
  const file = path.join(dir, name);
  const before = await lstat(file);
  check(before.isFile() && !before.isSymbolicLink() && before.nlink === 1, 'Expected a regular file without links.');
  check(before.size > 0 && (image || before.size <= MAX_DOCUMENT), 'Empty or oversized bundle file.');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const info = await handle.stat();
    check(info.isFile() && info.dev === before.dev && info.ino === before.ino && info.size === before.size && info.nlink === 1,
      'Bundle file changed during verification.');
    const bytes = Buffer.alloc(image ? Math.min(info.size, 12) : info.size);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead, 'Bundle file ended unexpectedly.');
      offset += bytesRead;
    }
    const after = await handle.stat();
    check(after.size === info.size && after.mtimeMs === info.mtimeMs && after.nlink === 1, 'Bundle file changed during verification.');
    if (image) return bytes;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

async function checkFrames(dir, frames) {
  if (!frames.length) return;
  const folder = await directory(path.join(dir, 'keyframes'));
  for (const { path: filename } of frames) {
    const bytes = await readChecked(folder, path.posix.basename(filename), true);
    const valid = /\.png$/i.test(filename) ? bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : /\.webp$/i.test(filename) ? bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8) === 'WEBP'
        : bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    check(valid, 'Invalid keyframe image signature.');
  }
}

async function inspectBundle(value, original) {
  let stage = 'Cannot read the local bundle directory.';
  try {
    const dir = await directory(value);
    stage = 'Cannot read recipe.json as UTF-8 JSON.';
    const json = await readChecked(dir, 'recipe.json');
    if (original !== undefined) check(json === original, 'Rehearsal changed recipe.json.');
    const recipe = JSON.parse(json);
    const report = verifyRecipe(recipe);
    if (!report.ok) return report;
    const slug = path.basename(dir);
    const name = slug.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? slug : 'video-tutorial';
    stage = 'Cannot read SKILL.md as UTF-8 Markdown.';
    const markdown = await readChecked(dir, 'SKILL.md');
    const normalized = markdown.replace(/\r\n/g, '\n');
    // The browser cannot see the name of a user's download directory.
    const studioExport = normalized.startsWith('---\nname: video-tutorial\n') && name !== 'video-tutorial';
    check(normalized === renderSkill(recipe, false, studioExport ? 'video-tutorial' : name).replace(/\r\n/g, '\n'),
      'SKILL.md differs from the current renderer for this recipe and directory name.');
    if (studioExport) report.warnings.push('Studio default name. Use a video-tutorial folder or align the skill name before installing.');
    if (recipe.repair && original === undefined) {
      stage = 'Cannot read or verify revised-source.md.';
      const source = (await readChecked(dir,'revised-source.md')).replace(/\r\n/g,'\n');
      check(createHash('sha256').update(source).digest('hex') === recipe.repair.sourceSha256,
        'revised-source.md differs from the saved revision.');
      const {prepareSource} = await import('./run.mjs');
      const {recipe:rebuilt} = await prepareSource(null,{text:source,article:true,title:recipe.name,focus:'full'});
      check(recipe.id === rebuilt.id && isDeepStrictEqual(recipe.steps, JSON.parse(JSON.stringify(rebuilt.steps))),
        'Recompiled revised-source.md does not match the saved recipe.');
    } else if (recipe.repair) {
      report.warnings.push('Rehearsal omits revised-source.md. Verify the saved revision directory after export.');
    }
    stage = 'Cannot read a referenced keyframe.';
    if (original === undefined) await checkFrames(dir, recipe.keyframes);
    else if (recipe.keyframes.length) report.warnings.push('Rehearsal checked frame paths only. Verify actual frame files after export.');
    return report;
  } catch (error) {
    return failure(error, stage);
  }
}

export async function verifyBundle(dir) {
  return inspectBundle(dir);
}

export async function rehearse(recipe) {
  const preliminary = verifyRecipe(recipe);
  if (!preliminary.ok) return preliminary;
  let dir, report, created, written = false;
  try {
    // Snapshot before the first await. Never open paths from the source,
    // consult a model, start an interpreter or simulate a user's actions.
    const json = JSON.stringify(recipe, null, 2) + '\n';
    check(Buffer.byteLength(json) <= MAX_DOCUMENT, 'Recipe exceeds the rehearsal size limit.');
    const copy = JSON.parse(json);
    const temp = await realpath(localPath(tmpdir()));
    const relative = path.relative(await realpath(process.cwd()), temp);
    check(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep),
      'Choose a system temporary directory outside the current workspace.');
    dir = await mkdtemp(path.join(temp, 'video2skill-rehearsal-'));
    created = await lstat(dir);
    await writeBundle(copy, dir);
    written = true;
    report = await inspectBundle(dir, json);
    for (const step of copy.steps) {
      if (step.role !== 'command' || !/^\s*(?:\{\s*"|\[\s*["{])/.test(step.text)) continue;
      try { JSON.parse(step.text); }
      catch { report.warnings.push('Review possible non-JSON syntax in source example S' + step.id + '.'); }
    }
    report.warnings.push('Rehearsal covers bundle generation and re-reading only. No tutorial commands were run.');
  } catch (error) {
    report = failure(error, 'Could not rehearse the bundle in the system temporary directory.');
  } finally {
    if (dir && created) {
      try {
        await directory(dir);
        const now = await lstat(dir);
        check(created.dev === now.dev && created.ino === now.ino, 'Rehearsal directory changed.');
        if (written) {
          await unlink(path.join(dir, 'recipe.json'));
          await unlink(path.join(dir, 'SKILL.md'));
        }
        await rmdir(dir);
      } catch {
        report = result([...report.errors, 'Could not clean up the rehearsal directory.'], report.warnings);
      }
    }
  }
  return report;
}
