#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ingest } from '../src/pipeline.mjs';
import { destinationSlot } from '../src/destination.mjs';
import { isDirectMediaUrl } from '../src/article-fetch.mjs';
import { renderSkill } from '../src/compiler.mjs';
import { safePath, writeBundle } from '../src/output.mjs';
import { runSource } from '../src/run.mjs';

const usage = [
  'video2skill <URL|video|subtitles|article> [--format skill|json|agents-md|brief] [--out PATH]',
  '  learn SOURCE       Learn a URL/file using local models when installed, otherwise prepare a host brief',
  '  --mode auto|host|fast|local  fast reads local OCR and pixels without a vision model',
  '  --practice         Exercise supported file operations in isolation without a shell',
  '  --repair-out DIR   With --practice, save a separately rechecked revision to a new directory',
  '  --segment-seconds N Split evidence by chapter, budget and time (15–3600)',
  '  --max-frames N     Automatic sampling limit (1–36) with --frame-count auto',
  '  --max-requests N   Approval cap for segmented inference with a configured endpoint',
  '  studio [--open]    Local workbench. --open launches a browser and enables idle shutdown',
  '  models [pull ID]   List providers and models or install one local model',
  '  verify DIR         Check a bundle without executing tutorial instructions',
  '  --demo             Compile the bundled offline tutorial',
  '  --skill-dir DIR    Write SKILL.md and recipe.json (default: ./video-skill)',
  '  --article          Fetch a public article URL, or read .md, .txt or .html',
  '  --x-posts          Allow learn or --article to send public X author and post ID to FxTwitter',
  '  --gallery          With learn --x-posts, fetch public X images from pbs.twimg.com for local review',
  '  --public-dns       Resolve article and direct video hosts through Google DNS (opt in)',
  '  --transcribe ID    Local speech fallback if captions are absent (e.g. small)',
  '  --speech-provider ID   Transcribe missing captions with openai, groq or custom (sends audio)',
  '  --speech-model NAME    Override speech model',
  '  --speech-base-url URL  Override the speech API root',
  '  --language CODE    Audio language (default auto)',
  '  --frames           Save keyframes with ffmpeg (skill output only)',
  '  --vision           Analyze sampled frames with the chosen model. Preview request count with --format brief',
  '  --frame-count N    1–6 frames or auto for --vision (default 3)',
  '  --focus MODE       focused, balanced (default), full',
  '  --budget CHARS     Evidence text target, 100–100000 (default 6000)',
  '  --provider ID      Enable model review. Remote providers may bill and receive evidence.',
  '  --model NAME       Override the provider default',
  '  --base-url URL     OpenAI-compatible API root, keys via environment only',
  '  --goal TEXT        Custom objective for model review',
  '  --rehearse         Test the bundle in a temporary directory before writing',
  '  authorization-demo Run the in-memory authorization checks without sending anything',
  '  mcp [--demo-actions] Serve MCP over stdio, optionally with fixed, simulated actions',
  '  setup --agent codex|antigravity|dsh|claude|cursor|gemini|windsurf|opencode|all [--apply] [--skill] [--local [--whisper small]]'
].join('\n');

