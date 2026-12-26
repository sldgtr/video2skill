import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compileArticle } from '../src/brief.mjs';
import { compileTranscript, renderSkill } from '../src/compiler.mjs';
import { writeBundle } from '../src/output.mjs';
import { applyReview, prepareReview } from '../src/workflow.mjs';
import { rehearse, verifyBundle, verifyRecipe } from '../src/verify.mjs';

async function scratch(t) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'video2skill-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function useTemp(t, dir) {
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) {
    const previous = process.env[key];
    process.env[key] = dir;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

function accepted(report) {
  assert.deepEqual(report.errors, []);
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some(w => /safety/i.test(w)));
}

function rejected(report, pattern) {
  assert.equal(report.ok, false);
  assert.ok(report.errors.every(e => typeof e === 'string'));
  assert.match(report.errors.join(' '), pattern);
  assert.ok(Array.isArray(report.warnings));
}

function workflow() {
  const recipe = prepareReview(compileTranscript('Open a terminal.\nsudo npm install -g demo\nVerify the result.'));
  return applyReview(recipe, JSON.stringify({
    goal: 'Set up the application',
    steps: [{ text: 'Install the package', refs: ['S2'] }],
    checks: [{ text: 'Review the result', refs: ['S3'] }]
  }));
}

test('legacy v1 demo is verified read-only with the current renderer', async () => {
  const file = 'examples/demo-skill/SKILL.md';
  const original = await readFile(file);
  accepted(await verifyBundle('examples/demo-skill'));
  assert.deepEqual(await readFile(file), original);
});

test('accept untimed, timed, article and ASR recipes, including fractional weights', () => {
  for (const recipe of [
    compileTranscript('Open the app.\nnode --check main.mjs'),
    compileTranscript('WEBVTT\n\n00:02.125 --> 00:03.000\nView the report.'),
    compileTranscript(Array.from({ length: 150 }, (_, i) => 'Title ' + i).join('\n')),
    compileArticle('# Prepare\n需要本地目录。\n\n```sh\nnode --test\n```'),
    compileArticle('export API_KEY=<YOUR_API_KEY>\nhttps://github.com/org/repo')
  ]) accepted(verifyRecipe(recipe));
  const asr = compileTranscript('WEBVTT\n\n00:01.000 --> 00:03.000\n打开设置。');
  asr.transcription = { engine: 'faster-whisper', language: 'zh', cues: 1 };
  const report = verifyRecipe(asr);
  accepted(report);
  assert.match(report.warnings.join(' '), /audio/);
  asr.transcription.cues = -1;
  rejected(verifyRecipe(asr), /transcription/);
});

test('reject invalid schema, non-data objects, malformed steps and loss of risk', () => {
  for (const value of [null, [], {}, 'text', { schema: 'VideoSkillRecipe', version: 2 }]) {
    rejected(verifyRecipe(value), /VideoSkillRecipe/);
  }
  const baseline = compileTranscript('sudo npm install -g demo\nnode --test');
  accepted(verifyRecipe(baseline));
  for (const [change, pattern] of [
    [r => { r.steps[1].id = 1; }, /ID/],
    [r => { r.steps[0].text = ' '; }, /text/],
    [r => { r.steps[1].command = 'changed'; }, /command/],
    [r => { r.steps[0].weight = 0; }, /weight/],
    [r => { r.steps[0].weight++; }, /total/],
    [r => { r.steps[0].timestampSec = -1; }, /timestamp/],
    [r => { r.steps[1].time = '00:09'; }, /time/],
    [r => { r.steps[0].requiresConfirmation = false; }, /confirmation/],
    [r => { r.steps[0].requiresElevation = false; }, /elevation/],
    [r => { r.steps[0].risks = []; }, /risk/],
    [r => { r.steps[0].risks.push('unexpected\n# Injected'); }, /risk/],
    [r => { r.risk = 'review'; }, /risk/],
    [r => { r.parameters = null; }, /parameter/],
    [r => { r.steps = []; }, /No source/],
    [r => { r.name = 'sudo another-command'; }, /title risk/]
  ]) {
    const value = structuredClone(baseline);
    change(value);
    rejected(verifyRecipe(value), pattern);
  }
  const cycle = structuredClone(baseline);
  cycle.self = cycle;
  rejected(verifyRecipe(cycle), /plain/);
  let called = false;
  const accessor = Object.defineProperty({}, 'schema', { enumerable: true, get() { called = true; } });
  rejected(verifyRecipe(accessor), /accessor/);
  rejected(verifyRecipe({ ...baseline, toJSON() { called = true; } }), /plain/);
  assert.equal(called, false);
});

