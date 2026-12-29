import { lstat, mkdir, mkdtemp, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Script } from 'node:vm';
import { compileArticle, redact } from './brief.mjs';
import { verifyRecipe } from './verify.mjs';

// Source names are keys only. Even a validated name never reaches a filesystem API.
const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const folder = name => /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}$/.test(name) && !reserved.test(name);
function file(name) {
  const parts = name.split('/');
  const leaf = parts.pop();
  return parts.length <= 1 && parts.every(folder) && !reserved.test(leaf)
    && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,47}\.(txt|json|js)$/.test(leaf);
}

function parseLine(line) {
  let m;
  if ((m = /^mkdir (\S+)$/.exec(line)) && folder(m[1])) return { op: 'mkdir', name: m[1] };
  if ((m = /^echo '([^'\\\x00-\x1f]*)' > (\S+)$/.exec(line)) && file(m[2]) && !m[1].startsWith('-'))
    return { op: 'write', name: m[2], data: m[1] + '\n' };
  if ((m = /^(cp|cmp) (\S+) (\S+)$/.exec(line)) && file(m[2]) && file(m[3]) && m[2] !== m[3])
    return { op: m[1], source: m[2], name: m[3] };
  if ((m = /^node --check (\S+\.js)$/.exec(line)) && file(m[1])) return { op: 'syntax', name: m[1] };
}

