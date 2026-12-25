import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

test('static build copies nested web assets and a standalone compiler', async t => {
  const root = await mkdtemp(join(tmpdir(), 'video2skill-site-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'web/assets'), { recursive: true });
  await writeFile(join(root, 'web/assets/demo.txt'), 'demo');
  await mkdir(join(root, 'scripts'));
  await copyFile(new URL('../scripts/build-site.mjs', import.meta.url), join(root, 'scripts/build-site.mjs'));
  await cp(new URL('../src/', import.meta.url), join(root, 'src'), { recursive: true });
  execFileSync(process.execPath, ['scripts/build-site.mjs'], { cwd: root });
  assert.equal(await readFile(join(root, '_site/assets/demo.txt'), 'utf8'), 'demo');
  const { compile } = await import(pathToFileURL(join(root, '_site/src/browser.mjs')));
  const demo = await readFile(new URL('../examples/demo-tutorial.vtt', import.meta.url), 'utf8');
  assert.match(compile(demo, 'vtt').markdown, /node --test/);
});