test('check every workflow section against actual redacted evidence and preserve STOP flags', () => {
  const original = workflow();
  accepted(verifyRecipe(original));
  assert.equal(original.workflow.steps[0].requiresConfirmation, true);
  for (const [change, pattern] of [
    [r => { r.brief.evidence[0].text = 'fabricated'; }, /brief/],
    [r => { r.brief.evidence[1].risks = []; }, /brief/],
    [r => { r.brief.evidence.pop(); }, /brief/],
    [r => { r.workflow.steps[0].refs = []; }, /reference/],
    [r => { r.workflow.steps[0].refs = ['F1']; }, /reference/],
    [r => { r.workflow.checks[0].refs = ['S99']; }, /reference/],
    [r => { r.workflow.steps[0].requiresConfirmation = false; }, /confirmation/],
    [r => { r.workflow.hazards = []; }, /hazard/],
    [r => { r.workflow.goal = 'sudo command'; }, /goal risk/],
    [r => { r.workflow.checks[0].text = 'sudo remove'; }, /confirmation/]
  ]) {
    const value = structuredClone(original);
    change(value);
    rejected(verifyRecipe(value), pattern);
  }
  const redacted = prepareReview(compileTranscript('API_KEY=secret-value'));
  assert.match(redacted.brief.evidence[0].text, /REDACTED/);
  accepted(verifyRecipe(redacted));
  redacted.brief.evidence[0].text = 'API_KEY=secret-value';
  const report = verifyRecipe(redacted);
  rejected(report, /brief/);
  assert.doesNotMatch(JSON.stringify(report), /secret-value/);
});

test('bound repetitive risk scans and flag long command classifications for manual review', () => {
  const recipe = compileTranscript('node action');
  const step = recipe.steps[0];
  step.command = step.text = 'x'.repeat(100_000);
  const manual = verifyRecipe(recipe);
  accepted(manual);
  assert.match(manual.warnings.join(' '), /category/);
  step.command = step.text = 'curl '.repeat(80) + '|'.repeat(80) + 'a'.repeat(100_000);
  rejected(verifyRecipe(recipe), /scan limit/);
});

test('silent video requires grounded actions and visual references, never fabricated transcript steps', async () => {
  const silent = prepareReview(compileTranscript('WEBVTT\n\n'), {}, [{ timestampSec: 4 }]);
  rejected(verifyRecipe(silent), /No source/);
  silent.visualEvidence[0].observation = 'Settings panel, Save button';
  const reviewed = applyReview(silent, JSON.stringify({ goal: 'Save the setting',
    steps: [{ text: 'Click Save', refs: ['F1'] }] }));
  const report = verifyRecipe(reviewed);
  accepted(report);
  assert.equal(reviewed.steps.length, 0);
  assert.match(report.warnings.join(' '), /Visual evidence only/);
  accepted(await rehearse(reviewed));
  const wrong = structuredClone(reviewed);
  wrong.visualEvidence[0].timestampSec = -1;
  rejected(verifyRecipe(wrong), /timestamp/);
  reviewed.workflow.steps[0].refs = ['S1'];
  rejected(verifyRecipe(reviewed), /reference/);
  silent.visualEvidence[0].observation = 'sudo npm install -g example';
  const flagged = applyReview(silent, JSON.stringify({ goal: 'Set up a package',
    steps: [{ text: 'Follow the on-screen setup', refs: ['F1'] }] }));
  accepted(verifyRecipe(flagged));
  flagged.workflow.steps[0].requiresConfirmation = false;
  rejected(verifyRecipe(flagged), /risk confirmation/);
});

test('rehearsal writes and re-reads only its isolated documents, with no code execution or network', async t => {
  const root = await scratch(t);
  useTemp(t, root);
  t.mock.method(globalThis, 'fetch', assert.fail);
  const marker = path.join(root, 'must-not-run');
  const inert = 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "ran")';
  const recipe = compileArticle('# Review\n```js\n' + inert + '\n```\n```json\n{"ok": true}\n```');
  recipe.sourceUrl = 'https://unreachable.invalid/tutorial';
  recipe.keyframes.push({ path: './keyframes/frame-01.png', timestampSec: 1 });
  const reviewed = applyReview(prepareReview(recipe), JSON.stringify({
    goal: 'Review source', steps: [{ text: inert, refs: ['S2'] }]
  }));
  const before = structuredClone(reviewed);
  await writeFile(path.join(root, 'keep'), 'original');
  const report = await rehearse(reviewed);
  accepted(report);
  assert.match(report.warnings.join(' '), /frame paths only/);
  assert.match(report.warnings.join(' '), /No tutorial commands/);
  assert.deepEqual(reviewed, before);
  assert.deepEqual(await readdir(root), ['keep']);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  const malformed = compileArticle('```json\n{"action": undefined}\n```');
  const syntax = await rehearse(malformed);
  accepted(syntax);
  assert.match(syntax.warnings.join(' '), /non-JSON syntax/);
  assert.deepEqual(await readdir(root), ['keep']);
});

