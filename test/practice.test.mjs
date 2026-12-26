import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compileArticle } from '../src/brief.mjs';
import { compileTranscript } from '../src/compiler.mjs';
import { practice, repairedPracticeSource } from '../src/practice.mjs';

const code = text => compileArticle('~~~\n' + text + '\n~~~', { format: 'md' });
const example = async name => compileArticle(await readFile(new URL('../examples/practice/' + name + '.md', import.meta.url), 'utf8'));

test('published tutorials produce distinct, source-linked results', async () => {
  const good = await practice(await example('pass'));
  assert.equal(good.ok, true);
  assert.deepEqual([good.status, good.passed, good.failed, good.skipped], ['passed', 3, 0, 0]);
  assert.deepEqual(good.context, ['S1']);
  assert.deepEqual(good.checks.map(c => c.id), ['S2', 'S3', 'S4']);
  assert.deepEqual(JSON.parse(JSON.stringify(good)), good);
  const bad = await practice(await example('fail'));
  const fixed = await readFile(new URL('../examples/practice/fail.md', import.meta.url), 'utf8');
  assert.equal((await practice(compileArticle(fixed.replace('"fr"', '"en"')))).status, 'passed');
  assert.equal(bad.ok, false);
  assert.equal(bad.failed, 1);
  assert.equal(bad.status, 'failed');
  assert.match(bad.checks[1].detail, /Files differ/);
});

test('JSON is round-tripped, parsed and never included in diagnostics', async () => {
  const good = await practice(code('{\n  "name": "你好"\n}'));
  assert.equal(good.status, 'passed');
  assert.match(good.checks[0].detail, /read back and parsed/);
  assert.equal((await practice(code('[true, false, null]'))).status, 'passed');
  const bad = await practice(code('{"secret":"sensitive-marker",}'));
  assert.equal(bad.status, 'failed');
  assert.match(bad.checks[0].detail, /Invalid JSON/);
  assert.doesNotMatch(JSON.stringify(bad), /sensitive-marker/);
});

test('syntax check only compiles a known classic script, never runs it', async () => {
  const good = await practice(code("echo 'throw new Error()' > demo.js\nnode --check demo.js"));
  assert.equal(good.status, 'passed');
  assert.match(good.checks[0].detail, /No code ran/);
  const bad = await practice(code("echo 'const = 1' > demo.js\nnode --check demo.js"));
  assert.equal(bad.status, 'failed');
  assert.match(bad.checks[0].detail, /syntax/);
  for (const text of ['node --check demo.js', 'cp package.json x.json', "echo 'hi' > missing/x.txt", 'mkdir demo\nmkdir demo']) {
    assert.equal((await practice(code(text))).status, 'failed', text);
  }
});

test('all operations are checked before any action', async () => {
  for (const line of ['mkdir ../out', 'mkdir /abs', 'mkdir CON', 'mkdir a\\b', 'mkdir C:\\work',
    'cp ./x.txt a.txt', 'cp A.txt NUL.txt', 'cp x.txt x.txt', 'ln -s demo link', 'mkdir x && echo y',
    'echo "$(other)" > x.txt', "echo 'test' > x.txt; ls", 'node --test', 'npm install', 'sudo mkdir data',
    'node demo.js', 'node --check index.mjs', 'fetch("https://example.invalid")', 'unknown xyz']) {
    const r = await practice(code('mkdir demo\n' + line));
    assert.equal(r.status, 'blocked', line);
    assert.equal(r.passed, 0);
  }
  const unsafe = await example('pass');
  unsafe.steps[1].command = 'mkdir different';
  assert.equal((await practice(unsafe)).status, 'blocked');
  assert.equal((await practice(compileArticle('~~~sh\nmkdir demo'))).status, 'blocked');
  assert.equal((await practice(code('mkdir x\n'.repeat(129)))).status, 'blocked');
});

