# Optional scoped edits and artwork – M4 local demonstration and opt-in adapters

**The editor's default provider is a fake, deterministic local demo.** The optional Node-only OpenAI adapter is connected to the source-development bridge through an explicit two-stage review; all local launchers disable external providers by default. It has not been tested with a live provider. No credential is included, and routine tests neither read credentials nor send provider requests. Manual editing and rendering do not depend on it.

Example against a validated, already-open v1 project:

```js
import {
  buildProposalContext, requestProposal, previewProposal, applyProposal, formatDiff
} from "./index.mjs";
const scope = {project, revision: 7, sceneId: "opening", layerIds: ["pulse"]};
const prompt = "softer pulse";
const exactProviderPayload = buildProposalContext({...scope, prompt});
// Local demo has no transmission or charges. The optional external-provider UI must
// display and confirm this exact payload, provider, and possible charges first.
const proposal = await requestProposal({...scope, prompt});
const preview = previewProposal({...scope, proposal});
console.log(formatDiff(preview.diff)); // pulse opacity: 20% → 12%
// Display preview.project temporarily. Discard means do nothing to the live document.
// On explicit user Apply, re-resolve current scope and revision from the live editor:
const transaction = applyProposal({...scope, proposal});
// Feed transaction.project through one normal M2 history commit; don't write files here.
```

Use M2's own undo/redo so applied changes are ordinary undoable project values. The standalone `undoProposal` accepts the exact still-current returned project, revision and opaque in-memory token; the token is not saved. Revisions must be monotonic within a single open document, including after undo/redo. The editor must discard in-flight/preview proposals when the document, selection or revision changes, including a reopen (revisions restart). The API deliberately does not track editor state or auto-apply anything. Both preview and apply independently check the current selected scene, layer IDs, revision and bounded scalar properties. Returned projects are detached, frozen JSON snapshots.

## Proposal policy

