# Optional AI assistance

The first AI feature edits a selected scene from a prompt. Keep all manual controls usable offline. Image generation is a separate, explicitly invoked operation.

## A scoped edit

A creator selects the opening scene in [First cut](examples/first-cut.versemotion.json) and asks for a softer pulse. The local adapter supplies the permitted properties, current values and revision. An example structured proposal follows.

```json
{
  "baseRevision": 7,
  "sceneId": "opening",
  "changes": [
    { "layerId": "pulse", "property": "opacity", "value": 0.12 }
  ]
}
```

1. Show the exact data categories leaving the device and whether a paid API request is involved. Default to the prompt, selected visual properties and timing. Exclude raw media, local paths and lyric text unless explicitly selected.
2. Obtain a fresh confirmation for the exact reviewed payload and possible charge, then request structured output through an OpenAI server-side adapter. Keep provider credentials outside the WebView, project files and logs. The optional Node HTTP implementation is connected to the [local launchers](../studio/ai/README.md#source-developer-launcher), disabled by default. The direct bridge requires `--enable-openai --model MODEL_ID` and a creator-supplied server credential; the packaged/native launcher takes the corresponding key/value options `--enable-openai true --model MODEL_ID`. The editor reviews the exact context, provider/model and possible charge before each expiring, one-shot confirmation; separate Apply still controls edits. All launchers default to offline and require explicit opt-in. Routine verification uses mock transport only: no real credential, live API call or billing action.
3. Validate IDs, revision, scene ownership, allowed properties, value ranges and resource limits locally. Reject unknown operations, code, commands, external URLs and paths.
4. Show a temporary preview and a readable diff such as “Pulse opacity 20% → 12%”. Reject stale proposals and offer a new request against the updated scene.
5. Apply the whole accepted change as one undoable transaction. Discard leaves the project untouched. Save the resulting values so export never calls a model.

## Generated artwork — optional local workflow

This is a separate feature, not part of the scalar-edit proposal protocol.
Use an existing image layer in the selected scene. The [source bridge](../studio/bridge/README.md#optional-artwork-generation)
requires Node 24, local FFmpeg/FFprobe, a creator-supplied server credential and
the explicit flags `--enable-openai --image-model MODEL_ID`. For the verified
local staged browser bundle or native shell supervisor instead, append
`--enable-openai true --image-model MODEL_ID` to the normal launch command.
To also allow external scalar proposals, add a separate `--model MODEL_ID`.
Use an actual compatible GPT Image model ID, not the literal placeholder.
Supply `OPENAI_API_KEY` through a protected server process environment, never
as a CLI argument or project/WebView value. Without explicit enablement and
model selection both external paths are disabled; the key is removed from
the environment inherited by worker/child processes. Do not enable paid
providers during routine tests.

1. Select **Media → Generate artwork**. Type only the desired visual prompt
   (up to 2,048 UTF-16 code units) and select a size: 1024×1024, 1536×1024 or
   1024×1536. Exactly one low-quality PNG is offered. No source media,
   reference images, project metadata, lyrics or local paths are attached.
   User-entered text is sent verbatim, so avoid sensitive details in a prompt.
2. **Review request** shows the exact model, prompt, dimensions, format,
   quality, image count and recipient. It sends nothing externally. The
   creator must explicitly choose **Agree & generate once** before transfer
   to the official Images endpoint. The reviewed scope is bound to this
   document, selection and revision; the one-shot review expires in two
   minutes. API billing is separate; a submitted request may still incur
   charges on cancellation, timeout or failure. No automatic retry, model
   fallback, tool call, remote-image download or implicit generation.
3. A [server-only adapter](../studio/ai/ARTWORK.md) bounds the response,
   validates PNG framing, CRCs, exact dimensions and single-image format, and
   allows at most 8 MiB of image bytes and a two-minute transport deadline.
   The bridge independently probes and fully decodes via local FFmpeg tools,
   verifies size again, and re-encodes a metadata-free PNG. It exposes a local,
   scoped draft preview for up to five minutes; stale/cancelled/discarded drafts
   cannot be accepted. Generation alone never writes a project asset.
4. **Apply to layer** publishes a uniquely named local PNG beside the project
   file using no-overwrite publication and returns an edited snapshot with a
   new asset reference for the selected image layer. Other layers, original
   media and saved project bytes remain intact. One history transaction allows
   Undo/Redo. Save is separate; an accepted image remains on disk for undo,
   recovery and saved references even after undoing the edit. Closing or
   discarding an unaccepted draft leaves the project unchanged.
5. Reopen or export a saved accepted result using the default offline
   launcher. The renderer sees an ordinary local image asset and does not
   invoke an AI provider.

## Failure and test cases

Use fake transport, original synthetic fixtures and no real credential.
The focused checks are:

```sh
node --test studio/ai/artwork.test.mjs studio/bridge/artwork-provider.test.mjs
python3 studio/editor/tests/artwork-browser.py --chromium /path/to/chromium
```

The first command covers exact one-shot payload, no retry, malformed/corrupt
responses, bounded body, refusal/quota, cancellation and deadlines, stale
snapshot and draft lifecycle, and independent local decoding. The browser
test exercises the real built editor against a mocked bridge, including
disabled-by-default, disclosure, discard/late result rejection, responsive
layout and history. This is not a test of provider output or billing.

For independent end-to-end evidence with the native worker, real bridge,
editor, synthetic pixels and mock HTTP transport, follow the command in
[the verification guide](index.md#evidence-on-demand). It exercises pre- and
post-send cancellation and stale disk/document state, preview, native rendered
pixels after Apply, Undo/Redo and Save, original-media preservation, then a
cold provider-disabled reopen and decoded 640×360 three-frame H.264/AAC
export. No live request was authorized. A provider-disabled launcher and
observed absence of external browser traffic are not proof that an OS-level
network disconnection was tested. Live provider compatibility, billing,
privacy/retention and broader release acceptance remain separate decisions.

Future storyboard generation may suggest scene boundaries and effects from locally derived energy summaries. Keep executable HTML, Three.js modules, shader source and Codex CLI outside this proposal format. Custom effects need a separate review, resource limits and an export implementation.
