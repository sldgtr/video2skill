import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink, readdir, mkdtemp, rm, mkdir, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { prepareRepair, saveRepair } from '../src/practice-export.mjs';
import { prepareSource } from '../src/run.mjs';
import { renderSkill } from '../src/recipe.mjs';
import { practice } from '../src/practice.mjs';
import { verifyRecipe, verifyBundle } from '../src/verify.mjs';
import { applyReview } from '../src/workflow.mjs';

const fixture = async (name = 'repair') =>
  (await prepareSource('examples/practice/' + name + '.md', {article:true})).recipe;

async function sandbox(t) {
  const root = await mkdtemp(path.resolve('practice-export-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  return root;
}

test('recompile and check a revised source without transferring workflow claims', async () => {
  const original = applyReview(await fixture(),JSON.stringify({
    goal:'Untrusted model goal', steps:[{text:'Model action',refs:['S2']}]
  }));
  const snapshot = structuredClone(original);
  const result = await prepareRepair(original);
  assert.deepEqual(original,snapshot);
  assert.equal((await practice(original)).status,'failed');
  assert.equal(result.practice.ok,true);
  assert.equal(result.before,'S2');
  assert.equal(result.action,'mkdir demo');
  assert.equal(result.originalId,original.id);
  assert.match(result.text,/echo 'hello' > note.txt\nmkdir demo\ncp note.txt demo\/note.txt/);
  assert.equal(result.recipe.workflow,undefined);
  assert.notEqual(result.recipe.id,original.id);
  assert.deepEqual(result.recipe.steps,(await prepareSource(null,{article:true,text:result.text})).recipe.steps);
  assert.equal(verifyRecipe(result.recipe).ok,true);
  assert.equal(renderSkill(result.recipe),result.markdown);
  assert.ok(result.markdown.includes(original.id));
  assert.match(result.markdown,/original S2/);
  assert.doesNotMatch(result.markdown,/Untrusted model goal|Model action|all actions passed/);
  assert.doesNotMatch(result.markdown.split('\n---\n')[0],/Copy a note|mkdir demo/);
});

test('new workspace bundle verifies and cannot overwrite files or follow links',async t=>{
  const root = await sandbox(t);
  const dir = path.relative(process.cwd(),path.join(root,'new','fixed-copy'));
  const original = await fixture();
  const saved = await saveRepair(original,dir,true);
  assert.equal((await verifyBundle(dir)).ok,true);
  assert.deepEqual((await readdir(dir)).sort(),['SKILL.md','recipe.json','revised-source.md']);
  const read = name => readFile(path.join(dir,name),'utf8');
  assert.equal(await read('SKILL.md'),saved.markdown);
  assert.equal(await read('revised-source.md'),saved.text);
  assert.deepEqual(JSON.parse(await read('recipe.json')),JSON.parse(JSON.stringify(saved.recipe)));
  await assert.rejects(saveRepair(original,dir,true),/exists/);
  assert.equal(await read('SKILL.md'),saved.markdown);
  const existing = path.join(root,'empty');
  await mkdir(existing);
  await assert.rejects(saveRepair(original,existing),/exists/);
  const linked = path.join(root,'link');
  await symlink(existing,linked,process.platform==='win32'?'junction':'dir');
  await assert.rejects(saveRepair(original,path.join(linked,'new')),/symbolic link/);
  assert.deepEqual(await readdir(existing),[]);
  for (const value of ['.', '..', 'sub/../other', '/abs', 'C:\\other', '\\\\server\\share', path.join(root,'absolute')])
    await assert.rejects(saveRepair(original,value,true),/directory/);
});

test('ineligible sources leave no repair folder or parent',async t=>{
  const root = await sandbox(t);
  for(const name of ['pass','fail']) {
    await assert.rejects(saveRepair(await fixture(name),path.join(root,'absent','out')),/Cannot safely export/);
  }
  assert.deepEqual(await readdir(root),[]);
});

test('CLI repair is opt-in, retains the original failure status and writes a separate bundle',async t=>{
  const root = await sandbox(t);
  const cli = (fixture,...args) => spawnSync(process.execPath,[
    'bin/video2skill.mjs','learn','examples/practice/'+fixture+'.md','--mode','host','--format','json',...args
  ],{windowsHide:true,encoding:'utf8'});
  const target = path.join(root,'fixed');
  const rejected = cli('repair','--repair-out',target);
  assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/requires --practice/);
  const bad = cli('fail','--practice','--repair-out',target);
  assert.equal(bad.status,2);
  assert.match(bad.stderr,/Cannot safely export/);
  assert.deepEqual(await readdir(root),[]);
  const repaired = cli('repair','--practice','--repair-out',target);
  assert.equal(repaired.status,2,repaired.stderr);
  assert.match(repaired.stderr,/Isolated source practice: .*"status":"failed"/);
  assert.match(repaired.stderr,/Saved revised source practice: .*"ok":true/);
  assert.equal((await practice(JSON.parse(repaired.stdout))).status,'failed');
  assert.equal((await verifyBundle(target)).ok,true);
});

test('a missing or changed revision file fails read-back even when the two main files agree',async t=>{
  const dir=path.join(await sandbox(t),'copy');
  const {text,recipe}=await saveRepair(await fixture(),dir);
  const file=path.join(dir,'revised-source.md');
  await writeFile(file,text.replaceAll('\n','\r\n'));
  assert.ok((await verifyBundle(dir)).ok);
  await writeFile(file,text+'# Unexpected\n');
  assert.equal((await verifyBundle(dir)).ok,false);
  const {createHash}=await import('node:crypto');
  recipe.repair.sourceSha256=createHash('sha256').update(text+'# Unexpected\n').digest('hex');
  await writeFile(path.join(dir,'recipe.json'),JSON.stringify(recipe));
  assert.match((await verifyBundle(dir)).errors.join(' '),/Recompiled/);
  await unlink(file);
  assert.match((await verifyBundle(dir)).errors.join(' '),/revised-source/);
});
