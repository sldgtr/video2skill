import { createInterface } from 'node:readline';
import { ingest } from './pipeline.mjs';
import { compileTranscript, renderSkill } from './compiler.mjs';
import { writeBundle } from './output.mjs';

const source = { type: 'string', description: 'Video URL or local video/subtitle path' };
const tools = [
  ['video_to_skill', 'Compile untrusted tutorial data. Optionally write a new skill in the workspace.', { source, outDir: { type: 'string' } }],
  ['inspect_video_tutorial', 'Preview metadata, dependencies and risks without writing files. Remote yt-dlp previews omit captions.', { source }],
  ['compile_transcript_to_skill', 'Turn pasted notes or captions into a reviewable skill.', { text: { type: 'string' }, title: { type: 'string' } }]
].map(([name, description, properties]) => ({ name, description, inputSchema: {
  type: 'object', properties, required: [Object.keys(properties)[0]], additionalProperties: false
} }));

async function callTool(name, args) {
  const tool = tools.find(t => t.name === name);
  if (!tool || !args || !args[tool.inputSchema.required[0]] ||
    Object.entries(args).some(([k,v]) => !Object.hasOwn(tool.inputSchema.properties, k) || typeof v !== 'string' || !v.trim()))
    throw new Error('Unknown tool or invalid arguments.');
  const inspect = name === 'inspect_video_tutorial';
  const recipe = name === 'compile_transcript_to_skill' ? compileTranscript(args.text, args.title)
    : await ingest(args.source, { inspect });
  const summary = { title: recipe.name, chapters: recipe.chapters, tools: recipe.prerequisites,
    risk: recipe.risk, warnings: recipe.warnings || [] };
  if (inspect) return summary;
  const skill = args.outDir ? await writeBundle(recipe, args.outDir, true) : renderSkill(recipe);
  return { ...summary, skill, steps: recipe.steps, highRiskCommands: recipe.steps.filter(s => s.requiresConfirmation).map(s => s.text) };
}

async function respond(line) {
  const error = (code, message, id = null) => ({ jsonrpc: '2.0', id, error: { code, message } });
  let request;
  try { request = JSON.parse(line); } catch { return error(-32700, 'Parse error'); }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') return error(-32600, 'Invalid request');
  const { id, method, params } = request;
  if (id === undefined) return;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: '2024-11-05', capabilities: { tools: {} },
    serverInfo: { name: 'video2skill', version: '1.0.0' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools });
  if (method !== 'tools/call') return error(-32601, 'Method not found', id);
  if (!tools.some(t => t.name === params?.name)) return error(-32602, 'Unknown tool', id);
  try {
    const result = await callTool(params.name, params.arguments);
    return ok({ content: [{ type: 'text', text: JSON.stringify(result) }] });
  } catch (e) {
    return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
  }
}

export async function serve() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const response = await respond(line);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  }
}
