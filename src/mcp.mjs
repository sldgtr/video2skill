import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createLearningTools, learnInput, resultInput, imageInput, saveInput, intervals, frameLimit } from './learn-tools.mjs';
import { runSource } from './run.mjs';
import { ingest } from './pipeline.mjs';
import { compileTranscript, renderSkill } from './compiler.mjs';
import { writeBundle, safePath } from './output.mjs';
import { destinationSlot } from './destination.mjs';
import { createActionRuntime } from './action-runtime.mjs';

const source = { type: 'string', description: 'Video URL, article URL (article=true), local video, subtitle, Markdown, HTML or text file' };
const review = {
  article: { type: 'boolean', description: 'Treat input as an article. Required for web articles.' },
  focus: { type: 'string', enum: ['focused', 'balanced', 'full'] },
  budget: { type: 'integer', minimum: 100, maximum: 100000 },
  segmentSeconds:intervals, maxRequests:{type:'integer',minimum:1,maximum:292},
  briefOnly: { type: 'boolean', description: 'Return only compact local evidence for the host agent. No extra model call.' },
  useModel: { type: 'boolean', description: 'Ask the server-configured model only with user approval. May transmit data and incur fees.' },
  goal: { type: 'string', description: 'Optional extraction goal when useModel is true.' }
};
const learning = createLearningTools();
const requestId = {type:'string',maxLength:64,description:'Opaque request ID from prepare_action on this trusted host session.'};
const tools = [
  ['prepare_action', 'Preview an action registered by the host. Display names, a recording and a preview cannot authorize a delivery. Blocks without a connected executor.',
    {actionId:{type:'string',maxLength:256,description:'ID assigned by the trusted host. Never a destination, URL, path or approval.'}}],
  ['validate_action', 'Recheck the current account, session, stable target, content and permission. A ready result is a snapshot only. Does not commit.',{requestId}],
  ['consume_authorization', 'Recheck and commit a registered action once through the trusted adapter. May cause an external effect. Never use to preview or retry an uncertain result.',{requestId}],
  ['learn_tutorial', 'Learn a workflow from a tutorial in one request. For pasted content set kind=text. Returns cited steps, an offline practice report if requested, or a ticket. No paid model fallback.', learnInput],
  ['learn_result', 'Collect a pending tutorial or read its next chapter using the ticket from learn_tutorial.', resultInput],
  ['learn_images', 'Read a page of actual images from a ready shareImages ticket. Images may reach your assistant provider. Follow imageAccess and nextPage separately from text chapters.', imageInput],
  ['save_visual_skill', 'Only on explicit user request, save a new workspace bundle with separate unverified notes citing images retrieved via learn_images on this ticket. No images are written.', saveInput, ['ticket','outDir','items']],
  ['video_to_skill', 'Compile untrusted tutorial data. Optionally write a new skill in the workspace.', { source,
    outDir: { type: 'string' }, ...review,
    transcribe: { type: 'boolean', description: 'Use server-configured local speech model if captions are absent.' },
    autoFrames:{type:'boolean',description:'Use dynamic scene detection with vision. Review model request counts first.'}, maxFrames:frameLimit,
    vision: { type: 'boolean', description: 'Include video images. Requires separate server permission and useModel.' }
  }],
  ['inspect_video_tutorial', 'Preview metadata, dependencies and risks without writing files. Remote video previews omit captions.', { source, article: review.article }],
  ['compile_transcript_to_skill', 'Turn pasted notes, articles or captions into a reviewable skill.',
    { text: { type: 'string' }, title: { type: 'string' }, ...review }]
].map(([name, description, properties, required = [Object.keys(properties)[0]]]) => ({ name, description, inputSchema: {
  type: 'object', properties, required, additionalProperties: false
} }));

function invalid(spec, value) {
  if (spec.type === 'array') return !Array.isArray(value) || value.length < spec.minItems ||
    value.length > spec.maxItems || (spec.uniqueItems && new Set(value).size !== value.length) ||
    value.some(item=>invalid(spec.items,item));
  if (spec.type === 'object') return !value || typeof value !== 'object' || Array.isArray(value) ||
    spec.required.some(k=>!Object.hasOwn(value,k)) ||
    Object.keys(value).some(k=>!Object.hasOwn(spec.properties,k) || invalid(spec.properties[k],value[k]));
  if (spec.type === 'integer') return !Number.isInteger(value) || value < spec.minimum || value > spec.maximum;
  return typeof value !== spec.type || (spec.type === 'string' && (!value.trim() || value.length > spec.maxLength ||
    (spec.pattern && !new RegExp(spec.pattern).test(value)))) || (spec.enum && !spec.enum.includes(value));
}

