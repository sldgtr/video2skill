import { createActionRuntime } from './action-runtime.mjs';
import { verifyRecipe } from './verify.mjs';
import { types } from 'node:util';

function ownValue(record,key) {
  if (!record || typeof record !== 'object' || types.isProxy(record)) return;
  return Object.getOwnPropertyDescriptor(record,key)?.value;
}

// A host registers opaque action IDs for a verified tutorial. Neither
// parameter names nor historical room labels are live routing instructions.
// Take a one-way snapshot of the permitted mappings. The caller never gets
// to replace a live binding with fields from a recipe or a model response.
export function createRecipeActionRuntime({recipe, registrations, adapter, now, ttlMs, capacity, adapterTimeoutMs} = {}) {
  if (!verifyRecipe(recipe).ok) throw new Error('Verify the tutorial before registering actions.');
  const available = new Set(), disputed = new Set();
  const rows = [recipe.steps,recipe.hostReview];
  if (recipe.workflow) for (const key of ['steps','requirements','checks','gaps']) rows.push(recipe.workflow[key]);
  for (const list of rows) for (const row of list || []) {
    const gate = row.confirmationGate;
    if (!gate) continue;
    if (gate.status === 'ambiguous' || gate.status === 'changed') disputed.add(gate.parameter);
    else available.add(gate.parameter);
  }
  const registered = new Map();
  if (!Array.isArray(registrations) || registrations.length > 4096)
    throw new Error('Provide a bounded list of trusted action registrations.');
  for (const entry of registrations) {
    const actionId=ownValue(entry,'actionId'), slot=ownValue(entry,'slot'), operation=ownValue(entry,'operation');
    if (typeof actionId !== 'string' || Reflect.ownKeys(entry).length !== 3 ||
        !actionId.trim() || actionId !== actionId.trim() || actionId.length > 256 ||
        !['send','upload','publish','webhook','reply'].includes(operation) ||
        registered.has(actionId) || !available.has(slot) || disputed.has(slot))
      throw new Error('Unknown, duplicate or ambiguous tutorial action. Review the source and register a fresh action.');
    registered.set(actionId,{slot,operation});
    available.delete(slot);
  }
  const resolver = adapter?.resolve, commit = adapter?.commitIfCurrent;
  const connected = () => typeof resolver === 'function' && typeof commit === 'function' &&
    adapter.resolve === resolver && adapter.commitIfCurrent === commit;
  const bound = {
    async resolve(actionId, options) {
      const entry = registered.get(actionId);
      if (!entry || !connected()) return;
      const live = await resolver.call(adapter,actionId,options);
      if (!connected() || ownValue(live,'kind') !== 'tutorial' || ownValue(live,'slot') !== entry.slot ||
          ownValue(live,'operation') !== entry.operation) return;
      return live;
    },
    commitIfCurrent(snapshot, options) {
      const entry = registered.get(snapshot.actionId);
      if (!connected() || snapshot.kind !== 'tutorial' || entry?.slot !== snapshot.slot ||
          entry?.operation !== snapshot.operation) return false;
      return commit.call(adapter,snapshot,options);
    }
  };
  return createActionRuntime({adapter:connected() ? bound : undefined,now,ttlMs,capacity,adapterTimeoutMs});
}
