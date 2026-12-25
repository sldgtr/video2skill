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
