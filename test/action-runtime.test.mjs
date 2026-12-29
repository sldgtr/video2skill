import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createActionRuntime } from '../src/action-runtime.mjs';

const base = {
  accountId: 'me', sessionId: 'session', bindingId: 'v1', conversationId: 'thread',
  destinationId: 'room', destinationName: 'Team', kind: 'delivery', operation: 'send',
  payload: 'private text 🐿', member: true, authorized: true
};
const reply = { kind: 'reply', operation: 'reply', replyBound: true, replyTo: 'event' };
const tutorial = { kind: 'tutorial', slot: 'DELIVERY_DESTINATION_S1' };

function setup(fields = {}, options = {}) {
  const calls = [];
  const host = {
    time: 0, state: { ...base, ...fields },
    read() { return this.state; },
    commit() { return true; }
  };
  const adapter = {
    resolve: id => host.read(id),
    commitIfCurrent(snapshot) {
      calls.push(snapshot);
      return host.commit(snapshot);
    }
  };
  const runtime = createActionRuntime({ adapter, now: () => host.time, ...options });
  const { prepare_action, validate_action, consume_authorization } = runtime.tools;
  return Object.assign(host, {
    adapter, calls, ...runtime,
    prepare: (actionId = 'a') => prepare_action({ actionId }),
    validate: requestId => validate_action({ requestId }),
    consume: requestId => consume_authorization({ requestId })
  });
}

function defer() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

test('public tools receive a digest, never raw content or operator capabilities', async () => {
  const h = setup({ ...tutorial, simulation: true });
  assert.deepEqual(Object.keys(h.tools), ['prepare_action', 'validate_action', 'consume_authorization']);
  const prepared = await h.prepare();
  const { requestId, preview } = prepared;
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.equal(prepared.expiresAt, 120000);
  assert.equal(prepared.status, 'pending');
  assert.equal(prepared.simulation, true);
  assert.equal(preview.payloadDigest, createHash('sha256').update(base.payload).digest('hex'));
  assert.equal(preview.byteLength, Buffer.byteLength(base.payload));
  assert.ok(!JSON.stringify(prepared).includes(base.payload));
  preview.destinationId = 'forged';
  const inspected = await h.inspect(requestId);
  assert.equal(inspected.preview.destinationId, 'room');
  assert.equal(inspected.payload, base.payload);
  assert.equal((await h.validate(requestId)).status, 'pending');
  assert.equal((await h.consume(requestId)).reason, 'approval_required');
  assert.equal(h.calls.length, 0);
  assert.equal((await h.approve(requestId)).status, 'ready');
  assert.deepEqual(await h.validate(requestId), { status: 'ready', simulation: true });
  assert.deepEqual(await h.consume(requestId), { status: 'consumed', simulation: true });
  assert.deepEqual(h.calls, [{ ...h.state, ...inspected.preview, requestId, expiresAt: 120000 }]);
  for (const action of [h.inspect, h.validate, h.approve, h.consume, h.revoke]) {
    assert.equal((await action(requestId)).status, 'blocked');
  }
});

test('reject injected authority, accessors, extra arguments and invalid input shapes', async () => {
  const h = setup(reply);
  const { requestId } = await h.prepare();
  let reads = 0;
  h.read = () => { reads++; return h.state; };
  for (const [name, call] of Object.entries(h.tools)) {
    const input = name === 'prepare_action' ? { actionId: 'a' } : { requestId };
    for (const key of ['adapter', 'live', 'payload', 'confirmed', 'authorized', 'simulation', Symbol()]) {
      assert.equal((await call({ ...input, [key]: true })).reason, 'invalid_arguments');
    }
    const getter = Object.defineProperty({}, Object.keys(input)[0], {
      enumerable: true, get() { reads++; return 'a'; }
    });
    for (const bad of [null, undefined, [], 1, Object.create(input), getter, {}]) {
      assert.equal((await call(bad)).reason, 'invalid_arguments');
    }
    assert.equal((await call(input, true)).reason, 'invalid_arguments');
  }
  for (const bad of ['', ' a', 'a\n', 'a'.repeat(257), {}, 5, 'a\u202e']) {
    assert.equal((await h.prepare(bad)).reason, 'invalid_arguments');
  }
  for (const call of [h.inspect, h.approve, h.revoke]) {
    assert.equal((await call(requestId, { confirmed: true })).reason, 'invalid_arguments');
  }
  assert.equal(reads, 0);
  assert.equal(h.calls.length, 0);
});

