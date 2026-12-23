import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, copyFile, constants, unlink } from 'node:fs/promises';
import { safePath } from './output.mjs';

const locations = {
  codex: ['.codex/config.toml', '.codex/skills'],
  claude: ['.claude.json', '.claude/skills'],
  cursor: ['.cursor/mcp.json', '.cursor/skills'],
  gemini: ['.gemini/settings.json', '.gemini/skills'],
  windsurf: ['.codeium/windsurf/mcp_config.json', '.codeium/windsurf/skills'],
  opencode: ['.config/opencode/opencode.json', '.config/opencode/skills']
};
const command = process.execPath;
const args = [fileURLToPath(new URL('../bin/video2skill.mjs', import.meta.url)), 'mcp'];

function merge(agent, raw) {
  if (agent === 'codex') {
    const block = '[mcp_servers.video2skill]\ncommand = ' + JSON.stringify(command) + '\nargs = ' + JSON.stringify(args) + '\n';
    if (raw.includes(block)) return raw;
    // Only replace a complete legacy stanza emitted by setup.
    for (const [exe, prefix] of [['npx', []], ['cmd', ['/d', '/c', 'npx']]]) {
      const argv = [...prefix, '-y', '@sldgtr/video2skill@1.0.0', 'mcp'];
      const legacy = '[mcp_servers.video2skill]\ncommand = ' + JSON.stringify(exe) + '\nargs = ' + JSON.stringify(argv) + '\n';
      const at = raw.indexOf(legacy);
      if (at < 0 || (at && raw[at - 1] !== '\n')) continue;
      const rest = raw.slice(at + legacy.length);
      if (/^\s*(?:\[|$)/.test(rest)) return raw.slice(0, at) + block + rest;
    }
    if (/^\s*\[\s*mcp_servers\s*\.\s*["']?video2skill\b/m.test(raw))
      throw new Error('Existing Codex video2skill entry differs. Review it manually.');
    return raw + (raw ? (raw.endsWith('\n') ? '\n' : '\n\n') : '') + block;
  }
  const config = JSON.parse(raw || '{}');
  const local = agent === 'opencode';
  const key = local ? 'mcp' : 'mcpServers';
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a JSON object.');
  const servers = config[key] ??= {};
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Invalid MCP server map.');
  const entry = local ? { type: 'local', command: [command, ...args], enabled: true } : { command, args };
  if (JSON.stringify(servers.video2skill) === JSON.stringify(entry)) return raw;
  servers.video2skill = entry;
  return JSON.stringify(config, null, 2) + '\n';
}

export async function setup({ agent, apply = false, skill = false, home = os.homedir() }) {
  const names = agent === 'all' ? Object.keys(locations) : [agent];
  const plan = [];
  for (const name of names) {
    if (!Object.hasOwn(locations, name)) throw new Error('Specify a supported --agent or all.');
    const [config, skills] = locations[name];
    for (const relative of [config, ...(skill ? [skills + '/video2skill/SKILL.md'] : [])]) {
      const file = await safePath(path.join(home, relative));
      const raw = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
      const content = relative === config ? merge(name, raw ?? '') :
        await readFile(new URL('../skills/video2skill/SKILL.md', import.meta.url), 'utf8');
      if (content !== raw) plan.push({ file, content, exists: raw !== null });
    }
  }
  const changes = [];
  for (const { file, content, exists } of plan) {
    const backup = exists && apply ? file + '.' + randomUUID() + '.bak' : null;
    if (apply) {
      await mkdir(path.dirname(file), { recursive: true });
      if (backup) await copyFile(file, backup, constants.COPYFILE_EXCL);
      const tmp = file + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, content, { mode: 0o600, flag: 'wx' });
      try { await rename(tmp, file); } catch (e) { await unlink(tmp); throw e; }
    }
    changes.push({ file, action: exists ? 'update' : 'create', backup });
  }
  return { apply, command, args, changes };
}

export async function setupCli(argv) {
  const opts = {};
  while (argv.length) {
    const arg = argv.shift();
    if (arg === '--agent') opts.agent = argv.shift();
    else if (arg === '--apply' || arg === '--skill') opts[arg.slice(2)] = true;
    else throw new Error('Unknown setup option: ' + arg);
  }
  console.log(JSON.stringify(await setup(opts), null, 2));
}
