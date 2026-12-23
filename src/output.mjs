import path from 'node:path';
import { lstat, mkdir, writeFile, unlink } from 'node:fs/promises';
import { renderSkill } from './compiler.mjs';

export async function safePath(value, workspaceOnly = false) {
  if (typeof value !== 'string' || !value.trim() || value.split(/[\\/]/).includes('..'))
    throw new Error('Unsafe output path.');
  if (process.platform === 'win32' && value.replace(/^[a-z]:/i, '').includes(':')) throw new Error('Unsafe Windows path.');
  const target = path.resolve(value);
  const rel = path.relative(process.cwd(), target);
  if (workspaceOnly && (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)))
    throw new Error('Output must be inside the workspace.');
  for (let p = target; path.dirname(p) !== p; p = path.dirname(p)) {
    const entry = await lstat(p).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (entry?.isSymbolicLink()) throw new Error('Refusing symbolic link: ' + p);
  }
  return target;
}

export async function writeBundle(recipe, dir, workspaceOnly = false) {
  const dest = await safePath(dir, workspaceOnly);
  await mkdir(dest, { recursive: true });
  const slug = path.basename(dest);
  const name = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug.length <= 64 ? slug : 'video-tutorial';
  const skill = renderSkill(recipe, false, name);
  await writeFile(path.join(dest, 'recipe.json'), JSON.stringify(recipe, null, 2) + '\n', { flag: 'wx' });
  try {
    await writeFile(path.join(dest, 'SKILL.md'), skill, { flag: 'wx' });
  } catch (error) {
    await unlink(path.join(dest, 'recipe.json'));
    throw error;
  }
  return skill;
}
