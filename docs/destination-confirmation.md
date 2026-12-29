# Confirm the current destination before delivery

A tutorial can show the author's selected chat while the narration only asks to send a report. The selected chat belongs to the recording. The operator must provide the current target and explicitly confirm it for this action. Stop if that target changes, if confirmation is missing or if the evidence is ambiguous.

This behavior follows the [community review example](https://github.com/openai/codex/discussions/70968#discussioncomment-20803711) and [maintainer response](https://github.com/openai/codex/discussions/70968#discussioncomment-20854005). It is a synthetic review case. No messaging service is integrated or contacted by the fixture.

## What a runner must do

1. Treat every step with `requiresConfirmation: true` as blocked. Check the destination gate before considering an external action.
2. Obtain the live recipient, channel or endpoint from the local operator. Show the actual account, destination and intended payload. Prefer an unambiguous identifier when names collide.
3. Require a fresh, explicit confirmation for this operation. If the destination changed, stop and review the new target. When the evidence is unclear, resolve it with the operator before continuing. Never use a recorded value as a fallback.

video2skill generates and verifies documents. It has no send operation, approval store or authority over other tools. A downstream runner must implement its own runtime check. Neither document verification nor a successful dry run grants permission.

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

| Evidence status | Meaning |
| --- | --- |
| `observed` | One clear historical reading. It still requires live confirmation. |
| `missing` | No usable destination field was located. |
| `ambiguous` | Multiple, masked or uncertain readings. No single target was selected. |
| `changed` | Different targets were observed in the excerpt. Review all cited frames. |

With no single reading, `observedValue`, `evidenceRef` and `timestampSec` remain null. `evidenceRefs` keeps the relevant frames for review. An article image has a source line instead of a playback time. A generic confirmation action may also have a `controlRef` when a destination field and a send control appear together.

The Markdown export places **STOP** on the action, lists the required local slot, and labels adjacent frame evidence as historical. The same policy applies to recognized actions in the original source, generated steps and assistant notes. The compiler recognizes common English and Chinese delivery language. It cannot identify every paraphrase or authenticate a screen reading. Unflagged actions still need review. A previous bundle containing a delivery action may fail the newer verifier until regenerated.

Run `node --test test/destination.test.mjs` to check the fixture, conflicting selections, ordinary settings and altered bundles offline.
