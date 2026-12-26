#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ingest } from '../src/pipeline.mjs';
import { renderSkill } from '../src/compiler.mjs';
import { safePath, writeBundle } from '../src/output.mjs';
import { runSource } from '../src/run.mjs';

const usage = [
  'video2skill <URL|video|subtitles|article> [--format skill|json|agents-md|brief] [--out PATH]',
  '  studio [--open]    Local workbench. --open launches a browser and enables idle shutdown',
  '  models [pull ID]   List providers and models or install one local model',
  '  verify DIR         Check a bundle without executing tutorial instructions',
  '  --demo             Compile the bundled offline tutorial',
  '  --skill-dir DIR    Write SKILL.md and recipe.json (default: ./video-skill)',
  '  --article          Fetch a public article URL, or read .md, .txt or .html',
  '  --public-dns       Resolve web article hosts through Google DNS (opt in)',
  '  --transcribe ID    Local speech fallback if captions are absent (e.g. small)',
  '  --speech-provider ID   Transcribe missing captions with openai, groq or custom (sends audio)',
  '  --speech-model NAME    Override speech model',
  '  --speech-base-url URL  Override the speech API root',
  '  --language CODE    Audio language (default auto)',
  '  --frames           Save keyframes with ffmpeg (skill output only)',
  '  --vision           Send sampled video frames to the chosen model (two requests)',
  '  --frame-count N    1–6 frames for --vision (default 3)',
  '  --focus MODE       focused, balanced (default), full',
  '  --budget CHARS     Evidence text target, 100–100000 (default 6000)',
  '  --provider ID      Enable model review. Remote providers may bill and receive evidence.',
  '  --model NAME       Override the provider default',
  '  --base-url URL     OpenAI-compatible API root, keys via environment only',
  '  --goal TEXT        Custom objective for model review',
  '  --rehearse         Test the bundle in a temporary directory before writing',
  '  mcp                Serve MCP over stdio',
  '  setup --agent codex|claude|cursor|gemini|windsurf|opencode|all [--apply] [--skill]'
].join('\n');

async function main(args) {
  if (args[0] === 'mcp') return (await import('../src/mcp.mjs')).serve();
  if (args[0] === 'setup') return (await import('../src/setup.mjs')).setupCli(args.slice(1));
  if (!args.length || args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (args[0] === '--version') return console.log('1.0.0');
  if (args[0] === 'studio') {
    const open = args[1] === '--open';
    if (args.length > (open ? 2 : 1)) throw new Error('Usage: studio [--open]');
    const {url} = await (await import('../src/studio.mjs')).startStudio({idleMs: open ? 60 * 60_000 : 0});
    if (open) {
      const { execFile } = await import('node:child_process');
      const [program, ...prefix] = process.platform === 'win32'
        ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), 'url.dll,FileProtocolHandler']
        : process.platform === 'darwin' ? ['/usr/bin/open'] : ['xdg-open'];
      execFile(program, [...prefix, url], { windowsHide: true, timeout: 15000 },
        error => { if (error) console.error('Open the printed URL manually.'); });
    }
    console.error('Open this private link on this device. Press Ctrl+C to stop.\n' + url);
    return;
  }
  if (args[0] === 'models') return (await import('../src/model-catalog.mjs')).modelsCli(args.slice(1));
  if (args[0] === 'verify') {
    if (args.length !== 2) throw new Error('Usage: verify DIR');
    const report = await (await import('../src/verify.mjs')).verifyBundle(args[1]);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
    return;
  }
  const opts = {};
  let input;
  while (args.length) {
    const arg = args.shift();
    if (['--demo','--frames','--no-frames','--article','--public-dns','--vision','--rehearse'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--format','--out','--skill-dir','--transcribe','--language','--focus','--budget',
      '--speech-provider','--speech-model','--speech-base-url','--provider','--model','--base-url','--goal','--frame-count'].includes(arg)) {
      if (!args[0]?.trim() || args[0].startsWith('-')) throw new Error('Missing value for ' + arg);
      opts[arg.slice(2)] = args.shift();
    } else if (arg.startsWith('-') || input) throw new Error('Unexpected argument. See --help.');
    else input = arg;
  }
  const format = opts.format || 'skill';
  if (!['skill','json','agents-md','brief'].includes(format) || (opts['skill-dir'] && (opts.out || format !== 'skill')))
    throw new Error('Invalid format or conflicting output options.');
  if (!!input === !!opts.demo) throw new Error('Provide one source or --demo.');
  if (opts.demo && opts.article) throw new Error('Choose an article or --demo.');
  if ((opts.vision || opts.model || opts['base-url'] || opts.goal) && !opts.provider)
    throw new Error('Select a --provider to use model options.');
  if (opts['frame-count'] && !opts.vision) throw new Error('Use --frame-count with --vision.');
  const speechApi = opts['speech-provider'] ? {provider:opts['speech-provider'], model:opts['speech-model'], baseUrl:opts['speech-base-url']} : undefined;
  if ((opts['speech-model'] || opts['speech-base-url']) && !speechApi) throw new Error('Choose a --speech-provider.');
  if (opts.language && !opts.transcribe && !speechApi) throw new Error('Choose a transcription method for --language.');
  if (format === 'brief' && opts.provider) throw new Error('A brief is local. Remove --provider to preview.');
  const dest = opts.out || opts['skill-dir'] || (format === 'skill' && 'video-skill');
  const out = dest && await safePath(dest);
  const frames = format === 'skill' && opts.frames && !opts['no-frames'];
  const frameCount = opts.vision ? Number(opts['frame-count'] || 3) : 0;
  if (opts.vision && (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 6))
    throw new Error('Choose 1–6 frames.');
  if (opts['public-dns'] && !opts.article) throw new Error('Use --public-dns with --article.');
  const options = { ...opts, speechApi, publicDns: opts['public-dns'], frames, frameCount, outDir: out, baseUrl: opts['base-url'],
    budget: opts.budget ? Number(opts.budget) : undefined };
  const review = opts.provider || format === 'brief' || opts.focus || opts.budget || opts.article ||
    (input && !/^https?:/i.test(input) && /\.(?:md|markdown|txt|html?)$/i.test(input));
  const recipe = await (review ? runSource : ingest)(input, options);
  for (const warning of recipe.warnings || []) console.error('Warning: ' + warning);
  if (opts.rehearse) {
    const result = await (await import('../src/verify.mjs')).rehearse(recipe);
    console.error('Isolated document rehearsal (no tutorial commands executed): ' + JSON.stringify(result));
    if (!result.ok) throw new Error('Document rehearsal failed.');
  }
  if (format === 'skill') await writeBundle(recipe, out);
  else {
    const text = format === 'agents-md' ? renderSkill(recipe, true) :
      JSON.stringify(format === 'brief' ? recipe.brief : recipe, null, 2) + '\n';
    if (!out) return process.stdout.write(text);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, text, { flag: 'wx' });
  }
  console.error('Wrote ' + recipe.steps.length + ' steps to ' + out);
}
main(process.argv.slice(2)).catch(error => { console.error('video2skill: ' + error.message); process.exitCode = 1; });
