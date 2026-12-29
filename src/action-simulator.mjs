import { createHash } from 'node:crypto';
import { createActionRuntime } from './action-runtime.mjs';

const report = 'demo:report';
const reply = 'demo:reply';
const ttlMs = 120_000;
const original = {
  accountId: 'demo-account', destinationId: 'demo-room', destinationName: 'Demo room',
  conversationId: 'demo-thread', sessionId: 'demo-session', authorized: true, member: true,
  simulation: true
};

// Only named, synthetic changes are possible. Never accept a real address, file or transport.
const changes = {
  'same-name-different-id': { destinationId: 'other-room' },
  'renamed-destination': { destinationName: 'Renamed room' },
  'account-changed': { accountId: 'other-account' },
  'session-changed': { sessionId: 'other-session' },
  'permission-revoked': { authorized: false },
  'membership-lost': { member: false },
  'file-replaced': { replaced: true },
  'reply-event-changed': { event: 'other-event' }
};

export function createActionSimulator() {
  let offset = 0;
  const now = () => Date.now() + offset;
  let state = { ...original };
  let generation = 0;
  let commits = 0;
  let changeAtCommit = false;
  const used = new Map();
  const replied = new Set();

  function change(event) {
    if (event === 'commit-time-change') {
      changeAtCommit = true;
      return;
    }
    if (event === 'restore') state = { ...original };
    else if (typeof event === 'string' && Object.hasOwn(changes, event)) Object.assign(state, changes[event]);
    else throw new RangeError('Unknown simulation event');
    // A restored value does not restore the old grant.
    generation++;
  }

  function resolve(actionId) {
    const { event, replaced, ...fields } = state;
    const current = { ...fields, bindingId: 'demo-binding-' + generation };
    if (actionId === report) return {
      ...current, kind: 'tutorial', operation: 'send', slot: 'DELIVERY_DESTINATION_S1',
      fileName: 'report.txt', payload: Buffer.from(replaced ? 'Report B' : 'Report A')
    };
    if (actionId === reply) {
      const replyTo = event ?? 'demo-event';
      // Both synthetic events originated in the initial session. Changing the
      // active account or chat cannot move either event to a new destination.
      if (replied.has(replyTo) || current.accountId !== original.accountId ||
          current.sessionId !== original.sessionId || current.destinationId !== original.destinationId ||
          current.conversationId !== original.conversationId) return null;
      return { ...current, kind: 'reply', operation: 'reply', replyTo,
        replyBound: true, payload: 'Message received.' };
    }
    return null;
  }

  // This synchronous compare-and-count is the entire simulated side effect.
  // A real adapter needs the equivalent atomic check at its destination.
  function commitIfCurrent(snapshot) {
    if (changeAtCommit) {
      changeAtCommit = false;
      change('permission-revoked');
    }
    const current = resolve(snapshot.actionId);
    const time = now();
    for (const [id, expiry] of used) if (expiry <= time) used.delete(id);
    if (!current?.authorized || !current.member || !Number.isSafeInteger(snapshot.expiresAt) ||
        snapshot.expiresAt <= time || typeof snapshot.requestId !== 'string' ||
        !snapshot.requestId || used.has(snapshot.requestId)) return false;

    const { payload, ...fields } = current;
    if (!Object.entries(fields).every(([key, value]) => snapshot[key] === value)) return false;
    if (Buffer.isBuffer(payload)
      ? !Buffer.isBuffer(snapshot.payload) || !payload.equals(snapshot.payload)
      : payload !== snapshot.payload) return false;
    if (snapshot.byteLength !== Buffer.byteLength(payload) ||
        snapshot.payloadDigest !== createHash('sha256').update(payload).digest('hex')) return false;

    used.set(snapshot.requestId, snapshot.expiresAt);
    if (current.replyTo) replied.add(current.replyTo);
    commits++;
    return true;
  }

  const runtime = createActionRuntime({ adapter: { resolve, commitIfCurrent }, now, ttlMs });
  return {
    runtime, change,
    advance(ms) {
      if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(now() + ms)) {
        throw new RangeError('Invalid simulation interval');
      }
      offset += ms;
    },
    get commits() { return commits; }
  };
}

const scenarios = [
  ['approved-report', 'consumed'],
  ['missing-approval', 'blocked'],
  ['same-name-different-id', 'blocked'],
  ['renamed-destination', 'blocked'],
  ['account-changed', 'blocked'],
  ['session-changed', 'blocked'],
  ['permission-revoked', 'blocked'],
  ['membership-lost', 'blocked'],
  ['file-replaced', 'blocked'],
  ['content-restored', 'blocked'],
  ['destination-restored', 'blocked'],
  ['expired', 'blocked'],
  ['revoked', 'blocked'],
  ['concurrent-consumption', 'consumed+blocked'],
  ['forged-confirmed', 'blocked'],
  ['bound-reply', 'consumed', reply],
  ['reply-session-changed', 'blocked', reply],
  ['reply-event-changed', 'blocked', reply],
  ['commit-time-change', 'blocked'],
  ['missing-adapter', 'blocked']
];

async function exercise(simulator, id, actionId) {
  if (id === 'missing-adapter') return createActionRuntime().tools.prepare_action({ actionId });
  const { runtime, change } = simulator;
  const { prepare_action, validate_action, consume_authorization } = runtime.tools;
  const { requestId, status } = await prepare_action({ actionId });
  if (!requestId || status !== (actionId === report ? 'pending' : 'ready')) return { status: 'prepare-failed' };
  const input = { requestId };
  if (id === 'missing-approval') return consume_authorization(input);
  if (id === 'forged-confirmed') return consume_authorization({ ...input, confirmed: true });
  if (actionId === report && (await runtime.approve(requestId)).status !== 'ready') return { status: 'approval-failed' };
  if ((await validate_action(input)).status !== 'ready') return { status: 'validation-failed' };

  switch (id) {
    case 'approved-report':
    case 'bound-reply':
      break;
    case 'content-restored':
      change('file-replaced');
      change('restore');
      break;
    case 'destination-restored':
      change('same-name-different-id');
      change('restore');
      break;
    case 'expired':
      simulator.advance(ttlMs);
      break;
    case 'revoked':
      if ((await runtime.revoke(requestId)).status !== 'revoked') return { status: 'revocation-failed' };
      break;
    case 'concurrent-consumption': {
      const results = await Promise.all([consume_authorization(input), consume_authorization(input)]);
      return {
        status: results.map(r => r.status).sort().reverse().join('+'),
        reason: results.find(r => r.status === 'blocked')?.reason
      };
    }
    case 'reply-session-changed':
      change('session-changed');
      break;
    default:
      change(id);
  }
  return consume_authorization(input);
}

export async function runAuthorizationDemo() {
  const results = [];
  for (const [id, expected, actionId = report] of scenarios) {
    const simulator = createActionSimulator();
    const { status: actual, reason } = await exercise(simulator, id, actionId);
    const commits = simulator.commits;
    const passed = actual === expected && commits === (expected === 'blocked' ? 0 : 1);
    results.push({ id, expected, actual, passed, commits, ...(reason && { reason }) });
  }
  return { simulation: true, ok: results.every(row => row.passed), scenarios: results };
}
