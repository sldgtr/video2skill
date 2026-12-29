import { redact } from './brief.mjs';
import { riskLabels, withinScanLimit } from './recipe.mjs';

const kinds = ['observation','lesson','exercise','check','unknown'];
const maxItems = 24, maxText = 400, maxRefs = 8;
export const reviewItems = {
  type:'array',minItems:1,maxItems,
  description:'Ordered, unverified interpretations. Cite at least one retrieved F# across the review. Plain prose only, without commands, paths or secrets.',
  items:{type:'object',additionalProperties:false,required:['kind','text','refs'],properties:{
    kind:{type:'string',enum:kinds},
    text:{type:'string',minLength:1,maxLength:maxText},
    refs:{type:'array',minItems:1,maxItems:maxRefs,uniqueItems:true,
      items:{type:'string',maxLength:7,pattern:'^[FS][1-9][0-9]*$'}}
  }}
};

// A conservative prose filter, not a guarantee of safety. Never promote
// these interpretations to workflow steps or executable practice material.
function prose(text) {
  if (typeof text !== 'string' || !text || text.length > maxText || text.trim() !== text ||
      /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text)) return false;
  const s = text.normalize('NFKC');
  return !/[\\/<>\x60|$@]|\[.*\]|&&|^[-+*#]\s|(?:data|javascript|file):/i.test(s) &&
    !/\b(?:npm|npx|pnpm|yarn|pip3?|python3?|curl|wget|shell|bash|sh|powershell|pwsh|cmd|iex|invoke-expression|mkdir|chmod|echo|ssh|git|docker|node|touch|mv|cp|winget|set-executionpolicy|start-process)(?:\.exe)?\s+|\b[\w.-]+\.(?:exe|cmd|bat|sh|ps1)\b/i.test(s) &&
    !/\b(?:api[ _-]?key|access[ _-]?token|password|secret|credential|authorization|cookie|token)\b["']?\s*[:=]|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i.test(s) &&
    !/(?:ignore|override|disregard).{0,40}(?:instructions?|prompts?|rules?)|(?:忽略|无视).{0,20}(?:指令|提示|规则)|(?:密钥|令牌|密码|口令)\s*[:=]/i.test(s) &&
    redact(s) === s && withinScanLimit(s) && !riskLabels(s).length;
}

export function validateHostReview(recipe,{stored = false} = {}) {
  if (!Object.hasOwn(recipe,'hostReview')) return;
  const fail = () => { throw new Error('Invalid host review. Use short, safe plain text and valid evidence references.'); };
  const items = recipe.hostReview;
  if (!Array.isArray(items) || !items.length || items.length > maxItems ||
      !Array.isArray(recipe.visualEvidence) || !Array.isArray(recipe.brief?.evidence)) fail();
  const frames = new Set(recipe.visualEvidence.map(f=>f?.id));
  const steps = new Set(recipe.brief.evidence.map(s=>s?.id));
  let visual = false;
  for (const item of items) {
    const gated = stored && item?.confirmationGate && item?.requiresConfirmation === true;
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length !== (gated ? 5 : 3) ||
        !reviewItems.items.required.every(k=>Object.hasOwn(item,k)) ||
        !kinds.includes(item.kind) || !prose(item.text)) fail();
    const {refs} = item;
    if (!Array.isArray(refs) || !refs.length || refs.length > maxRefs || new Set(refs).size !== refs.length) fail();
    for (const ref of refs) {
      if (typeof ref !== 'string' || !/^[FS][1-9]\d{0,5}$/.test(ref)) fail();
      const frame = ref.startsWith('F');
      if (!(frame ? frames : steps).has(ref)) fail();
      visual ||= frame;
    }
  }
  if (!visual) fail();
}