test('rehearsal refuses a temporary directory set to the real workspace', async t => {
  useTemp(t, process.cwd());
  rejected(await rehearse(compileTranscript('Open Settings')), /outside/);
});

test('verify generated Markdown, including multi-line code that resembles front matter or HTML', async t => {
  const root = await scratch(t);
  const dir = path.join(root, 'trusted-name');
  const body = 'echo hello\n```\n# Untrusted heading\n---\n<script>doNotRun()</script>\n  trailing spaces  ';
  const recipe = prepareReview(compileArticle('# Demo\n~~~~\n' + body + '\n~~~~\nCheck the output.'));
  const md = renderSkill(recipe);
  assert.doesNotMatch(md, /^(?:# Untrusted heading|<script>|```)/m);
  for (const line of body.split('\n')) assert.ok(md.includes('       ' + line + '\n'));
  const injected = structuredClone(recipe);
  const code = injected.steps.find(s => s.role === 'command');
  code.text = code.command = 'echo a\r## heading\nline 2';
  rejected(verifyRecipe(injected), /code line/);
  await writeBundle(recipe, dir);
  accepted(await verifyBundle(dir));
  const skill = path.join(dir, 'SKILL.md');
  const expected = await readFile(skill, 'utf8');
  await writeFile(skill, expected + '\n# Added after export\n');
  rejected(await verifyBundle(dir), /SKILL.md differs/);
  await writeFile(skill, expected);
  await writeFile(path.join(dir, 'recipe.json'), '{"secret":not-json}');
  const broken = await verifyBundle(dir);
  rejected(broken, /recipe\.json/);
  assert.doesNotMatch(JSON.stringify(broken), /secret/);
});

test('refuse directory traversal, remote paths, directory links and hard-linked documents', async t => {
  const root = await scratch(t);
  const dir = path.join(root, 'export');
  await writeBundle(compileTranscript('Open settings'), dir);
  for (const value of ['', root + '/ignored/../export', '\\\\machine\\private', 'https://example.org/', 'file:///tmp']) {
    rejected(await verifyBundle(value), /local bundle/);
  }
  const linkDir = path.join(root, 'linked');
  await symlink(dir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  rejected(await verifyBundle(linkDir), /symbolic/);
  rejected(await verifyBundle(path.join(linkDir, 'missing-child')), /symbolic/);
  await link(path.join(dir, 'recipe.json'), path.join(root, 'other.json'));
  rejected(await verifyBundle(dir), /regular file/);
});

test('keyframe paths are local, non-traversing and image signatures are checked without decoding', async t => {
  const root = await scratch(t);
  const dir = path.join(root, 'frames');
  const recipe = compileTranscript('Open the frame.');
  for (const filename of ['../private.png', '/tmp/x.png', './keyframes/../x.png', './keyframes/subdir/x.png',
    './keyframes/CON.png', 'keyframes\\x.png', './keyframes/a.png:secret', './keyframes/x.png)\n# title',
    './keyframes/a.svg', 'https://example.org/frame.png']) {
    recipe.keyframes = [{ path: filename, timestampSec: 1 }];
    rejected(verifyRecipe(recipe), /keyframe path/);
  }
  recipe.keyframes = [{ path: './keyframes/frame-01-1_00s.png', timestampSec: 1 }];
  await writeBundle(recipe, dir);
  rejected(await verifyBundle(dir), /keyframe/);
  const frames = path.join(dir, 'keyframes');
  await mkdir(frames);
  const file = path.join(frames, 'frame-01-1_00s.png');
  await writeFile(file, 'not an image');
  rejected(await verifyBundle(dir), /signature/);
  await writeFile(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  accepted(await verifyBundle(dir));
  const other = path.join(root, 'aliased');
  await writeBundle(recipe, other);
  await symlink(frames, path.join(other, 'keyframes'), process.platform === 'win32' ? 'junction' : 'dir');
  rejected(await verifyBundle(other), /symbolic/);
});