function plan(step) {
  const id = 'S' + step.id;
  if (step.confirmationGate?.kind === 'destination')
    return {id,status:'blocked',detail:'External delivery requires a live, operator-confirmed destination. Practice never sends anything.'};
  if (step.requiresConfirmation || step.requiresElevation || step.reviewNote || step.continuation || step.risks.length)
    return { id, status: 'blocked', detail: 'Review the flagged source step before practice.' };
  if (step.role === 'heading' && !step.command) return { id, status: 'context', detail: 'Heading only.' };
  if (!step.command || !(step.origin === 'article' ? step.role === 'command' : step.origin === 'subtitle'))
    return { id, status: 'unsupported', detail: 'No explicit supported action here. Review this passage manually.' };
  const text = step.text;
  if (text.length > 16384 || /[\u2028\u2029\r\0\p{Cs}]/u.test(text))
    return { id, status: 'blocked', detail: 'Oversized or ambiguous code block.' };
  if (step.role === 'command' && /^\s*(?:\{\s*["}]|\[\s*(?:["{\d\[\]-]|true|false|null))/.test(text))
    return { id, actions: [{ op: 'json', data: text, name: id + ':json' }] };
  const actions = text.split('\n').filter(line => line.trim()).map(parseLine);
  if (!actions.length || actions.includes(undefined))
    return { id, status: 'blocked', detail: 'Unrecognized operation, ambiguous literal or unsafe path. Check the entire block.' };
  return { id, actions };
}

class PracticeError extends Error {}
class MissingParent extends PracticeError {
  constructor(name) {
    super('Create the parent directory first.');
    this.folder = name;
  }
}
function requireResult(condition, message) {
  if (!condition) throw new PracticeError(message);
}

async function temporaryRoot() {
  // macOS publishes TMPDIR under the standard /var alias. Use its fixed
  // physical prefix so even this alias need not be followed on trust.
  const raw = process.platform === 'darwin' ? tmpdir().replace(/^\/var\//, '/private/var/') : tmpdir();
  if (!path.isAbsolute(raw) || /^[\\/]{2}/.test(raw) || raw.split(/[\\/]/).includes('..')) throw new Error();
  let current = path.parse(raw).root;
  for (const component of raw.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const info = await lstat(current);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error();
  }
  const temp = await realpath(raw);
  const relative = path.relative(await realpath(process.cwd()), temp);
  if (/^[\\/]{2}/.test(temp) || !(path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)))
    throw new Error();
  return mkdtemp(path.join(temp, 'video2skill-practice-'));
}

async function sameEntry(entry) {
  const stat = await lstat(entry.path);
  if (stat.isSymbolicLink() || stat.dev !== entry.stat.dev || stat.ino !== entry.stat.ino ||
      !(entry.handle ? stat.isFile() && stat.nlink === 1 : stat.isDirectory())) throw new Error();
}

// Physical entries are flat and generated locally. Hold the original descriptors
// so a copy or comparison cannot reopen a substituted file or a user's project.
function workspace(root) {
  const entries = new Map();
  async function read(name) {
    const entry = entries.get(name);
    requireResult(entry?.handle, 'Missing input. Create the file earlier in this practice run.');
    await sameEntry(entry);
    const data = Buffer.alloc(entry.size);
    const { bytesRead } = await entry.handle.read(data, 0, data.length, 0);
    if (bytesRead !== data.length || (await entry.handle.stat()).size !== data.length) throw new Error();
    return data;
  }

  async function create(name, data) {
    requireResult(!entries.has(name), 'Duplicate destination. Use a new name for each artifact.');
    if (name.includes('/')) {
      const parent = name.split('/')[0];
      if (!entries.has(parent)) throw new MissingParent(parent);
    }
    const target = path.join(root.path, 'item-' + entries.size);
    if (!data) {
      await mkdir(target, { mode: 0o700 });
      const entry = { path: target, stat: await lstat(target) };
      entries.set(name, entry);
      await sameEntry(entry);
      return;
    }
    const handle = await open(target, 'wx+', 0o600);
    const entry = { path: target, handle, size: data.length };
    entries.set(name, entry);
    entry.stat = await handle.stat();
    await sameEntry(entry);
    await handle.writeFile(data);
    const saved = await read(name);
    requireResult(saved.equals(data), 'Saved bytes differ from input.');
    if (name.endsWith('.json') || name.endsWith(':json')) {
      try { JSON.parse(saved.toString('utf8')); }
      catch { throw new PracticeError('Invalid JSON. Check quoting, commas and closing delimiters.'); }
    }
  }

  async function apply(action) {
    await sameEntry(root);
    const { op, name, source, data } = action;
    switch (op) {
      case 'mkdir':
        await create(name);
        return 'Directory created and checked.';
      case 'json':
      case 'write':
        await create(name, Buffer.from(data));
        return op === 'json' || name.endsWith('.json') ? 'JSON saved, read back and parsed.' : 'Literal bytes saved and read back.';
      case 'cp':
        await create(name, await read(source));
        return 'Copy verified byte for byte.';
      case 'cmp':
        requireResult((await read(source)).equals(await read(name)), 'Files differ. Compare both literals and line endings.');
        return 'Files match byte for byte.';
      case 'syntax': {
        const code = (await read(name)).toString('utf8');
        try { new Script(code); } // Compile as classic script only. Never call any run method.
        catch { throw new PracticeError('Invalid classic JavaScript syntax. Check the literal or module format.'); }
        return 'Classic JavaScript syntax checked only. No code ran.';
      }
      default: throw new Error();
    }
  }

  async function cleanup() {
    let clean = true;
    for (const entry of entries.values()) {
      try {
        await entry.handle?.close();
        await sameEntry(root);
        await sameEntry(entry);
        if (entry.handle) await unlink(entry.path);
        else await rmdir(entry.path);
      } catch { clean = false; }
    }
    await sameEntry(root);
    await rmdir(root.path);
    if (!clean) throw new Error();
  }
  return { apply, cleanup };
}

function report(checks, context = [], error) {
  const passed = checks.filter(c => c.status === 'passed').length;
  const failed = checks.filter(c => c.status === 'failed').length;
  const skipped = checks.length - passed - failed;
  const status = error || checks.some(c => c.status === 'blocked') ? 'blocked'
    : failed ? 'failed' : !passed ? 'unsupported' : skipped ? 'partial' : 'passed';
  return { ok: status === 'passed', status, passed, failed, skipped, checks, context, ...(error && { error }) };
}

export async function practice(recipe) {
  return evaluatePractice(recipe);
}

async function evaluatePractice(recipe, onVerifiedInsertion) {
  if (!verifyRecipe(recipe).ok) return report([], [], 'Invalid recipe. Verify source evidence first.');
  if (recipe.steps.length > 256) return report([], [], 'Practice supports at most 256 source steps.');
  const plans = recipe.steps.map(plan);
  const context = plans.filter(p => p.status === 'context').map(p => p.id);
  const tasks = plans.filter(p => p.status !== 'context');
  const count = tasks.reduce((sum, p) => sum + (p.actions?.length || 0), 0);
  const checks = tasks.map(({ id, status, detail }) => ({
    id, status: status || 'skipped', detail: detail || 'Stopped before this step.'
  }));
  if (recipe.risk !== 'review' || recipe.warnings?.some(w => /unclosed code fence/i.test(w)))
    return report(checks, context, 'Risk is high or unknown, or the source fence is incomplete.');
  if (count > 128) return report(checks, context, 'Practice supports at most 128 operations.');
  if (!count || checks.some(c => c.status === 'blocked')) return report(checks, context);

  const { result, missing } = await runOnce(tasks, checks.slice(), context);
  if (result.status !== 'failed' || !missing || count >= 128 || tasks.some(t => !t.actions)) return result;

  // Only one unambiguous structural edit. Never move an existing instruction
  // or reparse the display string as a command. Replay the entire plan once.
  const { index, offset, parent } = missing;
  if (!folder(parent) || tasks.some(t => t.actions.some(a => a.op === 'mkdir' && a.name === parent))) return result;
  const replay = tasks.slice();
  const actions = tasks[index].actions.slice();
  actions.splice(offset, 0, { op: 'mkdir', name: parent });
  replay[index] = { ...tasks[index], actions };
  const { result: recheck } = await runOnce(replay, checks, context);
  result.proposedFix = { before: tasks[index].id, beforeOperation: offset + 1, action: 'mkdir ' + parent, recheck: recheck.status };
  if (recheck.error) result.proposedFix.error = recheck.error;
  if (recheck.ok) onVerifiedInsertion?.(offset);
  return result;
}

async function runOnce(tasks, checks, context) {
  let sandbox, error, missing;
  try {
    const dir = await temporaryRoot();
    sandbox = workspace({ path: dir, stat: await lstat(dir) });
    for (const [index, task] of tasks.entries()) {
      if (!task.actions) continue;
      const details = [];
      try {
        for (const action of task.actions) details.push(await sandbox.apply(action));
        checks[index] = { id: task.id, status: 'passed', detail: details.join(' ') };
      } catch (e) {
        if (!(e instanceof PracticeError)) throw e;
        if (e instanceof MissingParent) missing = { index, offset: details.length, parent: e.folder };
        checks[index] = { id: task.id, status: 'failed', detail: 'Operation ' + (details.length + 1) + ': ' + e.message };
        break;
      }
    }
  } catch {
    error = 'Could not safely create or verify private practice artifacts. Check the system temporary directory.';
  } finally {
    try { await sandbox?.cleanup(); }
    catch { error = 'Practice cleanup incomplete. Inspect the system temporary directory.'; }
  }
  return { result: report(checks, context, error), missing };
}

// A revision is a new document from complete recipe blocks. No original file
// path, model suggestion, client-supplied patch or diagnostic is used as input.
const revisionTitle = 'Revised practice copy';
const sensitive = /(?:(?:api|access|private)[ _-]?key|secret|pass(?:word|wd|phrase|code)|token|credential|auth|bearer|session|cookie|\b(?:pin|otp|sk-|ghp_)|密码|密钥|令牌|凭据|隐私|验证码|口令|[a-z0-9_-]{20}|\d{5})/i;

function exportable(step) {
  const text = step.text;
  if (step.origin !== 'article' || text.length > 16384 || sensitive.test(text) || redact(text) !== text) return false;
  // Keep headings free of Markdown/HTML, control characters and bidi overrides.
  if (step.role === 'heading') return !step.command && /^[\p{L}\p{N}][\p{L}\p{N} ,，。-]{0,119}$/u.test(text);
  if (step.role !== 'command' || step.command !== text) return false;
  return text.split('\n').every(line => {
    if (!line.trim()) return /^[ \t]*$/.test(line);
    const action = parseLine(line);
    if (!action) return false;
    if (action.op === 'mkdir') return true;
    if (!action.name.endsWith('.txt') || (action.source && !action.source.endsWith('.txt'))) return false;
    return action.op !== 'write' || /^[\p{L}\p{N} ,，。!-]{1,80}\n$/u.test(action.data);
  });
}

export async function repairedPracticeSource(recipe) {
  try {
    if (!verifyRecipe(recipe).ok) throw new Error();
    // Snapshot before awaiting the initial run and its isolated replay.
    const source = JSON.parse(JSON.stringify(recipe));
    const { steps, id: originalId } = source;
    if (source.platform !== 'article' || !/^video-article-(?:notes|[a-f0-9]{8}|[a-f0-9]{16})$/.test(originalId)
        || source.sourceUrl || source.warnings?.length || source.parameters?.some(p => p.sensitive)
        || source.brief?.stats?.omitted || source.brief?.stats?.redacted || source.keyframes.length
        || source.visualEvidence?.length || source.chapters.length || steps.length >= 256
        || steps[0]?.role !== 'heading' || steps[0].text !== source.name || !steps.every(exportable)) throw new Error();

    let offset;
    const { proposedFix } = await evaluatePractice(source, value => { offset = value; });
    if (proposedFix?.recheck !== 'passed' || !Number.isInteger(offset)) throw new Error();
    const { before, action } = proposedFix;
    const target = steps.find(step => 'S' + step.id === before);
    const lines = target.text.split('\n');
    const at = lines.map((line, index) => line.trim() ? index : -1).filter(i => i >= 0)[offset];
    if (at === undefined) throw new Error();
    lines.splice(at, 0, action);
    target.text = lines.join('\n');

    const blocks = steps.map(step => step.role === 'heading' ? '## ' + step.text : '~~~\n' + step.text + '\n~~~');
    const text = ['# ' + revisionTitle, ...blocks].join('\n\n') + '\n';
    const compiled = compileArticle(text);
    if (compiled.warnings.length || compiled.steps.length !== steps.length + 1
        || compiled.steps[0].text !== revisionTitle || compiled.steps[0].role !== 'heading'
        || steps.some((step, i) => step.role !== compiled.steps[i+1].role || step.text !== compiled.steps[i+1].text)
        || !(await practice(compiled)).ok) throw new Error();
    return { text, before, action, originalId };
  } catch {
    throw new Error('Cannot safely export a verified revision of this tutorial.');
  }
}
