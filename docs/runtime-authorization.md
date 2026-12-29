# Runtime authorization

A recorded room can tell a reviewer where the author was looking. It cannot identify today's recipient. A trusted host must register the action and check the actual recipient and content at commit time. The default video2skill server has no live sender or permission registry.

## Try the reference implementation

Run the following from an extracted release or checkout with Node.js 20 or later.

~~~sh
node bin/video2skill.mjs authorization-demo
node examples/action-host.mjs
~~~

The first command reports independent scenarios with expected and actual results. A blocked test passes when the simulator was supposed to refuse the action and counted zero commits. The second command uses a generated recipe, a fixed fake recipient and a private terminal prompt. Press Enter to cancel. Piped input cannot approve it. Both examples are offline. Studio offers the same checks under **Risk review** on a tutorial with an outbound step.

For an MCP rehearsal, launch `node bin/video2skill.mjs mcp --demo-actions`. The only actions are `demo:report` and `demo:reply`. The report stays pending because no MCP tool can approve it. The registered reply can be consumed once in this isolated simulator. No external service is involved.

## Agent-facing calls

| Call | Expected behavior |
| --- | --- |
| `prepare_action({actionId})` | Reads a host-registered action and returns an opaque request ID, an expiration time in Unix milliseconds, a metadata preview and `pending` or `ready`. |
| `validate_action({requestId})` | Reads the live state again. Returns a status, never a grant or the message body. |
| `consume_authorization({requestId})` | Rechecks and spends the request before calling the adapter. A live integration can cause a real external effect here. |

All three calls can return `blocked`. Use only the documented field for each call. A client cannot register a route, supply a payload, choose a callback or approve a request through these tools. The preview contains stable identifiers, the display name, operation, SHA-256 digest and byte length. The filename, event ID and destination slot are included when applicable. Metadata can itself be sensitive. Pass opaque identifiers in place of private endpoints. Never include secrets in labels or action IDs.

## Integrate a host

Use a separate runtime per authenticated client session. Keep operator controls and the adapter in trusted code. See the [complete in-memory example](../examples/action-host.mjs). A host can start a stdio session like this.

~~~js
import { createRecipeActionRuntime, serveMcp } from './src/index.mjs';

// The trusted host supplies recipe, adapter, actionId and its operator UI.
const runtime = createRecipeActionRuntime({
  recipe, adapter,
  registrations: [{ actionId, slot: 'DELIVERY_DESTINATION_S1', operation: 'send' }]
});
// Keep runtime.inspect, runtime.approve and runtime.revoke in the host.
await serveMcp({ actionTools: runtime.tools });
~~~

1. Load a verified [destination-gated recipe](destination-confirmation.md). Register one host-owned action ID and operation per allowed slot. A changed or ambiguous selection cannot be registered. For a missing selection, independently resolve a current target with the operator. No historical value is passed to the adapter. The runtime treats v1.5 recipes with the same gates identically.
2. When preparing an action, resolve the live account, session, membership, permission and exact payload independently of any tutorial or tool input. The host must know which client owns the registered action. Use an unpredictable, non-secret action ID and do not allow an agent to enumerate other sessions.
3. For a pending request, call `await runtime.inspect(requestId)` in the trusted UI. Display the current account, stable target and display name, operation and actual content from that snapshot. For attachments review the returned bytes instead of reopening a path. On explicit operator approval call `await runtime.approve(requestId)`. On denial call `await runtime.revoke(requestId)`. Neither function is an MCP tool. The host owns authentication of the operator and the confirmation event.
4. Commit only through `consume_authorization`. A successful preflight is not a reusable ticket to send elsewhere. Do not call a second sender after `consumed`.

For non-tutorial host actions use `createActionRuntime({adapter})`. Ordinary replies may start ready **only** for a registered `reply` kind and operation, a valid original event binding, plain text and no file or tutorial slot. Attachments, uploads, publishing and tutorial-derived actions require independent operator approval. The host must never register an agent-supplied tutorial as an ordinary reply.

## Adapter contract

`resolve(actionId, {signal})` returns a plain object or no result. The runtime re-reads it before inspection, approval, validation and consumption. Use the exact live bytes for each read and return only the fields below.

| Fields | Contract |
| --- | --- |
| `accountId`, `sessionId`, `conversationId` | Current authenticated account, host session and conversation or route. |
| `destinationId`, `destinationName` | Stable target ID and its current human-readable name. Both are checked. |
| `bindingId` | Host revision for the live binding and content. Rotate it on every change, including revocations or a change later reversed. The runtime cannot observe intermediate states by polling alone. |
| `authorized`, `member` | Both must be true. Check current send permission and group membership or equivalent route entitlement. |
| `kind`, `operation` | Kind is `tutorial`, `delivery` or `reply`. Operation is `send`, `reply`, `upload`, `publish` or `webhook`. |
| `payload`, optional `fileName` | Nonempty text or a Node Buffer up to 8 MiB. Supply a basename only. A changed filename or a different byte sequence invalidates the request. |
| `slot` | Required for tutorial delivery. Must match the registered local destination slot. |
| `replyTo`, `replyBound` | A reply requires the original event ID and a true binding verified against the current conversation and account. |
| `simulation` | Set to true only for synthetic fixtures. Omit for live actions. |

`commitIfCurrent(snapshot, {signal})` receives the resolved fields and a private payload copy, plus `actionId`, `requestId`, `expiresAt`, `payloadDigest` and `byteLength`. Compare the entire live binding and permission, content bytes and deadline, then claim the request and commit in the same atomic boundary. Check the original reply event there too. Enforce durable idempotency across restarts and processes. Where the receiver cannot provide these guarantees, keep the integration disabled. Only a strict boolean true counts as committed.

## Limits and failure handling

Requests are process-local. Restarting discards them. `ttlMs` defaults to 120000 and is capped at 600000. `capacity` defaults to 256 and is capped at 4096. Each adapter call waits at most `adapterTimeoutMs` (10000 by default, at most 60000) or the remaining request lifetime, whichever is shorter. Honor cancellation signals and impose your own transport limits. Aborting a wait cannot undo a remote effect.

Missing integration, mismatched identity, changed content, expiry, invalid clocks and revocation block the operation. A failed live check retires the request. A commit that returns false yields `commit_failed`. Throws, timeouts and unrecognized responses yield `commit_unknown`. Never retry automatically. Reconcile the outcome in the trusted system first. Reply events are deduplicated within the in-memory lifetime only. Permanent duplicate prevention is the adapter's responsibility.

The design draws on the [community discussion of reply bindings](https://github.com/openai/codex/discussions/70968#discussioncomment-20854377) and [OWASP transaction authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Transaction_Authorization_Cheat_Sheet.html). This is a reference implementation without a built-in network sender.
