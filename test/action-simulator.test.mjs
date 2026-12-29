import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionSimulator, runAuthorizationDemo } from '../src/action-simulator.mjs';

const report = { actionId: 'demo:report' };
const reply = { actionId: 'demo:reply' };

test('authorization rehearsal is repeatable, isolated and reports only outcomes', async () => {
  const result = await runAuthorizationDemo();
  assert.equal(result.simulation, true);
  const allowed = new Set(['approved-report', 'bound-reply', 'concurrent-consumption']);
  const denied = [
    'missing-approval', 'same-name-different-id', 'renamed-destination', 'account-changed',
    'session-changed', 'permission-revoked', 'membership-lost', 'file-replaced',
    'content-restored', 'destination-restored', 'expired', 'revoked', 'forged-confirmed',
    'reply-session-changed', 'reply-event-changed', 'commit-time-change', 'missing-adapter'
  ];
  assert.equal(result.scenarios.length, allowed.size + denied.length);
  assert.deepEqual(new Set(result.scenarios.map(r => r.id)), new Set([...allowed, ...denied]));
  for (const row of result.scenarios) {
    const expected = row.id === 'concurrent-consumption' ? 'consumed+blocked'
      : allowed.has(row.id) ? 'consumed' : 'blocked';
    assert.equal(row.actual, expected, row.id);
    assert.equal(row.commits, allowed.has(row.id) ? 1 : 0, row.id);
    assert.equal(row.passed, true, row.id);
    assert.ok(Object.keys(row).every(k => ['id', 'expected', 'actual', 'passed', 'commits', 'reason'].includes(k)));
  }
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /demo-|Report A|Message received|report\.txt|[0-9a-f]{64}/i);
  assert.deepEqual(await runAuthorizationDemo(), result);
});

test('fixed report always needs host approval and the inspected bytes are a copy', async () => {
  const sim = createActionSimulator();
  const { tools, inspect, approve } = sim.runtime;
  assert.equal((await tools.prepare_action({ actionId: 'demo:unknown' })).status, 'blocked');
  const { requestId, status, preview } = await tools.prepare_action(report);
  assert.equal(status, 'pending');
  assert.equal(preview.slot, 'DELIVERY_DESTINATION_S1');
  const { payload } = await inspect(requestId);
  assert.ok(Buffer.isBuffer(payload));
  payload.fill(0);
  assert.equal((await approve(requestId)).status, 'ready');
  assert.equal((await tools.consume_authorization({ requestId })).status, 'consumed');
  assert.equal(sim.commits, 1);
});

test('a restored fixture needs a fresh request even before approval', async () => {
  const sim = createActionSimulator();
  const { tools, approve } = sim.runtime;
  const original = await tools.prepare_action(report);
  sim.change('permission-revoked');
  assert.equal((await tools.prepare_action(report)).status, 'blocked');
  sim.change('restore');
  assert.equal((await approve(original.requestId)).status, 'blocked');
  const { requestId } = await tools.prepare_action(report);
  assert.equal((await approve(requestId)).status, 'ready');
  assert.equal((await tools.consume_authorization({ requestId })).status, 'consumed');
  assert.equal(sim.commits, 1);
});

test('a final permission change prevents a commit and a retry', async () => {
  const sim = createActionSimulator();
  const { tools } = sim.runtime;
  const { requestId, status } = await tools.prepare_action(reply);
  assert.equal(status, 'ready');
  sim.change('commit-time-change');
  assert.equal((await tools.validate_action({ requestId })).status, 'ready');
  assert.equal((await tools.consume_authorization({ requestId })).status, 'blocked');
  sim.change('restore');
  assert.equal((await tools.consume_authorization({ requestId })).status, 'blocked');
  assert.equal(sim.commits, 0);
});

test('fixture controls accept only fixed events and cannot rewind expiration', () => {
  const sim = createActionSimulator();
  for (const input of ['__proto__', 'constructor', { payload: 'new content' }, null]) {
    assert.throws(() => sim.change(input), RangeError);
  }
  for (const input of [-1, Infinity, NaN, Number.MAX_SAFE_INTEGER, '0']) {
    assert.throws(() => sim.advance(input), RangeError);
  }
});

test('a committed reply cannot be replayed after the request expires', async () => {
  const sim = createActionSimulator();
  const { tools } = sim.runtime;
  const { requestId } = await tools.prepare_action(reply);
  assert.equal((await tools.consume_authorization({ requestId })).status, 'consumed');
  sim.advance(120_001);
  assert.equal((await tools.prepare_action(reply)).status, 'blocked');
  sim.change('reply-event-changed');
  assert.equal((await tools.prepare_action(reply)).status, 'ready');
  assert.equal(sim.commits, 1);
});

test('switching accounts or chats cannot rebind the original event to a fresh request', async () => {
  for (const event of ['account-changed', 'session-changed', 'same-name-different-id']) {
    const sim = createActionSimulator();
    sim.change(event);
    assert.equal((await sim.runtime.tools.prepare_action(reply)).status, 'blocked');
    assert.equal(sim.commits, 0);
  }
});