test('fail closed for missing integration, incomplete permissions and ambiguous fields', async () => {
  for (const adapter of [null, {}, { resolve: () => base }, { commitIfCurrent: () => true }]) {
    const tools = createActionRuntime({ adapter }).tools;
    assert.equal((await tools.prepare_action({ actionId: 'a' })).reason, 'adapter_unavailable');
  }
  for (const key of Object.keys(base)) {
    const h = setup();
    delete h.state[key];
    assert.equal((await h.prepare()).status, 'blocked', key);
  }
  for (const fields of [
    { authorized: 1 }, { member: 'yes' }, { destinationId: ' ' }, { destinationName: 'a\nb' },
    { kind: 'tutorial' }, { ...tutorial, slot: 'S1' }, { slot: 'DELIVERY_DESTINATION_S0' },
    { kind: 'other' }, { operation: 'run' }, { fileName: '' }, { bindingId: 'b'.repeat(257) },
    { payload: '' }, { payload: ' ' }, { payload: '\ud800' }, { payload: Buffer.alloc(0) },
    { payload: new Uint8Array(3) }, { payload: Buffer.alloc(8 * 1024 * 1024 + 1) },
    { operation: 'reply' }, { kind: 'reply', operation: 'reply', replyTo: 'event' },
    { destinationName: 'a\u200bb' }, { destinationId: 'https://user:pass@host' },
    { destinationId: 'https://host?access_token=secret' },
    { destinationId: 'https://example.invalid/hooks/private-path' }, {fileName:'private/file.txt'},
    { simulation: 'true' }, { live: true }, { replyBound: true }, { ...reply, replyTo: '' }
  ]) assert.equal((await setup(fields).prepare()).reason, 'invalid_snapshot');
});

test('only bound ordinary plain text replies are automatic', async () => {
  for (const operation of ['reply', 'send', 'upload', 'publish', 'webhook']) {
    for (const kind of ['delivery', 'tutorial', 'reply']) {
      const h = setup({ ...reply, ...(kind === 'tutorial' ? tutorial : {}), kind, operation });
      const auto = kind === 'reply' && operation === 'reply';
      assert.equal((await h.prepare()).status, auto ? 'ready' : 'pending');
    }
  }
  for (const fields of [
    { ...reply, fileName: 'attachment' }, { ...reply, payload: Buffer.from('binary') },
    { ...reply, slot: tutorial.slot }
  ]) assert.equal((await setup(fields).prepare()).status, 'pending');
});

test('a hung read releases capacity, aborts the adapter and cannot grant a late approval', async()=>{
  const delayed=defer();
  let signal;
  const adapter={
    resolve:(id,opts)=>{ signal=opts.signal; return id==='hung'?delayed.promise:base; },
    commitIfCurrent:()=>assert.fail()
  };
  const {tools}=createActionRuntime({adapter,capacity:1,ttlMs:1000,adapterTimeoutMs:25});
  assert.equal((await tools.prepare_action({actionId:'hung'})).reason,'adapter_timeout');
  assert.equal(signal.aborted,true);
  const prepared=await tools.prepare_action({actionId:'next'});
  assert.equal(prepared.status,'pending');
  delayed.release(base);
  assert.equal((await tools.validate_action({requestId:prepared.requestId})).status,'pending');
});

test('a timed out commit is terminal even if the adapter returns true later',async()=>{
  let count=0, aborted=false;
  const delayed=defer();
  const adapter={resolve:()=>base,commitIfCurrent:(_, {signal})=>{
    count++;
    signal.addEventListener('abort',()=>{aborted=true;});
    return delayed.promise;
  }};
  const r=createActionRuntime({adapter,adapterTimeoutMs:25});
  const {requestId}=await r.tools.prepare_action({actionId:'a'});
  await r.approve(requestId);
  assert.equal((await r.tools.consume_authorization({requestId})).reason,'commit_unknown');
  assert.equal(aborted,true);
  delayed.release(true);
  assert.equal((await r.tools.consume_authorization({requestId})).status,'blocked');
  assert.equal(count,1);
});

