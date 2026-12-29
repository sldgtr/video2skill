# Confirm the current destination before delivery

A tutorial can show the author's selected chat while the narration only asks to send a report. The selected chat belongs to the recording. The operator must provide the current target and explicitly confirm it for this action. Stop if that target changes, if confirmation is missing or if the evidence is ambiguous.

This behavior follows the [community review example](https://github.com/openai/codex/discussions/70968#discussioncomment-20803711) and [maintainer response](https://github.com/openai/codex/discussions/70968#discussioncomment-20854005). It is a synthetic review case. No messaging service is integrated or contacted by the fixture.

## What a runner must do

1. Treat every step with `requiresConfirmation: true` as blocked. Check the destination gate before considering an external action. Stop when no trusted adapter is connected.
2. Verify the recipe and register a fresh host action ID for each available, non-ambiguous slot and operation through `createRecipeActionRuntime`. Action IDs come only from the trusted host, never from a model, URL, path or recording.
3. Obtain the live recipient, channel or endpoint from the local operator. Show the actual account, destination and intended payload. Prefer an unambiguous identifier when names collide. The operator approves through the host API outside the agent protocol, and a model must not approve with `confirmed` or any other flag.
4. Require a fresh, explicit confirmation for this operation. Tutorial delivery always needs independent human confirmation. Only a plain-text reply bound to the real session and original event, with no attachment and no tutorial action, is treated as an ordinary reply. If the destination changed, stop and review the new target. When the evidence is unclear, resolve it with the operator before continuing. Never use a recorded value as a fallback.
5. Recheck the binding and consume once at commit. A preview, validation, rehearsal or simulation is not approval. If the commit outcome is unknown, stop and do not retry automatically.

video2skill generates and verifies documents and provides a host-side runtime through `createActionRuntime` and `createRecipeActionRuntime`. It still has no messaging client, WeChat plugin, live network sender or authority over other tools. The runtime only calls an adapter supplied by the trusted host. Without a connected adapter every action blocks. Neither document verification nor a successful rehearsal grants permission. See [runtime authorization](runtime-authorization.md).

## JSON example

The original model cited only `S1`. The compiler linked the historical frame and recorded a separate parameter name.

~~~json
{
  "text": "Send the report.",
  "refs": ["S1", "F1"],
  "modelRefs": ["S1"],
  "linkedReading": "F1",
  "requiresConfirmation": true,
  "confirmationGate": {
    "kind": "destination",
    "policy": "confirm-or-stop",
    "parameter": "DELIVERY_DESTINATION_S1",
    "status": "observed",
    "observedField": "Room",
    "observedValue": "Team Ops",
    "evidenceRef": "F1",
    "evidenceRefs": ["F1"],
    "timestampSec": 8.333
  }
}
~~~

The matching entry in `parameters` contains no recipient, default or authorization.

~~~json
{"name":"DELIVERY_DESTINATION_S1","kind":"destination","sensitive":true,"required":true}
~~~

New bundles also carry a static `runtimePolicy` with no live destination, account, grant, digest or approval.

~~~json
{
  "runtimePolicy": {
    "protocol": "video2skill/action-v1",
    "origin": "tutorial",
    "confirmation": "per-action",
    "singleUse": true,
    "onMismatch": "stop",
    "onUnavailable": "stop",
    "bind": ["accountId", "sessionId", "bindingId", "conversationId", "destinationId", "destinationName", "operation", "slot", "payloadDigest", "byteLength", "fileName", "replyTo", "requestId", "expiresAt"]
  }
}
~~~

| Evidence status | Meaning |
| --- | --- |
| `observed` | One clear historical reading. It still requires live confirmation. |
| `missing` | No usable destination field was located. |
| `ambiguous` | Multiple, masked or uncertain readings. No single target was selected. |
| `changed` | Different targets were observed in the excerpt. Review all cited frames. |

With no single reading, `observedValue`, `evidenceRef` and `timestampSec` remain null. `evidenceRefs` keeps the relevant frames for review. An article image has a source line instead of a playback time. A generic confirmation action may also have a `controlRef` when a destination field and a send control appear together.

The Markdown export places **STOP** on the action, lists the required local slot, and labels adjacent frame evidence as historical. New exports also add runtime check notes. The same policy applies to recognized actions in the original source, generated steps and assistant notes. The compiler recognizes common English and Chinese delivery language. It cannot identify every paraphrase or authenticate a screen reading. Unflagged actions still need review. Bundles from v1.5 without `runtimePolicy` remain readable by `verify` through a legacy comparison, and the runtime applies the same live checks to new and legacy bundles without accepting policy from the document.

The default MCP server exposes `prepare_action({actionId})`, `validate_action({requestId})` and `consume_authorization({requestId})`, and blocks them without a connected adapter. Studio **Simulate authorization checks** and `node bin/video2skill.mjs authorization-demo` run fixed in-memory scenarios only. They send nothing and never approve a tutorial.

Run `node --test test/destination.test.mjs` to check the fixture, conflicting selections, ordinary settings and altered bundles offline.