test('prose and manual actions cannot pass, and source flags override the plan', async () => {
  assert.equal((await practice(compileArticle('# Overview\n\nOpen the menu.'))).status, 'unsupported');
  const mixed = await practice(compileArticle('Open the menu.\n\n~~~\nmkdir demo\n~~~'));
  assert.deepEqual([mixed.ok, mixed.status, mixed.skipped, mixed.passed], [false, 'partial', 1, 1]);
  const recipe = compileTranscript('mkdir demo');
  assert.equal((await practice(recipe)).status, 'passed');
  recipe.risk = 'unknown';
  assert.equal((await practice(recipe)).status, 'blocked');
  recipe.risk = 'review';
  recipe.steps[0].reviewNote = 'Check split command.';
  assert.equal((await practice(recipe)).status, 'blocked');
  let touched = false;
  const hostile = { get steps() { touched = true; } };
  assert.equal((await practice(hostile)).status, 'blocked');
  assert.equal(touched, false);
});

test('stop at the first failure without opening local files or repeating later steps', async () => {
  const result = await practice(compileArticle('~~~\ncp package.json x.json\n~~~\n\n~~~\nmkdir later\n~~~'));
  assert.deepEqual(result.checks.map(c => c.status), ['failed', 'skipped']);
  assert.match(result.checks[0].detail, /Missing input/);
});

test('runs are independent, clean up both outcomes and refuse a linked temp ancestor', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'v2s-tests-'));
  const keys = ['TEMP', 'TMP', 'TMPDIR'];
  const original = keys.map(k => process.env[k]);
  t.after(async () => {
    keys.forEach((key, i) => {
      if (original[i] === undefined) delete process.env[key];
      else process.env[key] = original[i];
    });
    await rm(root, { recursive: true, force: true });
  });
  const pointAt = dir => { for (const key of keys) process.env[key] = dir; };
  pointAt(root);
  const recipe = await example('pass');
  const results = await Promise.all([practice(recipe), practice(recipe), practice(await example('fail'))]);
  assert.deepEqual(results.map(r => r.status), ['passed', 'passed', 'failed']);
  const repaired = await practice(await example('repair'));
  assert.equal(repaired.proposedFix.recheck, 'passed');
  assert.deepEqual(await readdir(root), []);
  const target = path.join(root, 'target');
  const link = path.join(root, 'link');
  await mkdir(path.join(target, 'child'), { recursive: true });
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  pointAt(path.join(link, 'child'));
  assert.equal((await practice(recipe)).status, 'blocked');
  assert.deepEqual(await readdir(path.join(target, 'child')), []);
});

test('replay a single missing parent before a copy without changing source or initial outcome', async () => {
  const recipe = await example('repair');
  const before = JSON.stringify(recipe);
  const result = await practice(recipe);
  assert.equal(JSON.stringify(recipe), before);
  assert.deepEqual([result.ok, result.status, result.passed, result.failed, result.skipped], [false, 'failed', 0, 1, 1]);
  assert.match(result.checks[0].detail, /Operation 2: Create the parent/);
  assert.deepEqual(result.checks.map(c => c.status), ['failed', 'skipped']);
  assert.deepEqual(result.proposedFix, { before: 'S2', beforeOperation: 2, action: 'mkdir demo', recheck: 'passed' });
  assert.deepEqual(await practice(recipe), result);
});

test('recheck still enforces subsequent checks and never repairs a second failure', async () => {
  const start = "echo 'a' > demo/a.txt";
  const simple = await practice(code(start));
  assert.deepEqual(simple.proposedFix, { before: 'S1', beforeOperation: 1, action: 'mkdir demo', recheck: 'passed' });
  for (const next of ["echo 'b' > other/b.txt", "echo 'b' > b.txt\ncmp demo/a.txt b.txt",
    "echo 'b' > demo/a.txt", 'cp missing.txt dest.txt', "echo '{' > bad.json"]) {
    const result = await practice(code(start + '\n' + next));
    assert.equal(result.status, 'failed');
    assert.deepEqual(result.proposedFix, { before: 'S1', beforeOperation: 1, action: 'mkdir demo', recheck: 'failed' });
  }
});

