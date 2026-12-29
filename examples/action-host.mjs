// Run with Node in your own terminal. This example has no network or
// messaging client. Its only possible side effect is an in-memory counter.
import { createInterface } from 'node:readline/promises';
import { compileTranscript, createRecipeActionRuntime } from '../src/index.mjs';

const recipe = compileTranscript('Send the report.');
const registration = {actionId:'demo:report',slot:recipe.parameters[0].name,operation:'send'};
const live = Object.freeze({
  kind:'tutorial', operation:'send', slot:registration.slot, simulation:true,
  accountId:'sample-account', sessionId:'local-test', bindingId:'revision-1',
  conversationId:'sample-thread', destinationId:'room-37', destinationName:'Demo room',
  authorized:true, member:true, payload:'Weekly report for review.'
});
let commits = 0;
const adapter = {
  resolve(id) {
    return id === registration.actionId && !commits ? live : null;
  },
  commitIfCurrent(snapshot) {
    // This comparison and count are synchronous. A real implementation
    // must provide the equivalent check at its own commit boundary.
    if (commits || snapshot.expiresAt <= Date.now() || snapshot.actionId !== registration.actionId ||
        !Object.entries(live).every(([key,value])=>snapshot[key] === value)) return false;
    commits++;
    return true;
  }
};
const runtime = createRecipeActionRuntime({recipe,registrations:[registration],adapter});
const {tools} = runtime;
const prepared = await tools.prepare_action({actionId:registration.actionId});
if (prepared.status !== 'pending') throw new Error('Unexpected demo state');
const {requestId} = prepared;
const review = await runtime.inspect(requestId);
if (review.status !== 'pending') throw new Error('Review unavailable');
console.log('SIMULATION ONLY. No network activity.');
console.log(JSON.stringify(review,null,2));
let allow = false;
// Operator input is separate from the agent protocol. Never accept a piped
// answer, a tool argument or a value extracted from the tutorial as approval.
if (process.stdin.isTTY && process.stdout.isTTY) {
  const terminal = createInterface({input:process.stdin,output:process.stdout});
  try {
    allow = (await terminal.question('Type the destination ID to simulate approval. Enter cancels. ')) ===
      review.preview.destinationId;
  } finally { terminal.close(); }
}
if (allow) await runtime.approve(requestId);
else await runtime.revoke(requestId);
const result = await tools.consume_authorization({requestId});
console.log(JSON.stringify({simulation:true,status:result.status,commits}));
