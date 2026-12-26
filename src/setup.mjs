import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, copyFile, constants, unlink } from 'node:fs/promises';
import { safePath } from './output.mjs';

const originalClients = ['codex','claude','cursor','gemini','windsurf','opencode'];
const locations = {
  antigravity: ['.gemini/config/mcp_config.json', '.gemini/antigravity-cli/skills'],
  dsh: ['.dsh/video2skill.patch.yml', '.dsh/skills'],
  codex: ['.codex/config.toml', '.codex/skills'],
  claude: ['.claude.json', '.claude/skills'],
  cursor: ['.cursor/mcp.json', '.cursor/skills'],
  gemini: ['.gemini/settings.json', '.gemini/skills'],
  windsurf: ['.codeium/windsurf/mcp_config.json', '.codeium/windsurf/skills'],
  opencode: ['.config/opencode/opencode.json', '.config/opencode/skills']
};
const command = process.execPath;
const args = [fileURLToPath(new URL('../bin/video2skill.mjs', import.meta.url)), 'mcp'];

const sizes = ['tiny', 'base', 'small'];
function serverEnv(local, whisper) {
  if (typeof local !== 'boolean') throw new Error('Expected a boolean local option.');
  if (whisper !== undefined && (!local || !sizes.includes(whisper)))
    throw new Error('Use --local with --whisper tiny|base|small.');
  if (!local) return undefined;
  return { VIDEO2SKILL_LEARN_LOCAL:'1', VIDEO2SKILL_ALLOW_VISION:'1',
    ...(whisper && { VIDEO2SKILL_WHISPER:whisper }) };
}

// Exact generated entries are the only ones eligible for automatic updates.
const variants = [undefined, serverEnv(true), ...sizes.map(size => serverEnv(true, size))];
const conflict = name => new Error('Existing ' + name + ' video2skill entry differs. Review it manually.');

function codexBlock(env, exe = command, argv = args) {
  const block = '[mcp_servers.video2skill]\ncommand = ' + JSON.stringify(exe) + '\nargs = ' + JSON.stringify(argv) + '\n';
  if (!env) return block;
  const pairs = Object.entries(env).map(([k,v]) => k + ' = ' + JSON.stringify(v));
  return block + 'env = { ' + pairs.join(', ') + ' }\n';
}

function codexMerge(raw, env) {
  if (raw.startsWith('\uFEFF')) return '\uFEFF' + codexMerge(raw.slice(1), env);
  const block = codexBlock(env);
  const entries = [...raw.matchAll(/^[ \t]*\[\s*["']?mcp_servers["']?\s*\.\s*["']?video2skill\b/gm)];
  if (entries.length > 1) throw conflict('Codex');
  let serverTable = false;
  for (const line of raw.split('\n')) {
    if (/^\s*\[/.test(line)) serverTable = /^\s*\[\s*["']?mcp_servers["']?\s*\]/.test(line);
    if (/^\s*["']?mcp_servers["']?\s*(?:\.\s*["']?video2skill\b|=)/.test(line) ||
        (serverTable && /^\s*["']?video2skill["']?\s*[.=]/.test(line))) throw conflict('Codex');
  }
  if (!entries.length) {
    return raw + (raw ? (raw.endsWith('\n') ? '\n' : '\n\n') : '') + block;
  }
  const at = entries[0].index;
  const candidates = variants.map(value => codexBlock(value));
  for (const [exe, prefix] of [['npx', []], ['cmd', ['/d', '/c', 'npx']]]) {
    candidates.push(codexBlock(undefined, exe, [...prefix, '-y', '@sldgtr/video2skill@1.0.0', 'mcp']));
  }
  const newline = raw.slice(at).startsWith('[mcp_servers.video2skill]\r\n') ? '\r\n' : '\n';
  for (const candidate of candidates) {
    const stanza = candidate.replaceAll('\n', newline);
    if (!raw.startsWith(stanza, at)) continue;
    const rest = raw.slice(at + stanza.length);
    if (/^\s*(?:\[|$)/.test(rest)) return raw.slice(0, at) + block.replaceAll('\n', newline) + rest;
  }
  throw conflict('Codex');
}

function dshPatch(env) {
  return ['- insert:', '    - id: mcp-video2skill', "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:', '        serverName: video2skill', '        transport: stdio',
    '        command: ' + JSON.stringify(command), '        args: ' + JSON.stringify(args),
    ...(env ? ['        env: ' + JSON.stringify(env)] : []),
    '        failOnStartupError: true', ''].join('\n');
}

function merge(agent, raw, env) {
  if (agent === 'codex') return codexMerge(raw, env);
  if (agent === 'dsh') {
    if (raw && !variants.some(value => raw.replaceAll('\r\n', '\n') === dshPatch(value))) throw conflict('DSH');
    return dshPatch(env);
  }
  let config;
  try { config = JSON.parse(raw || '{}'); }
  catch { throw new Error('Invalid JSON in ' + agent + ' settings. Review it manually.'); }
  const openCode = agent === 'opencode';
  const key = openCode ? 'mcp' : 'mcpServers';
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a JSON object.');
  const servers = config[key] ??= {};
  if (typeof servers !== 'object' || Array.isArray(servers)) throw new Error('Invalid MCP server map.');
  const makeEntry = value => openCode
    ? { type: 'local', command: [command, ...args], enabled: true, ...(value && {environment:value}) }
    : { command, args, ...(value && {env:value}) };
  const entry = makeEntry(env);
  if (isDeepStrictEqual(servers.video2skill, entry)) return raw;
  if (Object.hasOwn(servers, 'video2skill') && !variants.some(v => isDeepStrictEqual(servers.video2skill, makeEntry(v))))
    throw conflict(agent);
  servers.video2skill = entry;
  return JSON.stringify(config, null, 2) + '\n';
}

export async function setup({ agent, apply = false, skill = false, home = os.homedir(), local = false, whisper }) {
  const env = serverEnv(local, whisper);
  const names = agent === 'all' ? originalClients : [agent];
  const plan = [];
  for (const name of names) {
    if (!Object.hasOwn(locations, name)) throw new Error('Specify a supported --agent or all.');
    const [config, skills] = locations[name];
    for (const relative of [config, ...(skill ? [skills + '/video2skill/SKILL.md'] : [])]) {
      const file = await safePath(path.join(home, relative));
      const raw = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
      const content = relative === config ? merge(name, raw ?? '', env) :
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
  return { apply, command, args, ...(env && { env }), changes };
}

export async function setupCli(argv) {
  const opts = {};
  while (argv.length) {
    const arg = argv.shift();
    if (arg === '--agent') opts.agent = argv.shift();
    else if (arg === '--whisper') opts.whisper = argv.shift() ?? '';
    else if (arg === '--apply' || arg === '--skill' || arg === '--local') opts[arg.slice(2)] = true;
    else throw new Error('Unknown setup option: ' + arg);
  }
  console.log(JSON.stringify(await setup(opts), null, 2));
}
