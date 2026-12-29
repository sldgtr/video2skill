import { createHash, randomUUID } from 'node:crypto';
import { types } from 'node:util';

const required = ['accountId', 'destinationId', 'destinationName', 'sessionId', 'bindingId', 'conversationId'];
const optional = ['replyTo', 'fileName', 'slot'];
const fields = new Set([...required, ...optional, 'operation', 'kind', 'payload',
  'authorized', 'member', 'replyBound', 'simulation']);
const maxBytes = 8 * 1024 * 1024;

function blocked(reason, simulation = false) {
  return { status: 'blocked', reason, simulation };
}

function label(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim() === value && !/[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) &&
    !/\/\/|[?&](?:token|key|api[_-]?key|access[_-]?token|signature|sig|password)=/i.test(value.normalize('NFKC'));
}

// Read only own data properties, never a getter or a prototype fallback.
function record(value, allowed) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return;
  const data = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!allowed.has(key)) return;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return;
    data[key] = descriptor.value;
  }
  return data;
}

function argument(args, key) {
  try {
    if (args.length === 1) return record(args[0], new Set([key]))?.[key];
  } catch {
    // Invalid object descriptors cannot supply a capability.
  }
}

function snapshot(actionId, source, includePayload) {
  const data = record(source, fields);
  if (!data || data.authorized !== true || data.member !== true ||
      !['tutorial', 'delivery', 'reply'].includes(data.kind) ||
      !['send', 'reply', 'upload', 'publish', 'webhook'].includes(data.operation) ||
      required.some(key => !label(data[key])) ||
      optional.some(key => key in data && !label(data[key])) ||
      (data.fileName && /[\\/:]/.test(data.fileName)) ||
      ('simulation' in data && data.simulation !== true) ||
      ('replyBound' in data && (data.replyBound !== true || !data.replyTo)) ||
      (data.operation === 'reply' && (!data.replyTo || data.replyBound !== true)) ||
      (data.kind === 'tutorial' && !data.slot) ||
      (data.slot && !/^DELIVERY_DESTINATION_[SWRCGH][1-9]\d*$/.test(data.slot))) return;

  const text = typeof data.payload === 'string';
  if (!text && !Buffer.isBuffer(data.payload)) return;
  if (!data.payload.length || data.payload.length > maxBytes ||
      (text && (Buffer.byteLength(data.payload) > maxBytes || !data.payload.trim() ||
        /\p{Cs}/u.test(data.payload)))) return;
  // Preview and validation only need metadata. Copy binary data into dedicated
  // storage for an operator/commit so it cannot alias the adapter or slab pool.
  let payload = data.payload;
  if (includePayload && !text) {
    payload = Buffer.alloc(data.payload.length);
    data.payload.copy(payload);
  }
  const preview = { actionId };
  for (const key of [...required, 'operation', 'kind', ...optional]) {
    if (key in data) preview[key] = data[key];
  }
  preview.payloadDigest = createHash('sha256').update(payload).digest('hex');
  preview.byteLength = Buffer.byteLength(payload);
  const simulation = data.simulation === true;
  const auto = data.kind === 'reply' && data.operation === 'reply' && data.replyBound === true &&
    text && !data.fileName && !data.slot;
  // A new action alias, payload or binding must not unlock another automatic reply.
  const event = auto ? JSON.stringify([data.accountId, data.destinationId, data.conversationId, data.replyTo]) : null;
  const signature = JSON.stringify([preview, text, data.replyBound, simulation]);
  const current = includePayload ? { ...data, ...preview, payload } : undefined;
  return { preview, signature, event, simulation, current };
}

