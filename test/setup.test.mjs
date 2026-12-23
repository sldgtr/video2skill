import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from '../src/setup.mjs';
import { mkdtemp, readFile, readdir, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

test('all six clients preview, preserve settings, back up and converge', async t => {
  const home = await mkdtemp(path.resolve('setup-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const options = { home, agent: 'all', skill: true };
  const preview = await setup(options);
  assert.equal(preview.command, process.execPath);
  assert.ok(path.isAbsolute(preview.args[0]));
  assert.equal(path.basename(preview.args[0]), 'video2skill.mjs');
  assert.equal(preview.args[1], 'mcp');
  assert.equal(preview.changes.length, 12);
  assert.deepEqual(await readdir(home), []);
  for (const { file } of preview.changes) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, file.endsWith('.json') ? '{"keep":true}' : 'keep = true');
  }
  const result = await setup({ ...options, apply: true });
  for (const { file, backup } of result.changes) {
    assert.match(await readFile(backup, 'utf8'), /keep/);
    const content = await readFile(file, 'utf8');
    assert.match(content, /video2skill/);
    if (file.endsWith('.json')) {
      const parsed = JSON.parse(content);
      assert.ok(parsed.keep);
      if (file.endsWith('opencode.json')) assert.equal(parsed.mcp.video2skill.type, 'local');
      else assert.ok(parsed.mcpServers.video2skill.args.includes('mcp'));
    }
    if (file.endsWith('.toml')) assert.match(content, /keep = true\n\n\[mcp_servers.video2skill\]/);
  }
  assert.deepEqual((await setup({ ...options, apply: true })).changes, []);
});
test('malformed config aborts before writing any changes', async t => {
  const home = await mkdtemp(path.resolve('bad-config-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await writeFile(path.join(home, '.claude.json'), '{');
  await assert.rejects(setup({ home, agent: 'all', apply: true }));
  assert.deepEqual(await readdir(home), ['.claude.json']);
});

test('Codex migrates only the generated legacy stanza and backs it up', async t => {
  const home = await mkdtemp(path.resolve('legacy-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(path.join(home, '.codex'));
  const file = path.join(home, '.codex/config.toml');
  const old = '[mcp_servers.video2skill]\ncommand = "npx"\nargs = ["-y","@sldgtr/video2skill@1.0.0","mcp"]\n';
  const opts = { home, agent: 'codex', apply: true };
  await writeFile(file, old + 'enabled = false\n');
  await assert.rejects(setup(opts), /Review it manually/);
  await writeFile(file, old);
  const result = await setup(opts);
  assert.equal(await readFile(result.changes[0].backup, 'utf8'), old);
  assert.ok((await readFile(file, 'utf8')).includes(JSON.stringify(process.execPath)));
  assert.deepEqual((await setup(opts)).changes, []);
});
