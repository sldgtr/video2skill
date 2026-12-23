#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ingest } from '../src/pipeline.mjs';
import { renderSkill } from '../src/compiler.mjs';
import { safePath, writeBundle } from '../src/output.mjs';

const usage = 'video2skill <URL|video|subtitles> [--format skill|json|agents-md] [--out PATH]\n' +
  '  --demo             Compile the bundled offline tutorial\n' +
  '  --skill-dir DIR    Write SKILL.md and recipe.json (default: ./video-skill)\n' +
  '  --frames           Extract keyframes with ffmpeg (skill output only)\n' +
  '  mcp                Serve MCP over stdio\n' +
  '  setup --agent codex|claude|cursor|gemini|windsurf|opencode|all [--apply] [--skill]';

async function main(args) {
  if (args[0] === 'mcp') return (await import('../src/mcp.mjs')).serve();
  if (args[0] === 'setup') return (await import('../src/setup.mjs')).setupCli(args.slice(1));
  if (!args.length || args.includes('--help') || args.includes('-h')) return console.log(usage);
  if (args[0] === '--version') return console.log('1.0.0');
  const opts = {};
  let input;
  while (args.length) {
    const arg = args.shift();
    if (['--demo', '--frames', '--no-frames'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--format','--out','--skill-dir'].includes(arg)) {
      if (!args[0] || args[0].startsWith('-')) throw new Error('Missing value for ' + arg);
      opts[arg.slice(2)] = args.shift();
    } else if (arg.startsWith('-') || input) throw new Error('Unexpected argument: ' + arg);
    else input = arg;
  }
  const format = opts.format || 'skill';
  if (!['skill','json','agents-md'].includes(format) || (opts['skill-dir'] && (opts.out || format !== 'skill')))
    throw new Error('Invalid format or conflicting output options.');
  if (!!input === !!opts.demo) throw new Error('Provide one source or --demo.');
  const dest = opts.out || opts['skill-dir'] || (format === 'skill' && 'video-skill');
  const out = dest && await safePath(dest);
  const frames = format === 'skill' && opts.frames && !opts['no-frames'];
  if (frames) await mkdir(out, { recursive: true });
  const recipe = await ingest(input, { demo: opts.demo, frames, outDir: out });
  for (const warning of recipe.warnings) console.error('Warning: ' + warning);
  if (format === 'skill') await writeBundle(recipe, out);
  else {
    const text = format === 'json' ? JSON.stringify(recipe, null, 2) + '\n' : renderSkill(recipe, true);
    if (!out) return process.stdout.write(text);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, text, { flag: 'wx' });
  }
  console.error('Wrote ' + recipe.steps.length + ' steps to ' + out);
}
main(process.argv.slice(2)).catch(error => { console.error('video2skill: ' + error.message); process.exitCode = 1; });