test('re-read before approval, inspection, validation and consumption, poison on any mismatch', async () => {
  for (const mode of ['approve', 'inspect', 'validate', 'consume']) {
    for (const change of [
      { accountId: 'other' }, { sessionId: 'other' }, { bindingId: 'v2' }, { conversationId: 'next' },
      { destinationName: 'renamed' }, { destinationId: 'different' }, { operation: 'upload' },
      { kind: 'reply' }, { slot: 'DELIVERY_DESTINATION_W2' }, { fileName: 'new' },
      { authorized: false }, { member: false }, { payload: Buffer.from(base.payload) },
      { payload: 'other' }, { replyTo: 'new-event' }, { replyBound: true }, { simulation: true },
      { bindingId: undefined }, null
    ]) {
      const h = setup({ ...tutorial, replyTo: 'event' });
      const { requestId } = await h.prepare();
      if (mode !== 'approve') await h.approve(requestId);
      const original = h.read;
      h.read = () => {
        if (!change) throw new Error(base.payload);
        return { ...h.state, ...change };
      };
      assert.deepEqual(await h[mode](requestId), { status: 'blocked', reason: 'state_changed', simulation: false });
      h.read = original;
      assert.equal((await h.approve(requestId)).status, 'blocked');
      assert.equal((await h.consume(requestId)).status, 'blocked');
      assert.equal(h.calls.length, 0);
    }
  }
});

test('raw binary digest, file replacement and isolated operator and commit copies', async () => {
  const h = setup({ fileName: 'a.bin', payload: Buffer.from([0xff, 0, 0xfe]) });
  const { requestId, preview } = await h.prepare();
  assert.equal(preview.payloadDigest, createHash('sha256').update(h.state.payload).digest('hex'));
  (await h.inspect(requestId)).payload.fill(0);
  await h.approve(requestId);
  h.state.payload[0] = 0xfe;
  assert.equal((await h.consume(requestId)).status, 'blocked');
  const next = await h.prepare();
  await h.approve(next.requestId);
  h.commit = snapshot => {
    h.state.payload.fill(0);
    assert.deepEqual(snapshot.payload, Buffer.from([0xfe, 0, 0xfe]));
    return true;
  };
  assert.equal((await h.consume(next.requestId)).status, 'consumed');
});

test('deduplicate concurrent and spent reply events including aliases and reentrant commit', async () => {
  const h = setup(reply);
  const [first, second] = await Promise.all([h.prepare(), h.prepare('alias')]);
  assert.equal(second.reason, 'duplicate_reply');
  const { requestId } = first;
  h.commit = async () => {
    assert.equal((await h.consume(requestId)).status, 'blocked');
    assert.equal((await h.revoke(requestId)).status, 'blocked');
    assert.equal((await h.prepare()).status, 'blocked');
    return true;
  };
  const results = await Promise.all(Array.from({ length: 32 }, () => h.consume(requestId)));
  assert.equal(results.filter(r => r.status === 'consumed').length, 1);
  assert.equal(h.calls.length, 1);
  Object.assign(h.state, { bindingId: 'new', payload: 'new' });
  assert.equal((await h.prepare('other')).reason, 'duplicate_reply');
  h.state.replyTo = 'new-event';
  assert.equal((await h.prepare()).status, 'ready');
});

test('ambiguous, failed and throwing commits never leak errors or retry', async () => {
  for (const result of [false, 1, 'true', {}, null, undefined]) {
    const h = setup(reply);
    h.commit = async () => {
      if (result === undefined) throw new Error(base.payload);
      return result;
    };
    const { requestId } = await h.prepare();
    assert.deepEqual(await h.consume(requestId), { status: 'blocked',
      reason: result === false ? 'commit_failed' : 'commit_unknown', simulation: false });
    assert.equal((await h.consume(requestId)).status, 'blocked');
    assert.equal(h.calls.length, 1);
  }
});