async function callTool(name, args, actions) {
  const tool = tools.find(t => t.name === name);
  const props = tool?.inputSchema.properties;
  if (!tool || !args || typeof args !== 'object' || tool.inputSchema.required.some(k=>!Object.hasOwn(args,k)))
    throw new Error('Missing required tool argument.');
  for (const [key,value] of Object.entries(args)) {
    // Only reflect keys and bounds from our schema. Never echo input values.
    if (!Object.hasOwn(props,key)) throw new Error('Unsupported argument. Use only the published tool parameters.');
    const spec = props[key];
    if (!invalid(spec,value)) continue;
    const expected = spec.enum ? spec.enum.join(', ') : spec.type === 'integer'
      ? 'an integer from ' + spec.minimum + ' to ' + spec.maximum : spec.type;
    throw new Error('Invalid ' + key + '. Expected ' + expected + '.');
  }
  // Keep the operator interface outside the protocol. Do not dispatch names
  // provided by clients to arbitrary members of a runtime or adapter.
  if (name === 'prepare_action' || name === 'validate_action' || name === 'consume_authorization') {
    try { return await actions[name](args); }
    catch { return {status:'blocked',reason:'executor_unavailable'}; }
  }
  if (name === 'learn_tutorial') return learning.start(args);
  if (name === 'learn_result') return learning.get(args);
  if (name === 'learn_images') return learning.images(args);
  if (name === 'save_visual_skill') return learning.save(args);
  if ((args.autoFrames && !args.vision) || (args.maxFrames && !args.autoFrames))
    throw new Error('Enable vision with autoFrames to choose a dynamic frame limit.');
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
  const enhanced = args.segmentSeconds || args.briefOnly || args.article || args.focus || args.budget || args.useModel || args.transcribe;
  let recipe;
  if (inspect) recipe = await ingest(args.source, { workspaceOnly: true, inspect, article: args.article });
  else if (enhanced) {
    // Caller-provided URLs/keys/model locations are deliberately not accepted as MCP arguments.
    recipe = await runSource(args.source, {
      workspaceOnly: true, text: args.text, title: args.title, article: args.article, budget: args.budget, focus: args.focus,
      transcribe: args.transcribe ? process.env.VIDEO2SKILL_WHISPER : undefined,
      frameCount: args.vision ? (args.autoFrames ? 'auto' : 3) : 0, goal: args.goal,
      maxFrames:args.maxFrames, segmentSeconds:args.segmentSeconds, maxRequests:args.maxRequests,
      provider: args.useModel ? process.env.VIDEO2SKILL_PROVIDER : undefined,
      model: process.env.VIDEO2SKILL_MODEL, baseUrl: process.env.VIDEO2SKILL_BASE_URL
    });
  } else recipe = args.text ? compileTranscript(args.text, args.title) : await ingest(args.source, {workspaceOnly:true});
  const destinations = recipe.parameters.filter(destinationSlot);
  const slots = destinations.length ? {parameters:destinations,runtimePolicy:recipe.runtimePolicy} : {};
  if (args.briefOnly) return { ...slots, risk: recipe.risk, brief: recipe.brief, segments:recipe.segments, warnings: recipe.warnings };
  const summary = { title: recipe.name, chapters: recipe.chapters, tools: recipe.prerequisites,
    ...slots, risk: recipe.risk, warnings: recipe.warnings || [] };
  if (inspect) return summary;
  const skill = args.outDir ? await writeBundle(recipe, args.outDir, true) : renderSkill(recipe);
  return { ...summary, skill, steps: recipe.steps, segments:recipe.segments, workflow: recipe.workflow, visualEvidence: recipe.visualEvidence,
    highRiskCommands: recipe.steps.filter(s => s.command && s.requiresConfirmation).map(s => s.text) };
}

async function respond(line,actions) {
  const error = (code, message, id = null) => ({ jsonrpc: '2.0', id, error: { code, message } });
  let request;
  try { request = JSON.parse(line); } catch { return error(-32700, 'Parse error'); }
  if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string') return error(-32600, 'Invalid request');
  const { id, method, params } = request;
  if (id === undefined) return;
  const ok = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: '2024-11-05', capabilities: { tools: {} },
    serverInfo: { name: 'video2skill', version: '1.6.0' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools });
  if (method !== 'tools/call') return error(-32601, 'Method not found', id);
  if (!tools.some(t => t.name === params?.name)) return error(-32602, 'Unknown tool', id);
  try {
    const result = await callTool(params.name, params.arguments, actions);
    if (params.name === 'learn_images') return ok(result);
    return ok({ content: [{ type: 'text', text: JSON.stringify(result) }] });
  } catch (e) {
    return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
  }
}

// Inject only the three tool capabilities from trusted host code. Standalone
// stdio never loads adapters from arguments, configuration paths or recipes.
export async function serve({actionTools = createActionRuntime().tools} = {}) {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const response = await respond(line,actionTools);
    if (response && !process.stdout.write(JSON.stringify(response) + '\n'))
      await once(process.stdout,'drain');
  }
}
