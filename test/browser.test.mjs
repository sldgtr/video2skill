import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '../src/browser.mjs';
import { prepareBrief } from '../src/brief.mjs';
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
test('unquoted split checks use the end of the cue and only a bare relative JavaScript path', () => {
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

// https://dev.to/obsidianstudio/comment/41kn6
test('quoted JS paths retain exact spacing in local JSON and remain separate operands', () => {
  for (const raw of ['  "./my  file.js"   ', "'./代码 文件/测试 一.mjs'", '"my file.cjs"']) {
    const text = pair('node --check', raw, '03.999') + '\n';
    const {recipe, markdown} = compile(text, 'vtt');
    assert.deepEqual(recipe.steps, compileTranscript(text).steps);
    const [first, second] = JSON.parse(JSON.stringify(recipe)).steps;
    assert.deepEqual(first.continuation, {
      reason: 'node-check', startSec: 1, nextStartSec: 3.999,
      path: {raw, parsed: raw.trim().slice(1, -1)}
    });
    assert.equal(second.text, raw.trim());
    assert.equal(second.command, null);
    assert.match(markdown, /Review:.*filename at 3\.999s.*\n2\. /);
    assert.doesNotMatch(markdown, /\*\*STOP\*\*|node --check ["']/);
    assert.equal(compile(pair('node --check', raw, '04.001'), 'vtt').recipe.steps[0].reviewNote, undefined);
  }
});

test('a quoted operand must be a complete literal relative path', () => {
  for (const next of ['"./my file.js" --watch', '"C:\\Users\\me\\index.mjs"', '"./x.js',
    '"./a.js" "./b.js"', '"./$(pwd).js"', '"../file.js"', '"/tmp/file.js"', '"./a;whoami.js"',
    '"./a.js"\n--watch', '"./file.txt"', '"./a/../b.js"', '"./a\tb.js"']) {
    const [step] = compile(pair('node --check', next), 'vtt').recipe.steps;
    assert.equal(step.continuation, undefined, next);
    assert.equal(step.reviewNote, undefined, next);
  }
});

test('SRT preserves matched text after caption decoding and keeps diagnostics out of the brief', () => {
  const text = '1\r\n00:00:01,000 --> 00:00:02,000\r\nnode -c\r\n\r\n' +
    '2\r\n00:00:03,000 --> 00:00:04,000\r\n <b>&quot;./my  文件.js&quot;</b>  \r\n';
  const {recipe} = compile(text, 'srt');
  assert.deepEqual(recipe.steps, compileTranscript(text).steps);
  assert.deepEqual(recipe.steps[0].continuation.path, {raw:' "./my  文件.js"  ', parsed:'./my  文件.js'});
  assert.ok(prepareBrief(recipe).evidence.every(item => !('continuation' in item)));
});

test('unfinished shell tokens signal a possible continuation even after a long pause', () => {
  for (const [line, reason] of [
    ['echo "你好', 'double-quote'], ["git commit -m 'it works", 'single-quote'],
    ['echo \x60date', 'backtick'], ['curl https://example.org \\', 'trailing-backslash'],
    ['node -e "say(\\"hi\\")', 'double-quote'], ['npm install demo \\\\\\', 'trailing-backslash']
  ]) {
    const text = pair(line, 'suite de la vidéo', '20.000');
    const {recipe, markdown} = compile(text, 'vtt');
    assert.deepEqual(recipe.steps, compileTranscript(text).steps);
    assert.deepEqual(recipe.steps.map(s => s.text), [line, 'suite de la vidéo']);
    assert.deepEqual(recipe.steps[0].continuation, {reason, startSec: 1, nextStartSec: 20});
    assert.match(markdown, /Review:.*next cue at 20s.*\n2\. /);
    assert.doesNotMatch(markdown, /\*\*STOP\*\*/);
    assert.equal(recipe.risk, 'review');
  }
});

test('ignore prose, closed or escaped tokens, comments, Windows folders and untimed text', () => {
  for (const line of ['Don\'t "touch', '打开 "设置', "Go to John's office", "Make sure it's ready",
    'Try echo "hello', 'echo "it\'s done"', "echo '\"'", 'echo \\"word', 'echo \x60date\x60',
    'echo done # "comment', 'echo done \\\\', 'echo done \\  ', 'cd C:\\Users\\me\\', 'node --test']) {
    assert.equal(compile(pair(line, 'next'), 'vtt').recipe.steps[0].reviewNote, undefined, line);
  }
  assert.equal(compileTranscript('echo "hello\nworld"').steps[0].reviewNote, undefined);
  assert.equal(compileTranscript('WEBVTT\n\n00:01.000 --> 00:03.000\necho "hello').steps[0].reviewNote, undefined);
});
