import path from 'node:path';
import { createHash } from 'node:crypto';
import { lstat, mkdir, writeFile } from 'node:fs/promises';
import { practice, repairedPracticeSource } from './practice.mjs';
import { prepareSource } from './run.mjs';
import { renderSkill } from './recipe.mjs';
import { verifyRecipe, verifyBundle } from './verify.mjs';

export async function prepareRepair(recipe) {
  // Rebuild exclusively from the locally derived source. Never inherit an
  // original workflow, model goal, observations, or user-supplied title.
  const { text, before, action, originalId } = await repairedPracticeSource(recipe);
  const title = 'Revised practice copy';
  const { recipe: revised } = await prepareSource(null, { text, article: true, title, focus: 'full' });
  revised.repair = { originalId, before, action, sourceSha256: createHash('sha256').update(text).digest('hex') };
  revised.warnings.push(
    'Revised copy of ' + originalId + '. Added ' + action + ' before the failing operation in original ' + before + '.',
    'Only the revised source operations were checked in isolation. The original failed. Model-generated actions were not tested.'
  );
  if (!verifyRecipe(revised).ok) throw new Error('The revised source did not pass recipe verification.');
  const report = await practice(revised);
  if (!report.ok) throw new Error('The revised source did not pass isolated practice.');
  return { text, before, action, originalId, recipe: revised, markdown: renderSkill(revised), practice: report };
}

function outputPath(dir, workspaceOnly) {
  if (typeof dir !== 'string' || !dir.trim() || dir !== dir.trim() || /^[\\/]{2}/.test(dir) ||
      /[\x00-\x1f]/.test(dir) || dir.split(/[\\/]/).includes('..') ||
      dir.replace(/^[a-z]:[\\/]/i, '').includes(':'))
    throw new Error('Use a new local repair directory without traversal.');
  if (workspaceOnly && (/^(?:[\\/]|[a-z]:)/i.test(dir) || path.resolve(dir) === process.cwd()))
    throw new Error('Choose a relative repair directory under the workspace.');
  return path.resolve(dir);
}

// Inspect ancestors from the root, so we never probe below a symlink. The
// final mkdir must be exclusive even when two callers race for the same path.
async function createDirectory(target) {
  const root = path.parse(target).root;
  const parts = target.slice(root.length).split(path.sep).filter(Boolean);
  if (!parts.length) throw new Error('Choose a new repair directory.');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const last = index === parts.length - 1;
    try { await mkdir(current, { mode: 0o700 }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (last) throw new Error('Choose a new repair directory. The destination exists.');
    }
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Repair directory contains a symbolic link or non-directory.');
    if (last) return info;
  }
}

export async function saveRepair(recipe, dir, workspaceOnly = false) {
  const target = outputPath(dir, workspaceOnly);
  const result = await prepareRepair(recipe);
  const slug = path.basename(target);
  if (slug.length <= 64 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))
    result.markdown = renderSkill(result.recipe, false, slug);
  const created = await createDirectory(target);
  for (const [name, content] of [
    ['revised-source.md', result.text],
    ['recipe.json', JSON.stringify(result.recipe, null, 2) + '\n'],
    ['SKILL.md', result.markdown]
  ]) {
    const current = await lstat(target);
    if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== created.dev || current.ino !== created.ino)
      throw new Error('The repair directory changed during export.');
    await writeFile(path.join(target, name), content, { flag: 'wx', mode: 0o600 });
  }
  if (!(await verifyBundle(target)).ok) throw new Error('Saved repair bundle failed verification.');
  return result;
}