// The host owns the adapter and the operator methods. Expose ONLY tools to callers.
// commitIfCurrent must atomically check the complete snapshot, deadline and durable
// event idempotency at the delivery boundary. A failed/ambiguous commit is final.
export function createActionRuntime({ adapter, now = Date.now, ttlMs = 120000, capacity = 256, adapterTimeoutMs = 10000 } = {}) {
  if (typeof now !== 'function' || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 600000 ||
      !Number.isSafeInteger(adapterTimeoutMs) || adapterTimeoutMs < 1 || adapterTimeoutMs > 60000 ||
      !Number.isSafeInteger(capacity) || capacity < 1 || capacity > 4096) {
    throw new RangeError('Invalid action runtime options');
  }
  const requests = new Map();
  const resolver = adapter?.resolve;
  const commit = adapter?.commitIfCurrent;
  function connected() {
    return typeof resolver === 'function' && typeof commit === 'function' &&
      adapter.resolve === resolver && adapter.commitIfCurrent === commit;
  }
  let preparing = 0;
  // Reserve space before awaiting a payload read, including the entire commit.
  // At most eight 8 MiB copies can be held concurrently by this runtime.
  let payloadReads = 0;
  let lastTime = 0;

  function time() {
    let value;
    try { value = now(); } catch { /* invalidate outstanding approvals below */ }
    if (!Number.isSafeInteger(value) || value < lastTime || !Number.isSafeInteger(value + ttlMs)) {
      for (const entry of requests.values()) close(entry);
      return null;
    }
    lastTime = value;
    return value;
  }

  // Bound both waits even if a host ignores cancellation. A commit timeout
  // is an uncertain outcome. The request has already been retired.
  const timedOut = Symbol('timeout');
  async function bounded(remaining, call) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise(resolve=>{
      timer=setTimeout(()=>{
        resolve(timedOut);
        controller.abort();
      },Math.min(remaining,adapterTimeoutMs));
    });
    try { return await Promise.race([call(controller.signal),timeout]); }
    finally { clearTimeout(timer); }
  }

  async function resolve(actionId, remaining, includePayload = false) {
    try {
      if (!connected()) return;
      const data = await bounded(remaining,signal=>resolver.call(adapter,actionId,{signal}));
      if (data === timedOut) return timedOut;
      if (connected()) return snapshot(actionId, data, includePayload);
    } catch {
      return undefined;
    }
  }

  function view(entry, preview) {
    return { status: entry.ready ? 'ready' : 'pending', requestId: entry.requestId,
      expiresAt: entry.expiresAt, preview, simulation: entry.simulation };
  }

  async function prepare(...args) {
    const actionId = argument(args, 'actionId');
    if (!label(actionId)) return blocked('invalid_arguments');
    if (!connected()) {
      return blocked('adapter_unavailable');
    }
    const start = time();
    if (start === null) return blocked('clock_error');
    for (const [id, entry] of requests) {
      if (!entry.busy && start >= entry.expiresAt) requests.delete(id);
    }
    if (requests.size + preparing >= capacity) return blocked('capacity_exceeded');
    preparing++;
    try {
      const state = await resolve(actionId,ttlMs);
      if (state === timedOut) return blocked('adapter_timeout');
      if (!state || !connected()) return blocked('invalid_snapshot');
      const { preview, signature, simulation, event } = state;
      const current = time();
      if (current === null) return blocked('clock_error', simulation);
      const expiresAt = start + ttlMs;
      if (current >= expiresAt) return blocked('expired', simulation);
      if (event) {
        for (const entry of requests.values()) {
          if (entry.event === event) return blocked('duplicate_reply', simulation);
        }
      }
      const requestId = randomUUID();
      const entry = { actionId, requestId, signature, simulation, event, expiresAt,
        ready: Boolean(event), busy: false, closed: false };
      requests.set(requestId, entry);
      return view(entry, preview);
    } finally {
      preparing--;
    }
  }

  // Keep automatic reply tombstones until expiry, including after a failed commit.
  function close(entry) {
    entry.closed = true;
    if (!entry.event && !entry.busy) requests.delete(entry.requestId);
  }

  async function check(requestId, mode) {
    if (!label(requestId)) return blocked('invalid_arguments');
    const entry = requests.get(requestId);
    if (!entry || entry.closed) return blocked(connected() ? 'unknown_request' : 'adapter_unavailable');
    const { simulation, expiresAt } = entry;
    function failure(reason) {
      close(entry);
      return blocked(reason, simulation);
    }
    const start = time();
    if (start === null) return failure('clock_error');
    if (start >= expiresAt) return failure('expired');
    if (mode === 'revoke') {
      close(entry);
      return { status: 'revoked', simulation };
    }
    if (entry.busy) return blocked('busy', simulation);
    const includePayload = mode === 'inspect' || (mode === 'consume' && entry.ready);
    if (includePayload && payloadReads >= 8) return blocked('capacity_exceeded', simulation);
    if (includePayload) payloadReads++;
    entry.busy = true;
    try {
      const state = await resolve(entry.actionId, expiresAt-start, includePayload);
      const current = time();
      if (current === null) return failure('clock_error');
      if (entry.closed) return blocked('unknown_request', simulation);
      if (current >= expiresAt) return failure('expired');
      if (state === timedOut) return failure('adapter_timeout');
      if (!connected() || !state || state.signature !== entry.signature) return failure('state_changed');
      if (mode === 'approve') entry.ready = true;
      if (mode === 'inspect') return { ...view(entry, state.preview), payload: state.current.payload };
      if (mode !== 'consume') return { status: entry.ready ? 'ready' : 'pending', simulation };
      if (!entry.ready) return blocked('approval_required', simulation);

      // No yield between the final check and spending the capability, even for
      // a synchronous callback that immediately re-enters this runtime.
      close(entry);
      try {
        const committed = await bounded(expiresAt-current,signal=>
          commit.call(adapter, { ...state.current, requestId, expiresAt }, {signal}));
        if (committed === true) return { status: 'consumed', simulation };
        if (committed === false) return blocked('commit_failed',simulation);
      } catch {
        // The adapter may include credentials or payload bytes in its error.
      }
      return blocked('commit_unknown', simulation);
    } finally {
      if (includePayload) payloadReads--;
      entry.busy = false;
      if (entry.closed && !entry.event) requests.delete(requestId);
    }
  }

  return Object.freeze({
    tools: Object.freeze({
      prepare_action: prepare,
      validate_action: (...args) => check(argument(args, 'requestId'), 'validate'),
      consume_authorization: (...args) => check(argument(args, 'requestId'), 'consume')
    }),
    inspect: (...args) => check(args.length === 1 ? args[0] : undefined, 'inspect'),
    approve: (...args) => check(args.length === 1 ? args[0] : undefined, 'approve'),
    revoke: (...args) => check(args.length === 1 ? args[0] : undefined, 'revoke')
  });
}
