import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/browser.mjs';
import { compileTranscript, renderSkill } from '../src/compiler.mjs';

for (const [format, text] of [
  ['vtt', 'WEBVTT\n\n00:03.000 --> 00:06.000\n<b>sudo npm install -g demo</b>'],
  ['srt', '1\r\n00:00:03,000 --> 00:00:06,000\r\nsudo npm install -g demo']
]) {
  test(format + ' compiles locally with CLI timestamps and safety review', () => {
    const { recipe, markdown } = compile(text, format);
    const cli = compileTranscript(text);
    assert.deepEqual(recipe.steps, cli.steps);
    assert.equal(markdown, renderSkill(cli));
    const [step] = recipe.steps;
    assert.equal(step.time, '00:03');
    assert.equal(step.text, 'sudo npm install -g demo');
    assert.ok(step.risks.includes('administrator privileges'));
    assert.ok(step.risks.includes('global install'));
    assert.match(markdown, /\*\*STOP\*\*/);
  });
}

test('browser rejects unsupported formats and missing cues', () => {
  assert.throws(() => compile('notes', 'txt'), /format/);
  assert.throws(() => compile('', 'srt'), /non-empty/);
  assert.throws(() => compile('WEBVTT\n\n', 'vtt'), /No timed captions/);
});

function pair(first, second, start = '03.500') {
  return 'WEBVTT\n\n00:01.000 --> 00:03.000\n' + first +
    '\n\n00:' + start + ' --> 00:25.000\n' + second;
}

test('flag a possible split syntax check without reconstructing the command', () => {
  const text = pair('node --check', 'index.mjs');
  const { recipe, markdown } = compile(text, 'vtt');
  const cli = compileTranscript(text);
  assert.deepEqual(recipe.steps, cli.steps);
  assert.deepEqual(recipe.steps.map(s => [s.text, s.timestampSec, s.command]), [
    ['node --check', 1, 'node --check'], ['index.mjs', 3.5, null]
  ]);
  assert.equal(recipe.risk, 'review');
  assert.equal(recipe.steps[0].requiresConfirmation, false);
  assert.deepEqual(recipe.steps[0].risks, []);
  assert.match(recipe.steps[0].reviewNote, /Possible split command/);
  assert.match(markdown, /Possible split command .*filename at 3\.5s/);
  assert.match(renderSkill(cli, true), /Possible split command/);
  assert.doesNotMatch(markdown, /node --check index\.mjs|\*\*STOP\*\*/);
  assert.ok(compileTranscript(pair('$ node -c', './src/app.js')).steps[0].reviewNote);
});

test('a later split check keeps its own timing on a deduplicated step', () => {
  const text = pair('node --check', 'Open the folder') +
    '\n\n00:30.000 --> 00:32.000\nnode --check\n\n00:32.000 --> 00:34.000\nindex.js';
  const { steps } = compileTranscript(text);
  assert.equal(steps.filter(s => s.text === 'node --check').length, 1);
  assert.equal(steps[0].timestampSec, 1);
  assert.match(steps[0].reviewNote, /at 30s .*filename at 32s/);
});

test('skip distant captions, prose, complete checks and untimed notes', () => {
  for (const text of [
    pair('node --check', 'index.mjs', '20.000'),
    pair('node --check', 'Now open index.mjs'),
    pair('Try node --check', 'index.mjs'),
    pair('node --check app.js', 'index.mjs'),
    'node --check\nindex.mjs'
  ]) {
    assert.doesNotMatch(renderSkill(compileTranscript(text)), /Possible split command/);
  }
});

// Boundary cases suggested in https://dev.to/obsidianstudio/comment/41k0i
test('split checks use the end of the cue and only a bare relative JavaScript path', () => {
  for (const [start, match] of [['03.999',true],['04.000',true],['04.001',false]]) {
    const {recipe,markdown}=compile(pair('node --check','index.mjs',start),'vtt');
    assert.equal(Boolean(recipe.steps[0].reviewNote),match);
    assert.ok(markdown.includes('1. ' + String.fromCharCode(96) + ' node --check '));
    if (match) assert.match(markdown,/Review:.*\n2\. . index\.mjs /);
  }
  for (const second of ['index.mjs --watch','C:\\Users\\me\\index.mjs','my file.js','Open index.mjs']) {
    assert.equal(compile(pair('node --check',second),'vtt').recipe.steps[0].reviewNote,undefined);
  }
});
