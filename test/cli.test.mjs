import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
const cli = (...args) => execFileSync(process.execPath, ['bin/video2skill.mjs', ...args], { encoding: 'utf8' });

test('demo writes a complete bundle, stdout JSON and agents-md', async t => {
  const dir = await mkdtemp(path.resolve('cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dest = path.join(dir, 'demo-skill');
  cli('--demo', '--out', dest);
  const read = file => readFile(path.join(dest, file), 'utf8');
  assert.match(await read('SKILL.md'), /^---\nname: demo-skill/);
  const recipe = JSON.parse(cli('--demo','--format','json'));
  for (const file of ['SKILL.md', 'recipe.json']) {
    const published = await readFile(path.join('examples', 'demo-skill', file), 'utf8');
    assert.equal(published.replaceAll('\r\n', '\n'), await read(file));
  }
  assert.equal(recipe.schema, 'VideoSkillRecipe');
  assert.deepEqual(JSON.parse(await read('recipe.json')), recipe);
  assert.match(cli('examples/demo-tutorial.vtt','--format','agents-md'), /^## Tutorial runbook/);
  cli('--demo','--format','json','--out',path.join(dir,'data.json'));
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'data.json'))), recipe);
});

test('rejects traversal and unknown options', () => {
  for (const args of [['--out','../bad'], ['--oops'], ['--format','xml']]) {
    const p = spawnSync(process.execPath, ['bin/video2skill.mjs','--demo',...args]);
    assert.equal(p.status, 1);
  }
});