test('never propose a content edit, an ambiguous directory or an over-limit replay', async () => {
  for (const recipe of [
    await example('fail'), code('cp missing.txt demo/out.txt'), code('mkdir demo\nmkdir demo'),
    code("echo 'a' > demo/a.txt\nmkdir demo"), code("echo 'a' > ../demo/a.txt"),
    code("echo 'a' > demo/a.txt\nsudo mkdir x"), code("echo 'a' > demo/a.txt\nnpm install"),
    compileArticle("Open the app.\n\n~~~sh\necho 'a' > demo/a.txt\n~~~"),
    code("echo 'a' > demo/a.txt\n" + 'mkdir x\n'.repeat(127)),
  ]) {
    const result = await practice(recipe);
    assert.equal(result.ok, false);
    assert.equal(Object.hasOwn(result, 'proposedFix'), false);
  }
});

test('export a marked copy from the verified replay and keep every original operation', async () => {
  const source = await example('repair');
  const before = JSON.stringify(source);
  const result = await repairedPracticeSource(source, { before: 'S1', action: 'mkdir forged' });
  assert.equal(JSON.stringify(source), before);
  assert.deepEqual(result, {
    originalId: source.id, before: 'S2', action: 'mkdir demo',
    text: "# Revised practice copy\n\n## Copy a note to a missing folder\n\n~~~\necho 'hello' > note.txt\nmkdir demo\ncp note.txt demo/note.txt\n~~~\n\n~~~\ncmp note.txt demo/note.txt\n~~~\n",
  });
  assert.equal((await practice(compileArticle(result.text))).status, 'passed');
  assert.equal((await practice(source)).status, 'failed');
});

test('preserve blank lines and use the exact command offset from the original snapshot', async () => {
  const source = compileArticle("# 笔记\n\n~~~\nmkdir one\n\n \necho '你好' > two/hello.txt\n~~~");
  const pending = repairedPracticeSource(source);
  source.steps[1].text = 'injected';
  const result = await pending;
  assert.ok(result.text.includes("mkdir one\n\n \nmkdir two\necho '你好' > two/hello.txt"));
  assert.equal((await practice(compileArticle(result.text))).ok, true);
});

test('reject ambiguous, unsafe, incomplete, sensitive or unverified revisions with a fixed diagnostic', async () => {
  const sample = (text, title = 'Notes') => compileArticle('# ' + title + '\n\n~~~\n' + text + '\n~~~');
  const write = "echo 'hello' > demo/note.txt";
  const incomplete = sample(write);
  incomplete.warnings = ['Unclosed code fence on line 3. Review the source.'];
  for (const source of [
    await example('pass'), await example('fail'), incomplete, code(write), compileTranscript(write),
    sample(write, '[click](https://example.invalid)'), sample(write, 'Cookie MySensitiveValue'),
    sample(write, 'Notes\u202e'), sample(write, '![badge](bad)'),
    sample("echo '~~~' > demo/a.txt"), sample("echo '<img src=x>' > demo/a.txt"),
    sample("echo 'password=MySensitiveValue' > demo/a.txt"), sample("echo 'sk-123456789abcd' > demo/a.txt"),
    sample("echo 'secret value' > demo/a.txt"), sample("echo 'hello' > token/a.txt"),
    sample("echo 'hello' > ../a.txt"), sample("echo 'hello' > demo/code.js"),
    // Inserting the missing operation would exceed the block limit on recompile.
    sample(write + '\n' + ' '.repeat(16383 - write.length)),
    sample(write + '\ncp unknown.txt b.txt'), sample(write + '\nmkdir demo'),
    sample(write + '\nrm example'), sample(write + '\nunknown step'),
    compileArticle('# Notes\n\nRead the conditions first.\n\n~~~\n' + write + '\n~~~'),
    { get steps() { throw new Error('MySensitiveValue'); } },
  ]) {
    await assert.rejects(repairedPracticeSource(source), {
      message: 'Cannot safely export a verified revision of this tutorial.'
    });
  }
});