async function main(args) {
  if (args[0] === 'mcp') {
    if (args.length > 2 || (args.length === 2 && args[1] !== '--demo-actions'))
      throw new Error('Usage: mcp [--demo-actions]');
    const {serve} = await import('../src/mcp.mjs');
    if (args.length === 1) return serve();
    const {createActionSimulator} = await import('../src/action-simulator.mjs');
    return serve({actionTools:createActionSimulator().runtime.tools});
  }
  if (args[0] === 'authorization-demo') {
    if (args.length !== 1) throw new Error('The demo accepts no action data.');
    const {runAuthorizationDemo} = await import('../src/action-simulator.mjs');
    const report = await runAuthorizationDemo();
    console.log(JSON.stringify(report,null,2));
    if (!report.ok) process.exitCode=1;
    return;
  }
  if (args[0] === 'setup') return (await import('../src/setup.mjs')).setupCli(args.slice(1));
  if (!args.length || args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (args[0] === '--version') return console.log('1.6.0');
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
  const learn = args[0] === 'learn';
  if (learn) args.shift();
  const opts = {};
  let input;
  while (args.length) {
    const arg = args.shift();
    if (['--demo','--frames','--no-frames','--article','--x-posts','--gallery','--public-dns','--vision','--rehearse','--practice'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--format','--out','--skill-dir','--repair-out','--transcribe','--language','--focus','--budget',
      '--speech-provider','--speech-model','--speech-base-url','--provider','--model','--base-url','--goal','--frame-count','--segment-seconds','--max-frames','--max-requests','--mode'].includes(arg)) {
      if (!args[0]?.trim() || args[0].startsWith('-')) throw new Error('Missing value for ' + arg);
      opts[arg.slice(2)] = args.shift();
    } else if (arg.startsWith('-') || input) throw new Error('Unexpected argument. See --help.');
    else input = arg;
  }
  const repairDir = opts['repair-out'];
  if (repairDir && !opts.practice) throw new Error('--repair-out requires --practice.');
  const format = opts.format || 'skill';
  if (!['skill','json','agents-md','brief'].includes(format) || (opts['skill-dir'] && (opts.out || format !== 'skill')))
    throw new Error('Invalid format or conflicting output options.');
  if (!!input === !!opts.demo) throw new Error('Provide one source or --demo.');
  if (opts.demo && opts.article) throw new Error('Choose an article or --demo.');
  if (learn && [opts.demo,opts.provider,opts.model,opts['base-url'],opts['speech-provider'],opts['speech-model'],
      opts['speech-base-url'],opts['frame-count'],opts.vision,opts.frames,opts['max-requests']].some(Boolean))
    throw new Error('learn uses local models only. Use the regular source command for explicit providers or fixed frame counts.');
  if (!learn && opts.mode) throw new Error('--mode is only supported with learn.');
  if (opts['x-posts'] && !learn && !opts.article) throw new Error('Use --x-posts with learn or --article.');
  if (opts.gallery && (!learn || !opts['x-posts'] || opts.mode === 'host' || opts['no-frames']))
    throw new Error('Use --gallery with learn --x-posts and fast, auto or local mode.');
  if ((opts.vision || opts.model || opts['base-url'] || (opts.goal && !learn)) && !opts.provider && !(opts.vision && format === 'brief'))
    throw new Error('Select a --provider to use model options.');
  if (opts['frame-count'] && !opts.vision) throw new Error('Use --frame-count with --vision.');
  const speechApi = opts['speech-provider'] ? {provider:opts['speech-provider'], model:opts['speech-model'], baseUrl:opts['speech-base-url']} : undefined;
  if ((opts['speech-model'] || opts['speech-base-url']) && !speechApi) throw new Error('Choose a --speech-provider.');
  if (!learn && opts.language && !opts.transcribe && !speechApi) throw new Error('Choose a transcription method for --language.');
  if (format === 'brief' && opts.provider) throw new Error('A brief is local. Remove --provider to preview.');
  const dest = opts.out || opts['skill-dir'] || (format === 'skill' && 'video-skill');
  const out = dest && await safePath(dest);
  if (repairDir && out) {
    const repair = path.resolve(repairDir);
    const contains = (parent, child) => {
      const relative = path.relative(parent, child);
      return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
    };
    if (contains(repair, out) || contains(out, repair))
      throw new Error('Use separate original and repair destinations.');
  }
  const frames = format === 'skill' && opts.frames && !opts['no-frames'];
  const frameCount = opts['frame-count'] === 'auto' ? 'auto' : opts.vision ? Number(opts['frame-count'] || 3) : 0;
  const maxFrames = opts['max-frames'] === undefined ? undefined : Number(opts['max-frames']);
  const maxRequests = opts['max-requests'] === undefined ? undefined : Number(opts['max-requests']);
  const segmentSeconds = opts['segment-seconds'] === undefined ? undefined : Number(opts['segment-seconds']);
  if (maxRequests !== undefined && (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 292))
    throw new Error('Use a request limit from 1 to 292.');
  if (maxFrames !== undefined && (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 36 || (!learn && frameCount !== 'auto')))
    throw new Error('Use --max-frames 1–36 with learn or --frame-count auto.');
  if (opts.vision && frameCount !== 'auto' && (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 6))
    throw new Error('Choose 1–6 frames.');
  if (!learn && opts['public-dns'] && !opts.article && !isDirectMediaUrl(input))
    throw new Error('Use --public-dns with --article or a direct video link.');
  const options = { ...opts, speechApi, segmentSeconds, maxFrames, maxRequests, publicDns: opts['public-dns'], frames, frameCount, outDir: out, baseUrl: opts['base-url'],
    xPosts: opts['x-posts'] === true, budget: opts.budget ? Number(opts.budget) : undefined };
  const review = opts.practice || segmentSeconds !== undefined || opts.provider || format === 'brief' || opts.focus || opts.budget || opts.article ||
    (input && !/^https?:/i.test(input) && /\.(?:md|markdown|txt|html?)$/i.test(input));
  const { prepareSource } = await import('../src/run.mjs');
  const { requestCount } = await import('../src/segments.mjs');
  let recipe;
  if (learn) {
    const {learnTutorial} = await import('../src/learn.mjs');
    const result = await learnTutorial(input, {
      kind: opts.article ? 'article' : 'auto', gallery:opts.gallery,
      mode: format === 'brief' ? (opts.mode === 'fast' || opts.gallery ? 'fast' : 'host') : opts.mode,
      maxFrames, segmentSeconds, goal:opts.goal, language:opts.language, transcribe:opts.transcribe,
      focus:opts.focus, budget:options.budget, publicDns:options.publicDns, xPosts:options.xPosts, vision:!opts['no-frames']
    });
    recipe = result.recipe;
    console.error('Learn mode: ' + result.mode + ' · ' + result.modelRequests + ' local model request(s).');
  } else if (format === 'brief') {
    recipe = (await prepareSource(input,options)).recipe;
  } else recipe = await (review ? runSource : ingest)(input, options);
  if (opts.practice) {
    const result = await (await import('../src/practice.mjs')).practice(recipe);
    console.error('Isolated source practice: ' + JSON.stringify(result));
    if (!result.ok) process.exitCode = 2;
  }
  for (const warning of recipe.warnings || []) console.error('Warning: ' + warning);
  if (opts.rehearse) {
    const result = await (await import('../src/verify.mjs')).rehearse(recipe);
    console.error('Isolated document rehearsal (no tutorial commands executed): ' + JSON.stringify(result));
    if (!result.ok) throw new Error('Document rehearsal failed.');
  }
  if (format === 'skill') await writeBundle(recipe, out);
  else {
    const text = format === 'agents-md' ? renderSkill(recipe, true) :
      JSON.stringify(format === 'brief' ? { ...recipe.brief, segments:recipe.segments,
        ...(recipe.parameters.some(destinationSlot) && {parameters:recipe.parameters.filter(destinationSlot),runtimePolicy:recipe.runtimePolicy}),
        ...(recipe.visualSummary && {visualSummary:recipe.visualSummary,visualEvidence:recipe.visualEvidence,warnings:recipe.warnings}),
        frameTimes:recipe.visualEvidence.filter(f=>!f.sourceRef).map(f=>f.timestampSec), requestCount:requestCount(recipe) } : recipe, null, 2) + '\n';
    if (!out) process.stdout.write(text);
    else {
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, text, { flag: 'wx' });
    }
  }
  if (out) {
    const v = recipe.visualSummary;
    const detail = v ? recipe.steps.length + ' source passages and ' + v.analyzed + '/' + v.total +
      ' image readings' : recipe.steps.length + ' steps';
    console.error('Wrote ' + detail + ' to ' + out);
  }
  if (repairDir) {
    const { saveRepair } = await import('../src/practice-export.mjs');
    try {
      const { before, action, originalId, practice } = await saveRepair(recipe, repairDir);
      console.error('Saved revised source practice: ' + JSON.stringify({ originalId, before, action, practice, dir: repairDir }));
    } catch (error) {
      if (process.exitCode !== 2) throw error;
      console.error('video2skill: ' + error.message);
    }
  }
}
main(process.argv.slice(2)).catch(error => { console.error('video2skill: ' + error.message); process.exitCode = 1; });