test('revocation and expiry during asynchronous reads defeat approval and consumption', async () => {
  for (const mode of ['approve', 'consume']) {
    for (const revoke of [true, false]) {
      const h = setup({}, { ttlMs: 5 });
      const { requestId } = await h.prepare();
      if (mode === 'consume') await h.approve(requestId);
      const wait = defer();
      h.read = () => wait.promise;
      const active = h[mode](requestId);
      assert.equal((await h.validate(requestId)).reason, 'busy');
      if (revoke) assert.equal((await h.revoke(requestId)).status, 'revoked');
      else h.time = 5;
      wait.release(h.state);
      assert.equal((await active).status, 'blocked');
      assert.equal((await h.consume(requestId)).status, 'blocked');
      assert.equal(h.calls.length, 0);
    }
  }
});

test('capacity covers inflight prepares and recovers after expiration, invalid clocks fail closed', async () => {
  for (const options of [{ capacity: 0 }, { capacity: Infinity }, { ttlMs: 600001 }, { ttlMs: NaN }, { ttlMs: -1 }]) {
    assert.throws(() => createActionRuntime(options), RangeError);
  }
  const h = setup({}, { capacity: 1, ttlMs: 10 });
  const wait = defer();
  h.read = () => wait.promise;
  const pending = h.prepare();
  assert.equal((await h.prepare()).reason, 'capacity_exceeded');
  wait.release(h.state);
  const { requestId } = await pending;
  assert.equal((await h.prepare()).reason, 'capacity_exceeded');
  h.time = 10;
  const next = await h.prepare();
  assert.equal(next.status, 'pending');
  assert.equal((await h.approve(requestId)).status, 'blocked');
  h.time = 9;
  assert.equal((await h.approve(next.requestId)).reason, 'clock_error');
  h.time = 11;
  assert.equal((await h.approve(next.requestId)).status, 'blocked');
});

test('disconnect during a read permanently cancels the request even after reconnection', async () => {
  const h = setup(reply);
  const { requestId } = await h.prepare();
  const wait = defer();
  h.read = () => wait.promise;
  const active = h.consume(requestId);
  const commit = h.adapter.commitIfCurrent;
  delete h.adapter.commitIfCurrent;
  wait.release(h.state);
  assert.equal((await active).reason, 'state_changed');
  h.adapter.commitIfCurrent = commit;
  assert.equal((await h.consume(requestId)).status, 'blocked');
  assert.equal(h.calls.length, 0);
});

test('while a commit is outstanding the right is spent, and the adapter can reject stale state', async () => {
  const h = setup(reply);
  const { requestId } = await h.prepare();
  const started = defer();
  const wait = defer();
  h.commit = async snapshot => {
    started.release();
    await wait.promise;
    return h.state.bindingId === snapshot.bindingId && h.time < snapshot.expiresAt;
  };
  const active = h.consume(requestId);
  await started.promise;
  h.state.bindingId = 'v2';
  assert.equal((await h.revoke(requestId)).status, 'blocked');
  assert.equal((await h.consume(requestId)).status, 'blocked');
  assert.equal((await h.prepare()).reason, 'duplicate_reply');
  wait.release();
  assert.equal((await active).reason, 'commit_failed');
  assert.equal(h.calls.length, 1);
});

test('concurrent payload copies are bounded and slots return after commit', async () => {
  const h = setup({ payload: Buffer.from('test') });
  const ids = [];
  for (let i = 0; i < 9; i++) {
    const { requestId } = await h.prepare();
    await h.approve(requestId);
    ids.push(requestId);
  }
  const wait = defer();
  h.commit = () => wait.promise;
  const active = ids.slice(0, 8).map(h.consume);
  assert.equal((await h.consume(ids[8])).reason, 'capacity_exceeded');
  wait.release(true);
  await Promise.all(active);
  assert.equal((await h.consume(ids[8])).status, 'consumed');
  assert.equal(h.calls.length, 9);
  assert.notEqual(h.calls[0].payload.buffer, h.state.payload.buffer);
});