- Exact shape: `{baseRevision, sceneId, changes:[{layerId,property,value}]}`, 1–16 unique changed fields on at most eight explicitly selected layers. IDs restricted to simple local labels (1–64 alphanumeric, hyphen or underscore characters, beginning alphanumeric); projects with unsupported identifiers can still be edited manually. Unknown keys, arbitrary operations, object values, paths and URLs do not belong in this format.
- Numerical limits: opacity 0–1, text X/Y and waveform Y within canvas, font size 1–512 px or canvas height, whichever is lower, pulse gain 0–1. Colors must be six-digit sRGB hex strings. Media/layer creation, code, URLs, paths, lyrics, asset IDs, durations and keyframe edits are not supported. A base opacity edit is not offered when an animated opacity track overrides it.
- An external proposal provider receives only explicit prompt, selected scene ID/timing/revision, selected editable layers' IDs/types, allowable scalar values and ranges. No project title, lyrics, raw media, local paths, font names, credentials or unrelated layers are copied. The user may type sensitive text themselves: the prompt is included verbatim, so review it too if introducing external transfer. Providers are trusted application adapter code, not user-provided executable modules.
- `requestProposal` invokes a provider exactly once; no automatic retry or apply. Default timeout 10 s, bounded to 30 s, forwards abort to the adapter, ignores late output and maps refusal/quota/cancel/timeout/failed responses to safe errors without SDK details. Adapters must honor the signal and bound response body size before JSON parsing; JavaScript cannot preempt arbitrary synchronous code. A future service must disclose that cancellation after submission may still incur charges. Never supply provider credentials to this provider-neutral module.
- Image generation uses a [separate prompt-only artwork transport](ARTWORK.md) and its own consent. The [artwork workflow](../../docs/AI_INTEGRATION.md#generated-artwork--optional-local-workflow) implements separate bridge decoding, uniquely named local asset storage, and undo. Reopening/exporting an accepted scalar edit depends only on saved project values.

## Optional external adapter (server process only; disabled by default)

`openai.mjs` is an isolated implementation of the official
[Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create)
and [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
contract. It uses built-in Node `fetch` rather than an additional SDK so the
transport has no automatic app-level retries and can bound decoded response
bytes before parsing. Only the opt-in trusted loopback route calls it, after a single-use review and explicit creator consent. The browser bundle,
saved document, export process and fake demo must not import it.

Integration sequence (illustrative server-side calls, not a command to run):

```js
import {prepareOpenAIProposal,approveOpenAIProvider} from "./openai.mjs";
import {requestProposal,previewProposal} from "./index.mjs";

const scope = {project,revision:7,sceneId:"opening",layerIds:["pulse"]};
const prompt = "softer pulse";
const review = prepareOpenAIProposal({...scope,prompt,model:explicitModelId});
// No transmission. Display review.context (including prompt verbatim),
// review.provider/endpoint/model/maxOutputTokens, the charge and cancellation
// warnings, and the storage preference. Explain the fixed instructions/schema.
// Keep this exact review object server-side and bound to the open doc handle.
// Stop if the user declines, the document closes, or selection/revision changes.

// ONLY after that exact review is explicitly approved by the creator:
const provider = approveOpenAIProvider(review,{
  apiKey:creatorSuppliedServerCredential,
  confirmExternalTransferAndPossibleCharges:true,
});
const proposal = await requestProposal({
  ...currentScope,prompt,provider,signal,timeoutMs:10_000,
});
const preview = previewProposal({...currentScope,proposal});
// Only a separate user Apply, on the same current document/selection/revision,
// creates one normal editor history entry.
```

The approved provider closure is single-use and refuses to send any changed
context. A review object cannot authorize another provider instance. Never
persist review tokens, proposals in flight or credentials; discard them on
document switches, including reopening an identical file/revision. The bridge
must bind approval to the exact document/selection/revision, not merely a
matching payload. A trusted server-side handler must set the confirmation flag
only on an actual user approval event (not from model output or an untrusted
client's arbitrary flag) and supply a creator-selected compatible model and a
creator-provided key through an OS-protected secret boundary. Never pass the
key through the WebView, command line, project, screenshots, telemetry, errors,
logs or document recovery. The adapter never reads environment variables.

The transfer is one POST to `https://api.openai.com/v1/responses`, with
redirects disabled and no tool calls, background requests or subsequent
turns. In addition to the disclosed context and model, the body contains only
the adapter's fixed instructions and JSON Schema (selected IDs/properties
from the same reviewed context), a 2,048 output-token ceiling, and
`store:false`. That storage preference is not a promise of zero retention.
Input is limited by the local prompt/scope rules and an explicit 32 KiB body
cap. Decoded response bytes are capped at 64 KiB; the extracted proposal is
limited to 8 KiB. Neither token/byte limit promises a dollar price. Before
enabling requests, the creator must know API billing is separate and even an
error, cancellation or incomplete response can incur charges. No fallback
model, auto-retry or automatic Apply. Incomplete output, refusal, unexpected
messages, tool calls, quota, missing credentials and malformed data all fail
closed; API errors are sanitized. Keep the usual `requestProposal` timeout
and abort signal, and independently revalidate the returned proposal.

Before declaring live provider compatibility, complete a separate security/privacy review, fresh human confirmation and a deliberately authorized live verification. No real key, API call, pricing test, live model output or billing action was used in these tests. Artwork fixtures are synthetic local PNGs, not live model output. Offline support remains independent.

### Source developer launcher

Only if a creator chooses paid API access, configures their own compatible
model and supplies their own `OPENAI_API_KEY` through a protected process
environment, append these explicit flags to the documented
`node studio/bridge/server.mjs` launch command:

```sh
--enable-openai --model MODEL_ID
```

The shell fragment above is flags for the source launcher, not a standalone
command. Never put a key in a command-line argument, project file or screenshot.
Both flags are required for external scalar proposals. For artwork instead, use `--enable-openai --image-model MODEL_ID`; for both features, supply both explicit model IDs. Missing/invalid configuration fails closed. See the [image request review](ARTWORK.md) and [local artwork acceptance flow](../bridge/README.md#optional-artwork-generation). The
credential is read only on opt-in and removed from the inherited worker
environment. The packaged browser and native supervisors accept paired
options instead of the direct source bridge's bare switch:

```sh
--enable-openai true --model MODEL_ID
--enable-openai true --image-model GPT_IMAGE_MODEL_ID
```

These are alternative option fragments to append to the [staged browser](../packaging/README.md)
or [native shell](../desktop/README.md) launch command; supply the enable flag
only once if enabling both. They still default to offline. A model ID selects
an adapter's model, not permission to send a request; explicit review and
consent in the editor remain mandatory.

In **Edit proposals**, the deterministic local demo stays available. **Review
external request** displays the exact sanitized context, recipient, model,
storage preference, and charge information. It sends nothing to the provider.
Only **Agree to transfer and possible charges · Send once** permits the single
structured request. Reviews expire after two minutes, are cancelled or
invalidated on scope changes/reopen and are bound to the open document,
revision, full local snapshot fingerprint and exact requested edit scope. Old
or in-flight results cannot be applied to a new editor scope. No raw project
snapshot is sent externally. The freely typed prompt is transmitted verbatim.
After the structured result validates locally, a separate **Apply edit** button
makes an ordinary undoable edit. No background calls or fallback model.

The single trusted editor tab owns unsaved selection; its immediate cancel
on revision/selection change plus bridge-observed snapshot receipts provide
freshness checks. This is not a protection against malicious code already
running with the same-origin session capability. Cancellation cannot retract
a request already sent. No live API or billing verification is claimed.

## Verification

```sh
node --test studio/ai/proposal.test.mjs studio/ai/openai.test.mjs studio/bridge/ai-provider.test.mjs studio/bridge/bridge.test.mjs
```

Six groups of tests using the committed synthetic First cut design: exact demo change and standalone undo, disclosure/no hidden data, stale revisions and changed selections, invalid/duplicate/out-of-range/unknown operations and atomic rollback, refusal/quota/corrupted response without retries, timeout/cancel including late responses. A separate smoke run against the actual local M2 `history / commit / undo / readProject` functions showed a single history entry, 20% → 12%, restoration after undo, and rejection of the original proposal when the revision advanced.

Seven further adapter test groups inject a fake fetch (it never uses the default network transport): exact approved outgoing body, missing authorization, stale context and one-shot consumption, strict response envelopes and sanitized errors, local validation of model output, bounded/malformed bodies, cancellation/timeout. Node 24.24.0: 13/13 combined tests pass.

Requirement relationship: optional portion of P3 and P7 (scene edits and offline operation) demonstrated at the transaction-model boundary. These scalar-proposal tests do **not** establish live provider compatibility, billing/privacy guarantees or broader renderer parity. Separate artwork tests cover its image-specific transport, browser consent, local decoding and offline native render/export path. Rollback is simply omitting this optional module or undoing its accepted local transaction.

Five bridge-module groups and two loopback tests use injected fetch responses only; exact disclosure, disabled-by-default and missing configuration, one-shot consent, no private project fields, expiry/cancel, stale scope/snapshot/document and disk conflicts, invalid model proposals, quota/refusal/error, and unchanged project files until separately applied are checked.

Artwork verification uses `node --test studio/ai/artwork.test.mjs studio/bridge/artwork-provider.test.mjs` and the browser/native end-to-end commands in [the evidence guide](../../docs/index.md#evidence-on-demand). Each uses synthetic artwork and injected HTTP; no OpenAI account or real API call.
