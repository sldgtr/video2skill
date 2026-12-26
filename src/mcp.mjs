import { createInterface } from 'node:readline';
import { runSource } from './run.mjs';
import { ingest } from './pipeline.mjs';
import { compileTranscript, renderSkill } from './compiler.mjs';
import { writeBundle, safePath } from './output.mjs';

const source = { type: 'string', description: 'Video URL, article URL (article=true), local video, subtitle, Markdown, HTML or text file' };
const review = {
  article: { type: 'boolean', description: 'Treat input as an article. Required for web articles.' },
  focus: { type: 'string', enum: ['focused', 'balanced', 'full'] },
  budget: { type: 'integer', minimum: 100, maximum: 100000 },
  briefOnly: { type: 'boolean', description: 'Return only compact local evidence for the host agent. No extra model call.' },
  useModel: { type: 'boolean', description: 'Ask the server-configured model only with user approval. May transmit data and incur fees.' },
  goal: { type: 'string', description: 'Optional extraction goal when useModel is true.' }
};
const tools = [
  ['video_to_skill', 'Compile untrusted tutorial data. Optionally write a new skill in the workspace.', { source,
    outDir: { type: 'string' }, ...review,
    transcribe: { type: 'boolean', description: 'Use server-configured local speech model if captions are absent.' },
    vision: { type: 'boolean', description: 'Include video images. Requires separate server permission and useModel.' }
  }],
  ['inspect_video_tutorial', 'Preview metadata, dependencies and risks without writing files. Remote video previews omit captions.', { source, article: review.article }],
  ['compile_transcript_to_skill', 'Turn pasted notes, articles or captions into a reviewable skill.',
    { text: { type: 'string' }, title: { type: 'string' }, ...review }]
].map(([name, description, properties]) => ({ name, description, inputSchema: {
  type: 'object', properties, required: [Object.keys(properties)[0]], additionalProperties: false
} }));

function invalid(spec, value) {
  if (spec.type === 'integer') return !Number.isInteger(value) || value < spec.minimum || value > spec.maximum;
  return typeof value !== spec.type || (spec.type === 'string' && !value.trim()) || (spec.enum && !spec.enum.includes(value));
}

async function callTool(name, args) {
  const tool = tools.find(t => t.name === name);
  const props = tool?.inputSchema.properties;
  if (!tool || !args || !Object.hasOwn(args, tool.inputSchema.required[0]) ||
    Object.entries(args).some(([k,v]) => !Object.hasOwn(props,k) || invalid(props[k], v)))
    throw new Error('Unknown tool or invalid arguments.');
  if (args.source && !/^https?:\/\//i.test(args.source)) {
    if (/^file:|^[\\/]{2}/i.test(args.source) || args.source !== args.source.trim() || /^['"]/.test(args.source))
      throw new Error('Provide a plain workspace file path.');
    await safePath(args.source, true);
  }
  const inspect = name === 'inspect_video_tutorial';
  if ((args.briefOnly && (args.outDir || args.useModel)) || ((args.vision || args.goal) && !args.useModel))
    throw new Error('Use briefOnly without output or inference. Vision and goal require useModel.');
  if (args.vision && process.env.VIDEO2SKILL_ALLOW_VISION !== '1')
    throw new Error('The server has not enabled VIDEO2SKILL_ALLOW_VISION.');
  if (args.useModel && !process.env.VIDEO2SKILL_PROVIDER)
    throw new Error('Set VIDEO2SKILL_PROVIDER on the MCP server or use briefOnly for local extraction.');
  if (args.transcribe && !process.env.VIDEO2SKILL_WHISPER)
    throw new Error('Install a local model and set VIDEO2SKILL_WHISPER on the MCP server.');
  const enhanced = args.briefOnly || args.article || args.focus || args.budget || args.useModel || args.transcribe;
  let recipe;
  if (inspect) recipe = await ingest(args.source, { workspaceOnly: true, inspect, article: args.article });
  else if (enhanced) {
    // Caller-provided URLs/keys/model locations are deliberately not accepted as MCP arguments.
    recipe = await runSource(args.source, {
      workspaceOnly: true, text: args.text, title: args.title, article: args.article, budget: args.budget, focus: args.focus,
      transcribe: args.transcribe ? process.env.VIDEO2SKILL_WHISPER : undefined,
      frameCount: args.vision ? 3 : 0, goal: args.goal,
      provider: args.useModel ? process.env.VIDEO2SKILL_PROVIDER : undefined,
      model: process.env.VIDEO2SKILL_MODEL, baseUrl: process.env.VIDEO2SKILL_BASE_URL
    });
  } else recipe = args.text ? compileTranscript(args.text, args.title) : await ingest(args.source, {workspaceOnly:true});
  if (args.briefOnly) return { risk: recipe.risk, brief: recipe.brief, warnings: recipe.warnings };
  const summary = { title: recipe.name, chapters: recipe.chapters, tools: recipe.prerequisites,
    risk: recipe.risk, warnings: recipe.warnings || [] };
  if (inspect) return summary;
  const skill = args.outDir ? await writeBundle(recipe, args.outDir, true) : renderSkill(recipe);
  return { ...summary, skill, steps: recipe.steps, workflow: recipe.workflow, visualEvidence: recipe.visualEvidence,
    highRiskCommands: recipe.steps.filter(s => s.requiresConfirmation).map(s => s.text) };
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
