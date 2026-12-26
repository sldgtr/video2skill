import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setup } from '../src/setup.mjs';

async function sandbox(t) {
  const home = await mkdtemp(path.resolve('setup client-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}
const local = {VIDEO2SKILL_LEARN_LOCAL:'1', VIDEO2SKILL_ALLOW_VISION:'1'};
const opts = {skill:true, local:true, whisper:'base'};

test('Antigravity and DSH CLI use opt-in locations, allowlisted env, and no desktop edits', async t => {
  const home = await sandbox(t);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,['bin/video2skill.mjs','setup',...args], {
    env:{HOME:home, USERPROFILE:home, SystemRoot:process.env.SystemRoot, VIDEO2SKILL_PUBLIC_DNS:'1', OPENAI_API_KEY:'should-not-copy'},
    encoding:'utf8', windowsHide:true
  }));
  const env = {...local, VIDEO2SKILL_WHISPER:'base'};
  for (const [agent,config,skills] of [
    ['antigravity','.gemini/config/mcp_config.json','.gemini/antigravity-cli/skills'],
    ['dsh','.dsh/video2skill.patch.yml','.dsh/skills']
  ]) {
    const flags = ['--agent',agent,'--skill','--local','--whisper','base'];
    const preview = cli(...flags);
    assert.deepEqual(preview.env,env);
    const target = path.join(home,config);
    assert.deepEqual(preview.changes.map(c=>c.file),[target,path.join(home,skills,'video2skill/SKILL.md')]);
    await assert.rejects(readFile(target), {code:'ENOENT'});
    const result = cli(...flags,'--apply');
    const content = await readFile(target,'utf8');
    assert.doesNotMatch(content,/OPENAI_API_KEY|should-not-copy|PUBLIC_DNS|apiKey|provider|model:/);
    if (agent==='dsh') {
      assert.match(content,/serverName: video2skill/);
      assert.match(content,/transport: stdio/);
      for (const [key,value] of Object.entries({command:result.command,args:result.args,env})) {
        assert.ok(content.includes(key + ': ' + JSON.stringify(value)));
      }
      assert.deepEqual((await readdir(path.join(home,'.dsh'))).sort(),['skills','video2skill.patch.yml']);
    } else {
      assert.deepEqual(JSON.parse(content).mcpServers.video2skill,{command:result.command,args:result.args,env});
    }
    assert.deepEqual(cli(...flags,'--apply').changes,[]);
  }
});

test('legacy six-client local upgrades are reversible and back up the exact previous entries', async t => {
  const home = await sandbox(t);
  const base = {home,agent:'all',apply:true};
  const old = await setup(base);
  assert.equal(old.changes.length,6);
  const upgraded = await setup({...base,local:true});
  assert.equal(upgraded.changes.length,6);
  for(const {file,backup} of upgraded.changes) {
    assert.doesNotMatch(await readFile(backup,'utf8'),/VIDEO2SKILL_/);
    const content = await readFile(file,'utf8');
    if (file.endsWith('.toml')) {
      assert.match(content,/env = \{ VIDEO2SKILL_LEARN_LOCAL = "1", VIDEO2SKILL_ALLOW_VISION = "1" \}/);
    } else {
      const json = JSON.parse(content);
      assert.deepEqual(json.mcp?.video2skill.environment ?? json.mcpServers.video2skill.env,local);
    }
  }
  assert.equal((await setup({...base,local:true,whisper:'small'})).changes.length,6);
  assert.equal((await setup(base)).changes.length,6);
  assert.deepEqual((await setup(base)).changes,[]);
});

test('manual configurations, extra TOML fields, and duplicate tables abort before writes', async t => {
  const home = await sandbox(t);
  for(const agent of ['dsh','antigravity','codex']) {
    const options = {home,agent,apply:true};
    const {file} = (await setup(options)).changes[0];
    const generated = await readFile(file,'utf8');
    const edits = agent === 'codex' ? [generated+'enabled = false\n',generated+generated,
      '\uFEFF[mcp_servers.video2skill]\ncommand = "custom"\n',
      generated+'[mcp_servers.video2skill.env]\nX = "x"\n','[mcp_servers]\nvideo2skill = { command = "custom" }'] :
      agent === 'dsh' ? [generated+'# custom'] : ['{"mcpServers":{"video2skill":{"command":"other"}}}'];
    for (const content of edits) {
      await writeFile(file,content);
      await assert.rejects(setup({...options,...opts}),/Review it manually/);
      assert.equal(await readFile(file,'utf8'),content);
    }
  }
});

test('invalid Whisper flags and redirected skill paths cannot create configuration files',async t=>{
  const home = await sandbox(t);
  for(const flags of [{whisper:'tiny'},{local:true,whisper:'medium'},{local:true,whisper:''}])
    await assert.rejects(setup({home,agent:'dsh',apply:true,...flags}),/--whisper/);
  const root = path.join(home,'.dsh');
  const shared = path.join(home,'outside');
  await mkdir(root);
  await mkdir(shared);
  await symlink(shared,path.join(root,'skills'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(setup({home,agent:'dsh',apply:true,...opts}),/symbolic link/);
  assert.deepEqual(await readdir(root),['skills']);
  assert.deepEqual(await readdir(shared),[]);
});
